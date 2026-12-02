import { createSecret, enforceRateLimit, hashSecret, isSameOrigin, noStoreJson, normalizeSessionKey, PROVISIONAL_CLAIM_TTL_SECONDS, safeSecretEquals, SESSION_TTL_SECONDS } from '@/lib/server/security';
import { get, hasRedis, put, putIfAbsent } from '@/lib/server/store';
import type { FileMeta } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const revalidate = 0;

type StoredReceiverClaim = {
  receiverId: string;
  tokenHash: string;
  claimedAt: number;
  status: string;
};

export async function POST(request: Request) {
  try {
    if (!isSameOrigin(request)) {
      return noStoreJson(
        {
          success: false,
          error: 'Unable to join transfer.',
          code: 'INVALID_ORIGIN',
          reasons: ['Cross-origin security block']
        },
        { status: 403 }
      );
    }

    if (!hasRedis()) {
      return noStoreJson(
        {
          success: false,
          error: 'Shared session storage is not configured.',
          code: 'MISSING_SESSION_STORE',
          reasons: [
            'Add UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN to your deployment',
            'or connect a Vercel KV / Upstash Redis store before testing cross-browser transfer',
            'Browser-to-browser transfer requires a shared server-side session store'
          ]
        },
        { status: 503 }
      );
    }

    if (!(await enforceRateLimit(request, 'join', 30))) {
      return noStoreJson(
        {
          success: false,
          error: 'Too many verification attempts.',
          code: 'RATE_LIMITED',
          reasons: ['Rate limit exceeded. Please wait a minute and try again.']
        },
        { status: 429 }
      );
    }

    let body: { code?: unknown; discoveryHash?: unknown; receiverId?: unknown; resumeToken?: unknown; token?: unknown };
    try {
      const raw = await request.text();
      if (!raw) {
        return noStoreJson(
          {
            success: false,
            error: 'Missing request body.',
            code: 'MISSING_PAYLOAD',
            reasons: ['Please enter transfer code.']
          },
          { status: 400 }
        );
      }
      body = JSON.parse(raw);
    } catch {
      return noStoreJson(
        {
          success: false,
          error: 'Invalid format. Enter a 6-digit code. Example: 438-639',
          code: 'INVALID_JSON',
          reasons: ['Format must be a 6-digit code. Example: 438-639']
        },
        { status: 400 }
      );
    }

    const rawHashInput = body.discoveryHash !== undefined && body.discoveryHash !== null ? String(body.discoveryHash) : '';
    const rawInput = body.code !== undefined && body.code !== null ? String(body.code) : '';
    const normalizedInput = normalizeSessionKey(rawHashInput || rawInput);

    if (!rawHashInput.trim() && !rawInput.trim()) {
      return noStoreJson(
        {
          success: false,
          error: 'Please enter transfer code.',
          code: 'EMPTY_CODE',
          reasons: ['Transfer code field cannot be empty']
        },
        { status: 400 }
      );
    }

    if (!normalizedInput || (normalizedInput.length !== 6 && normalizedInput.length !== 64)) {
      return noStoreJson(
        {
          success: false,
          error: 'Invalid format. Enter a 6-digit code or zero-knowledge join link.',
          code: 'INVALID_CODE_FORMAT',
          reasons: ['Format must be 6 digits (XXX-XXX) or a zero-knowledge join secret']
        },
        { status: 400 }
      );
    }

    let code = normalizedInput;
    if (normalizedInput.length === 6) {
      const mapped = await get(`pb:short:${normalizedInput}`);
      if (mapped) code = mapped;
    }

    const rawSession = await get(`pb:session:${code}`);
    if (!rawSession) {
      return noStoreJson(
        {
          success: false,
          error: 'Transfer code not found',
          code: 'SESSION_NOT_FOUND',
          reasons: [
            'Code expired (10-minute limit)',
            'Session unavailable',
            'Network blocked connection',
            'Server session storage unavailable'
          ]
        },
        { status: 404 }
      );
    }

    let sessionObj: {
      code?: string;
      shortCode?: string;
      discoveryHash?: string;
      files?: FileMeta[];
      createdAt?: number;
      expiresAt?: string;
      status?: string;
      receiverId?: string;
      receiverTokenHash?: string;
    } = {};
    try {
      sessionObj = JSON.parse(rawSession);
    } catch {}

    if (sessionObj.status === 'completed' || sessionObj.status === 'declined' || sessionObj.status === 'expired') {
      return noStoreJson(
        {
          success: false,
          error: `This transfer session is ${sessionObj.status}.`,
          code: 'SESSION_CLOSED',
          reasons: ['Please ask the sender to generate a new transfer code.']
        },
        { status: 410 }
      );
    }

    const receiverIdParam = typeof body.receiverId === 'string' ? body.receiverId.trim() : '';
    const resumeTokenParam =
      typeof body.resumeToken === 'string'
        ? body.resumeToken.trim()
        : typeof body.token === 'string'
        ? body.token.trim()
        : '';

    const existingClaimRaw = await get(`pb:receiver:${code}`);
    let receiverId: string;
    let receiverToken: string;

    if (existingClaimRaw) {
      let existingClaim: StoredReceiverClaim | null = null;
      try {
        existingClaim = JSON.parse(existingClaimRaw) as StoredReceiverClaim;
      } catch {
        existingClaim = { receiverId: '', tokenHash: existingClaimRaw, claimedAt: Date.now(), status: 'pending_approval' };
      }

      const isSameReceiverToken =
        resumeTokenParam && existingClaim?.tokenHash
          ? safeSecretEquals(resumeTokenParam, existingClaim.tokenHash)
          : false;

      const isSameReceiverId =
        receiverIdParam && existingClaim?.receiverId ? receiverIdParam === existingClaim.receiverId : true;

      if (isSameReceiverToken && isSameReceiverId) {
        receiverId = existingClaim.receiverId || receiverIdParam || `rec_${createSecret().slice(0, 16)}`;
        receiverToken = resumeTokenParam;
      } else {
        return noStoreJson(
          {
            success: false,
            error: 'This transfer code is already in use by another receiver.',
            code: 'CODE_ALREADY_CLAIMED',
            reasons: [
              'Code already claimed by another device',
              'Ask the sender to create a new code'
            ]
          },
          { status: 409 }
        );
      }
    } else {
      receiverId = receiverIdParam || `rec_${createSecret().slice(0, 16)}`;
      receiverToken = resumeTokenParam || createSecret();

      const claimData: StoredReceiverClaim = {
        receiverId,
        tokenHash: hashSecret(receiverToken),
        claimedAt: Date.now(),
        status: 'pending_approval'
      };

      const claimed = await putIfAbsent(
        `pb:receiver:${code}`,
        JSON.stringify(claimData),
        SESSION_TTL_SECONDS
      );

      if (!claimed) {
        return noStoreJson(
          {
            success: false,
            error: 'This transfer code is already in use by another receiver.',
            code: 'CODE_CLAIM_CONFLICT',
            reasons: [
              'Code already claimed by another device',
              'Ask the sender to create a new code'
            ]
          },
          { status: 409 }
        );
      }

      sessionObj.status = 'pending_approval';
      sessionObj.receiverId = receiverId;
      sessionObj.receiverTokenHash = claimData.tokenHash;
      await put(`pb:session:${code}`, JSON.stringify(sessionObj), SESSION_TTL_SECONDS);
    }

    return noStoreJson({
      success: true,
      code: sessionObj.shortCode || sessionObj.code || code,
      shortCode: sessionObj.shortCode,
      discoveryHash: sessionObj.discoveryHash || (code.length === 64 ? code : undefined),
      sessionId: code,
      receiverId,
      token: receiverToken,
      resumeToken: receiverToken,
      status: sessionObj.status || 'pending_approval',
      expiresIn: SESSION_TTL_SECONDS,
      files: sessionObj.files || []
    });
  } catch (err) {
    console.error('Transfer join failed unexpectedly:', err instanceof Error ? err.message : err);
    return noStoreJson(
      {
        success: false,
        error: 'Unable to connect. Please try again.',
        code: 'INTERNAL_SERVER_ERROR',
        reasons: ['Server session storage unavailable or network connection failed']
      },
      { status: 500 }
    );
  }
}

