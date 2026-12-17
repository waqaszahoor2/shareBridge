import { randomUUID } from 'node:crypto';
import type { PeerRole, SignalMessage, SignalType } from '@/lib/types';
import { enforceRateLimit, isSameOrigin, noStoreJson, normalizeSessionKey, ACTIVE_SESSION_TTL_SECONDS } from '@/lib/server/security';
import { hasRedis, incrementWithTtl, pushSignal, readSignals, touch } from '@/lib/server/store';
import { authenticateSignal } from '@/lib/server/signalAuth';
import { emitSignal } from '@/lib/server/signalRealtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const revalidate = 0;

const allowedTypes = new Set<SignalType>(['offer', 'answer', 'ice', 'parallel-offer', 'parallel-answer', 'parallel-ice', 'relay-request', 'transfer-complete']);

type SignalBody = {
  action?: 'send' | 'poll';
  code?: string;
  role?: PeerRole;
  token?: string;
  type?: SignalType;
  payload?: unknown;
  since?: number;
};

export async function POST(request: Request) {
  try {
    return await handleSignal(request);
  } catch (err) {
    console.error('Signal request failed:', err instanceof Error ? err.message : err);
    return noStoreJson(
      { success: false, error: 'Signaling failed. Please retry.', code: 'INTERNAL_SERVER_ERROR' },
      { status: 500 }
    );
  }
}

async function handleSignal(request: Request) {
  if (!isSameOrigin(request)) {
    return noStoreJson({ success: false, error: 'Invalid request origin.' }, { status: 403 });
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

  if (!(await enforceRateLimit(request, 'signal', 420))) {
    return noStoreJson({ success: false, error: 'Signal rate limit exceeded.' }, { status: 429 });
  }

  const contentLength = Number(request.headers.get('content-length') ?? '0');
  if (contentLength > 65_536) {
    return noStoreJson({ success: false, error: 'Signal message is too large.' }, { status: 413 });
  }

  const raw = await request.text();
  if (raw.length > 65_536) {
    return noStoreJson({ success: false, error: 'Signal message is too large.' }, { status: 413 });
  }

  let body: SignalBody;
  try {
    body = JSON.parse(raw) as SignalBody;
  } catch {
    return noStoreJson({ success: false, error: 'Invalid request body.' }, { status: 400 });
  }

  const code = normalizeSessionKey(body.code);
  const role = body.role === 'sender' || body.role === 'receiver' ? body.role : null;
  const token = typeof body.token === 'string' ? body.token : '';

  if (!code || !role || !token) {
    return noStoreJson({ success: false, error: 'Invalid signaling credentials.' }, { status: 400 });
  }

  if (!(await authenticateSignal(code, role, token))) {
    return noStoreJson(
      {
        success: false,
        error: 'Unable to join transfer.',
        reasons: [
          'Code expired',
          'Session unavailable',
          'Network blocked connection',
          'Server session storage unavailable'
        ]
      },
      { status: 401 }
    );
  }

  if (body.action === 'poll') {
    const sinceSeq = typeof body.since === 'number' && body.since >= 0 ? body.since : 0;
    const rawMessages = await readSignals(`pb:sig:${code}:${role}`);
    const parsed: SignalMessage[] = [];
    let maxSeq = sinceSeq;

    for (const item of rawMessages) {
      try {
        const msg = JSON.parse(item) as SignalMessage;
        if (msg && typeof msg.seq === 'number') {
          if (msg.seq > maxSeq) maxSeq = msg.seq;
          if (msg.seq > sinceSeq) {
            parsed.push(msg);
          }
        } else if (msg) {
          parsed.push(msg);
        }
      } catch {}
    }

    return noStoreJson({ success: true, messages: parsed, lastSeq: maxSeq });
  }

  if (body.action === 'send') {
    if (!body.type || !allowedTypes.has(body.type)) {
      return noStoreJson({ success: false, error: 'Unsupported signal type.' }, { status: 400 });
    }
    if (!body.payload || typeof body.payload !== 'object') {
      return noStoreJson({ success: false, error: 'Invalid signal payload.' }, { status: 400 });
    }

    const seq = await incrementWithTtl(`pb:sig_seq:${code}`, ACTIVE_SESSION_TTL_SECONDS);

    const message: SignalMessage = {
      id: randomUUID(),
      seq,
      type: body.type,
      payload: body.payload,
      sentAt: Date.now()
    };

    const destination: PeerRole = role === 'sender' ? 'receiver' : 'sender';
    await pushSignal(`pb:sig:${code}:${destination}`, JSON.stringify(message), ACTIVE_SESSION_TTL_SECONDS);
    // Keep the sequence counter alive as long as signaling is active;
    // otherwise it expires and seq resets, silently filtering new signals.
    await touch([`pb:sig_seq:${code}`], ACTIVE_SESSION_TTL_SECONDS);
    try {
      await emitSignal(code, destination, message);
    } catch (error) {
      console.warn('[Signal] Realtime publish failed; the HTTP polling fallback remains available.', error);
    }
    return noStoreJson({ success: true, ok: true, id: message.id, seq });
  }

  return noStoreJson({ success: false, error: 'Unsupported signaling action.' }, { status: 400 });
}
