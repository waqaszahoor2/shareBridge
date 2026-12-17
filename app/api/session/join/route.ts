import { createSecret, enforceRateLimit, failedJoinCount, hashSecret, isSameOrigin, joinFailureRetryAfterSeconds, noStoreJson, normalizeSessionKey, PROVISIONAL_CLAIM_TTL_SECONDS, recordFailedJoin, recordGlobalFailedJoin, globalFailedJoinCount, globalJoinThrottled, safeSecretEquals, SESSION_TTL_SECONDS, rateLimitHeaders } from '@/lib/server/security';
import { get, hasRedis, put, putIfAbsent } from '@/lib/server/store';
import { extendSessionTtl } from '@/lib/server/sessionKeys';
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
          error: 'Service is temporarily unavailable. Please try again later.',
          code: 'SERVICE_UNAVAILABLE',
          reasons: ['Please try again in a few minutes.']
        },
        { status: 503 }
      );
    }

    if (!(await enforceRateLimit(request, 'join', 15))) {
      return noStoreJson(
        {
          success: false,
          error: 'Too many verification attempts.',
          code: 'RATE_LIMITED',
          reasons: ['Rate limit exceeded. Please wait a minute and try again.']
        },
        { status: 429, headers: rateLimitHeaders() }
      );
    }

    let body: { code?: unknown; discoveryHash?: unknown; receiverId?: unknown; resumeToken?: unknown; token?: unknown };
    try {
      const raw = await request.text();
      if (raw.length > 8_192) {
        return noStoreJson(
          { success: false, error: 'Request body is too large.', code: 'BODY_TOO_LARGE' },
          { status: 413 }
        );
      }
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
      // Code-space sweeping: count misses globally and throttle hard
      // once the whole service sees abnormal failure velocity.
      const failures = await recordGlobalFailedJoin().catch(() => 0);
      if (globalJoinThrottled(failures)) {
        return noStoreJson(
          {
            success: false,
            error: 'Too many attempts. Please wait a minute and try again.',
            code: 'RATE_LIMITED',
            reasons: ['Please wait a minute, or ask the sender for a new code.']
          },
          { status: 429, headers: rateLimitHeaders() }
        );
      }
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
    };
    try {
      sessionObj = JSON.parse(rawSession);
    } catch {
      // Proceeding with {} here used to overwrite the session and destroy
      // the owner hash and file list.
      return noStoreJson(
        { success: false, error: 'Corrupt session data', code: 'CORRUPT_SESSION' },
        { status: 500 }
      );
    }

    if (sessionObj.status === 'completed' || sessionObj.status === 'expired') {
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

    const receiverIdParam =
      typeof body.receiverId === 'string' ? body.receiverId.trim().slice(0, 80) : '';
    const suppliedToken =
      typeof body.resumeToken === 'string'
        ? body.resumeToken.trim()
        : typeof body.token === 'string'
        ? body.token.trim()
        : '';
    // A client-chosen short token would become the receiver credential and
    // then fail signal auth's minimum length; only resume with real tokens.
    const resumeTokenParam = suppliedToken.length >= 16 && suppliedToken.length <= 128 ? suppliedToken : '';

    const existingClaimRaw = await get(`pb:receiver:${code}`);
    let receiverId: string;
    let receiverToken: string;

    let existingClaim: StoredReceiverClaim | null = null;
    if (existingClaimRaw) {
      try {
        existingClaim = JSON.parse(existingClaimRaw) as StoredReceiverClaim;
      } catch {
        existingClaim = { receiverId: '', tokenHash: existingClaimRaw, claimedAt: Date.now(), status: 'pending_approval' };
      }
    }

    const isSameReceiverToken =
      resumeTokenParam && existingClaim?.tokenHash
        ? safeSecretEquals(resumeTokenParam, existingClaim.tokenHash)
        : false;

    const isSameReceiverId =
      receiverIdParam && existingClaim?.receiverId ? receiverIdParam === existingClaim.receiverId : true;

    const isLegitimateResume = Boolean(existingClaimRaw) && isSameReceiverToken && isSameReceiverId;

    // Global sweep throttle: non-resume joins pause during abnormal
    // service-wide failure velocity (botnet code enumeration).
    if (!isLegitimateResume && globalJoinThrottled(await globalFailedJoinCount().catch(() => 0))) {
      return noStoreJson(
        {
          success: false,
          error: 'Too many attempts. Please wait a minute and try again.',
          code: 'RATE_LIMITED',
          reasons: ['Please wait a minute, or ask the sender for a new code.']
        },
        { status: 429, headers: rateLimitHeaders() }
      );
    }

    // Per-code throttle: repeated failed joins against this code (from any
    // addresses) back off. A receiver resuming with the real token is
    // exempt, so other people's failures cannot lock them out.
    if (!isLegitimateResume) {
      const retryAfter = joinFailureRetryAfterSeconds(await failedJoinCount(code));
      if (retryAfter > 0) {
        return noStoreJson(
          {
            success: false,
            error: 'Too many attempts for this code. Please wait and try again.',
            code: 'RATE_LIMITED',
            reasons: ['Please wait a few minutes, or ask the sender for a new code.']
          },
          { status: 429, headers: { 'Retry-After': String(retryAfter) } }
        );
      }
    }

    if (existingClaimRaw) {
      if (isLegitimateResume && existingClaim) {
        receiverId = existingClaim.receiverId || receiverIdParam || `rec_${createSecret().slice(0, 16)}`;
        receiverToken = resumeTokenParam;
      } else {
        await recordFailedJoin(code); await recordGlobalFailedJoin().catch(() => 0);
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
      if (['approved', 'signaling', 'connected', 'transferring'].includes(sessionObj.status || '')) {
        await recordFailedJoin(code); await recordGlobalFailedJoin().catch(() => 0);
        return noStoreJson(
          {
            success: false,
            error: 'This transfer is already in progress with another receiver.',
            code: 'CODE_ALREADY_CLAIMED',
            reasons: ['Ask the sender to create a new code']
          },
          { status: 409 }
        );
      }
      receiverId = receiverIdParam || `rec_${createSecret().slice(0, 16)}`;
      receiverToken = resumeTokenParam || createSecret();

      const claimData: StoredReceiverClaim = {
        receiverId,
        tokenHash: hashSecret(receiverToken),
        claimedAt: Date.now(),
        status: 'pending_approval'
      };

      // Provisional claim: refreshed by the receiver's status polling
      // heartbeat, so an abandoned/wrong receiver only locks the code for
      // PROVISIONAL_CLAIM_TTL_SECONDS instead of the full session TTL.
      const claimed = await putIfAbsent(
        `pb:receiver:${code}`,
        JSON.stringify(claimData),
        PROVISIONAL_CLAIM_TTL_SECONDS
      );

      if (!claimed) {
        await recordFailedJoin(code); await recordGlobalFailedJoin().catch(() => 0);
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

    await extendSessionTtl(code, sessionObj);
    const expiresAtMs = sessionObj.expiresAt ? Date.parse(sessionObj.expiresAt) : NaN;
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
      expiresIn: Number.isFinite(expiresAtMs)
        ? Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 1000))
        : SESSION_TTL_SECONDS,
      // File names/sizes are not disclosed before sender approval; the
      // approved manifest arrives over the encrypted channel / relay offer.
      files: []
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

