import { enforceRateLimit, isSameOrigin, noStoreJson, normalizeSessionKey, safeSecretEquals , rateLimitHeaders } from '@/lib/server/security';
import { del, get, hasRedis, put } from '@/lib/server/store';
import { purgeRelay } from '@/lib/server/sessionKeys';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function POST(request: Request) {
  try {
    if (!isSameOrigin(request)) {
      return noStoreJson({ success: false, error: 'Invalid origin' }, { status: 403 });
    }

    if (!hasRedis()) {
      return noStoreJson({ success: false, error: 'Service is temporarily unavailable. Please try again later.' }, { status: 503 });
    }
    if (!(await enforceRateLimit(request, 'release', 40))) {
      return noStoreJson({ success: false, error: 'Rate limit exceeded' }, { status: 429, headers: rateLimitHeaders() });
    }

    let body: { code?: string; receiverId?: string; resumeToken?: string; token?: string; purge?: boolean };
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
    const token = typeof body.resumeToken === 'string' ? body.resumeToken : typeof body.token === 'string' ? body.token : '';

    if (!code || !token) {
      return noStoreJson({ success: false, error: 'Missing code or token' }, { status: 400 });
    }

    const existingClaimRaw = await get(`pb:receiver:${code}`);
    const rawSession = await get(`pb:session:${code}`);

    if (body.purge === true) {
      if (!rawSession) {
        return noStoreJson({ success: false, error: 'Session not found' }, { status: 404 });
      }

      let authorized = false;
      let shortCode = '';
      try {
        const session = JSON.parse(rawSession) as { ownerHash?: string; shortCode?: string };
        authorized = Boolean(session.ownerHash && safeSecretEquals(token, session.ownerHash));
        shortCode = session.shortCode || '';
      } catch {
        return noStoreJson({ success: false, error: 'Corrupt session data' }, { status: 500 });
      }

      if (!authorized && existingClaimRaw) {
        let tokenHash = existingClaimRaw;
        try {
          const claim = JSON.parse(existingClaimRaw) as { tokenHash?: string };
          if (claim.tokenHash) tokenHash = claim.tokenHash;
        } catch {}
        authorized = safeSecretEquals(token, tokenHash);
      }

      if (!authorized) {
        return noStoreJson({ success: false, error: 'Unauthorized token' }, { status: 401 });
      }

      await del(`pb:session:${code}`);
      if (shortCode) await del(`pb:short:${shortCode}`);
      await del(`pb:receiver:${code}`);
      await del(`pb:sig:${code}:sender`);
      await del(`pb:sig:${code}:receiver`);
      await del(`pb:sig_seq:${code}`);
      await del(`peerbridge-signal:${code}:sender`);
      await del(`peerbridge-signal:${code}:receiver`);
      await purgeRelay(code);
      return noStoreJson({ success: true, released: true, purged: true });
    }

    if (!existingClaimRaw) {
      return noStoreJson({ success: true, released: false, message: 'No claim existed' });
    }

    let tokenHash = existingClaimRaw;
    try {
      const parsed = JSON.parse(existingClaimRaw) as { tokenHash?: string };
      if (parsed.tokenHash) tokenHash = parsed.tokenHash;
    } catch {}

    if (safeSecretEquals(token, tokenHash)) {
      await del(`pb:receiver:${code}`);
      if (rawSession) {
        try {
          const sessionObj = JSON.parse(rawSession);
          if (sessionObj.status === 'pending_approval') {
            sessionObj.status = 'created';
            delete sessionObj.receiverId;
            delete sessionObj.receiverTokenHash;
            await put(`pb:session:${code}`, JSON.stringify(sessionObj), 600);
          } else if (['approved', 'signaling', 'connected', 'transferring'].includes(sessionObj.status)) {
            // Receiver cancelled after approval: close the session instead
            // of leaving it 'approved' for a different receiver to claim.
            sessionObj.status = 'declined';
            sessionObj.updatedAt = Date.now();
            await put(`pb:session:${code}`, JSON.stringify(sessionObj), 600);
            await purgeRelay(code);
          }
        } catch {}
      }
      return noStoreJson({ success: true, released: true });
    }

    return noStoreJson({ success: false, error: 'Unauthorized token' }, { status: 401 });
  } catch (err) {
    console.error('Release session failed:', err instanceof Error ? err.message : err);
    return noStoreJson({ success: false, error: 'Internal error' }, { status: 500 });
  }
}
