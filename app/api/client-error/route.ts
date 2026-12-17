import {
  enforceRateLimit,
  isSameOrigin,
  noStoreJson,
  rateLimitHeaders
} from '@/lib/server/security';
import { globalCapDay } from '@/lib/server/globalCaps';
import { hasRedis, incrementByWithTtl } from '@/lib/server/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * Aggregate client-error counter for monitoring. Accepts ONLY a fixed
 * kind + coarse page from an allowlist; anything else is dropped. No
 * messages, stacks, file names, codes, or IPs are stored — just a daily
 * count per kind so production breakage is visible without tracking users.
 */
const ALLOWED_KINDS = new Set(['window-error', 'unhandled-rejection', 'transfer-failed']);
const ALLOWED_PAGES = new Set(['home', 'send', 'receive', 'history', 'settings']);

export async function POST(request: Request) {
  try {
    if (!isSameOrigin(request)) {
      return noStoreJson({ success: false, error: 'Invalid request origin.' }, { status: 403 });
    }
    if (!(await enforceRateLimit(request, 'client-error', 10))) {
      return noStoreJson(
        { success: false, error: 'Too many requests.' },
        { status: 429, headers: rateLimitHeaders() }
      );
    }
    const raw = await request.text();
    if (raw.length > 2_048) {
      return noStoreJson({ success: false, error: 'Request body is too large.' }, { status: 413 });
    }
    let kind = '';
    let page = '';
    try {
      const parsed = JSON.parse(raw) as { kind?: unknown; page?: unknown };
      kind = typeof parsed.kind === 'string' ? parsed.kind : '';
      page = typeof parsed.page === 'string' ? parsed.page : '';
    } catch {
      return noStoreJson({ success: false, error: 'Invalid request body.' }, { status: 400 });
    }
    if (!ALLOWED_KINDS.has(kind) || !ALLOWED_PAGES.has(page)) {
      return noStoreJson({ success: false, error: 'Invalid request body.' }, { status: 400 });
    }
    if (hasRedis()) {
      await incrementByWithTtl(
        `pb:client-errors:${globalCapDay()}:${kind}:${page}`,
        1,
        7 * 24 * 60 * 60
      ).catch(() => undefined);
    }
    return noStoreJson({ success: true });
  } catch {
    // Monitoring must never surface an error to the user.
    return noStoreJson({ success: true });
  }
}
