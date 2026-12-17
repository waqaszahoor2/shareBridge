import {
  enforceRateLimit,
  isSameOrigin,
  noStoreJson,
  normalizeSessionKey,
  safeSecretEquals,
  ACTIVE_SESSION_TTL_SECONDS,
  SESSION_TTL_SECONDS,
  rateLimitHeaders
} from '@/lib/server/security';
import { del, get, hasRedis, put } from '@/lib/server/store';
import { extendSessionTtl, receiverKey, sessionKey } from '@/lib/server/sessionKeys';
import type { PeerRole } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const revalidate = 0;

type StoredSession = {
  status?: string;
  shortCode?: string;
  ownerHash?: string;
  receiverId?: string;
  receiverTokenHash?: string;
  files?: unknown[];
  createdAt?: number;
  expiresAt?: string;
  updatedAt?: number;
};

const APPROVED_STATUSES = ['approved', 'signaling', 'connected', 'transferring'];
/** Statuses either participant may report via action:'update'. */
const UPDATE_STATUSES = ['signaling', 'connected', 'transferring', 'completed'];

async function authenticate(
  code: string,
  role: PeerRole,
  token: string,
  session: StoredSession
): Promise<boolean> {
  if (role === 'sender') {
    return Boolean(session.ownerHash && safeSecretEquals(token, session.ownerHash));
  }
  if (session.receiverTokenHash && safeSecretEquals(token, session.receiverTokenHash)) return true;
  const claimRaw = await get(receiverKey(code));
  if (claimRaw) {
    try {
      const claim = JSON.parse(claimRaw) as { tokenHash?: string };
      if (claim.tokenHash && safeSecretEquals(token, claim.tokenHash)) return true;
    } catch {}
  }
  return false;
}

export async function POST(request: Request) {
  try {
    if (!isSameOrigin(request)) {
      return noStoreJson({ success: false, error: 'Invalid origin' }, { status: 403 });
    }
    if (!hasRedis()) {
      return noStoreJson(
        {
          success: false,
          error: 'Service is temporarily unavailable. Please try again later.',
          code: 'SERVICE_UNAVAILABLE',
          reasons: ['Please try again in a few minutes.']
        },
        { status: 503 }
      );
    }
    if (!(await enforceRateLimit(request, 'session-status', 300))) {
      return noStoreJson({ success: false, error: 'Rate limit exceeded' }, { status: 429, headers: rateLimitHeaders() });
    }

    let body: {
      action?: 'get' | 'approve' | 'decline' | 'update';
      code?: string;
      role?: PeerRole;
      token?: string;
      status?: string;
    };
    try {
      const raw = await request.text();
      if (raw.length > 8_192) {
        return noStoreJson({ success: false, error: 'Payload too large' }, { status: 413 });
      }
      body = JSON.parse(raw) as typeof body;
    } catch {
      return noStoreJson({ success: false, error: 'Invalid JSON' }, { status: 400 });
    }

    const code = normalizeSessionKey(body.code);
    const role = body.role === 'sender' || body.role === 'receiver' ? body.role : null;
    const token = typeof body.token === 'string' ? body.token : '';
    const action = body.action || 'get';
    if (!code || !token || !role) {
      return noStoreJson({ success: false, error: 'Missing required parameters' }, { status: 400 });
    }

    const rawSession = await get(sessionKey(code));
    if (!rawSession) {
      return noStoreJson({ success: false, error: 'Session not found', code: 'SESSION_NOT_FOUND' }, { status: 404 });
    }
    let session: StoredSession;
    try {
      session = JSON.parse(rawSession) as StoredSession;
    } catch {
      return noStoreJson({ success: false, error: 'Corrupt session data' }, { status: 500 });
    }
    if (!(await authenticate(code, role, token, session))) {
      return noStoreJson({ success: false, error: 'Unauthorized token' }, { status: 401 });
    }

    if (action === 'get') {
      // Status polling doubles as the session heartbeat: it keeps the
      // session, short-code mapping, claim and signaling keys alive together
      // while either device is present, instead of each expiring separately.
      await extendSessionTtl(code, session);
      const approved = APPROVED_STATUSES.includes(session.status || '');
      return noStoreJson({
        success: true,
        code,
        status: session.status || 'created',
        receiverId: session.receiverId,
        // File metadata is only disclosed to the sender, or to the receiver
        // after approval.
        files: role === 'sender' || approved ? session.files || [] : [],
        createdAt: session.createdAt,
        expiresAt: session.expiresAt
      });
    }

    if (action === 'approve') {
      if (role !== 'sender') {
        return noStoreJson({ success: false, error: 'Only sender can approve transfer' }, { status: 403 });
      }
      if (session.status !== 'pending_approval' || !session.receiverId) {
        return noStoreJson(
          { success: false, error: 'No receiver is waiting for approval.', code: 'NOT_PENDING' },
          { status: 409 }
        );
      }
      session.status = 'approved';
      session.updatedAt = Date.now();
      await put(sessionKey(code), JSON.stringify(session), ACTIVE_SESSION_TTL_SECONDS);
      await extendSessionTtl(code, session);
      return noStoreJson({ success: true, status: 'approved' });
    }

    if (action === 'decline') {
      if (role !== 'sender') {
        return noStoreJson({ success: false, error: 'Only sender can decline transfer' }, { status: 403 });
      }
      // Status stays 'declined' so the waiting receiver's next poll learns
      // of it, and the claim is cleared so a different receiver can still
      // join the same code afterwards (join resets it to pending_approval
      // and overwrites the receiver fields, revoking the old token).
      session.status = 'declined';
      session.updatedAt = Date.now();
      await put(sessionKey(code), JSON.stringify(session), SESSION_TTL_SECONDS);
      await del(receiverKey(code));
      await extendSessionTtl(code, session);
      return noStoreJson({ success: true, status: 'declined' });
    }

    if (action === 'update') {
      const newStatus = body.status;
      if (!newStatus || !UPDATE_STATUSES.includes(newStatus)) {
        return noStoreJson({ success: false, error: 'Invalid target status' }, { status: 400 });
      }
      if (!APPROVED_STATUSES.includes(session.status || '') && session.status !== 'completed') {
        return noStoreJson(
          { success: false, error: 'Transfer has not been approved yet.', code: 'NOT_APPROVED' },
          { status: 409 }
        );
      }
      session.status = newStatus;
      session.updatedAt = Date.now();
      await put(sessionKey(code), JSON.stringify(session), ACTIVE_SESSION_TTL_SECONDS);
      await extendSessionTtl(code, session);
      return noStoreJson({ success: true, status: newStatus });
    }

    return noStoreJson({ success: false, error: 'Unknown action' }, { status: 400 });
  } catch (err) {
    console.error('Session POST status error:', err instanceof Error ? err.message : err);
    return noStoreJson({ success: false, error: 'Internal server error' }, { status: 500 });
  }
}
