import {
  enforceRateLimit,
  isSameOrigin,
  noStoreJson,
  rateLimitHeaders
} from '@/lib/server/security';
import { globalCapDay } from '@/lib/server/globalCaps';
import { getMany, hasRedis, incrementByWithTtl } from '@/lib/server/store';
import { timingSafeEqual } from 'node:crypto';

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

/**
 * Admin-only aggregate read: today's error counts by kind/page.
 * Disabled (404) unless SHAREBRIDGE_ADMIN_TOKEN is set server-side;
 * caller sends it as `x-admin-token`. Counts only — no PII exists to
 * leak. Constant-time comparison, rate-limited like the POST.
 */
export async function GET(request: Request) {
  const expected = process.env.SHAREBRIDGE_ADMIN_TOKEN?.trim();
  if (!expected) {
    return noStoreJson({ success: false, error: 'Not found.' }, { status: 404 });
  }
  if (!(await enforceRateLimit(request, 'client-error-read', 10))) {
    return noStoreJson({ success: false, error: 'Too many requests.' }, { status: 429, headers: rateLimitHeaders() });
  }
  const supplied = request.headers.get('x-admin-token') || '';
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return noStoreJson({ success: false, error: 'Not found.' }, { status: 404 });
  }
  const day = globalCapDay();
  const keys: string[] = [];
  for (const kind of ALLOWED_KINDS) {
    for (const page of ALLOWED_PAGES) keys.push(`pb:client-errors:${day}:${kind}:${page}`);
  }
  const values = hasRedis() ? await getMany(keys).catch(() => keys.map(() => null)) : keys.map(() => null);
  const counts: Record<string, number> = {};
  keys.forEach((key, index) => {
    const count = Number(values[index] ?? '0');
    if (Number.isFinite(count) && count > 0) counts[key.split(':').slice(3).join(':')] = count;
  });
  return noStoreJson({ success: true, day, counts });
}
