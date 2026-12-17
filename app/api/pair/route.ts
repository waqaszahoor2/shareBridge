import { enforceRateLimit, isSameOrigin, noStoreJson , rateLimitHeaders } from '@/lib/server/security';
import { del, get, hasRedis, put } from '@/lib/server/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const revalidate = 0;

const PAIR_INVITE_TTL_SECONDS = 120;

export async function POST(request: Request) {
  try {
    if (!isSameOrigin(request)) {
      return noStoreJson({ success: false, error: 'Invalid origin' }, { status: 403 });
    }

    if (!hasRedis()) {
      return noStoreJson({ success: false, error: 'Service is temporarily unavailable. Please try again later.' }, { status: 503 });
    }

    if (!(await enforceRateLimit(request, 'pair', 90))) {
      return noStoreJson({ success: false, error: 'Rate limit exceeded' }, { status: 429, headers: rateLimitHeaders() });
    }

    let body: {
      action?: 'notify' | 'poll' | 'ack';
      pairHash?: unknown;
      pairHashes?: unknown;
      encryptedInvite?: unknown;
    };
    try {
      const raw = await request.text();
      if (raw.length > 32_768) {
        return noStoreJson({ success: false, error: 'Payload too large' }, { status: 413 });
      }
      body = JSON.parse(raw) as typeof body;
    } catch {
      return noStoreJson({ success: false, error: 'Invalid JSON' }, { status: 400 });
    }

    if (body.action === 'notify') {
      const pairHash = typeof body.pairHash === 'string' ? body.pairHash.trim().toLowerCase() : '';
      const encryptedInvite = typeof body.encryptedInvite === 'string' ? body.encryptedInvite.trim() : '';
      if (!/^[a-f0-9]{64}$/.test(pairHash) || !encryptedInvite || encryptedInvite.length > 16_384) {
        return noStoreJson({ success: false, error: 'Invalid pair invite parameters' }, { status: 400 });
      }
      await put(`pb:pair:${pairHash}`, encryptedInvite, PAIR_INVITE_TTL_SECONDS);
      return noStoreJson({ success: true });
    }

    if (body.action === 'poll') {
      const list = Array.isArray(body.pairHashes) ? body.pairHashes.slice(0, 20) : [];
      const invites: { pairHash: string; encryptedInvite: string }[] = [];
      for (const item of list) {
        const pairHash = typeof item === 'string' ? item.trim().toLowerCase() : '';
        if (!/^[a-f0-9]{64}$/.test(pairHash)) continue;
        const encryptedInvite = await get(`pb:pair:${pairHash}`);
        if (encryptedInvite) {
          invites.push({ pairHash, encryptedInvite });
        }
      }
      return noStoreJson({ success: true, invites });
    }

    if (body.action === 'ack') {
      const pairHash = typeof body.pairHash === 'string' ? body.pairHash.trim().toLowerCase() : '';
      if (!/^[a-f0-9]{64}$/.test(pairHash)) {
        return noStoreJson({ success: false, error: 'Invalid pairHash' }, { status: 400 });
      }
      await del(`pb:pair:${pairHash}`);
      return noStoreJson({ success: true });
    }

    return noStoreJson({ success: false, error: 'Unsupported action' }, { status: 400 });
  } catch (err) {
    console.error('Pair mailbox error:', err instanceof Error ? err.message : err);
    return noStoreJson({ success: false, error: 'Internal server error' }, { status: 500 });
  }
}
