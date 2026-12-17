import { NextResponse, type NextRequest } from 'next/server';

/**
 * Per-request CSP nonce so production script-src needs no
 * 'unsafe-inline'. Next.js stamps this nonce onto its hydration
 * bootstrap scripts when the layout reads the x-nonce request header
 * (which also makes pages render dynamically — the accepted cost of
 * removing inline-script allowance). 'strict-dynamic' lets those
 * nonce'd scripts load the app chunks; no third-party origin is
 * allowed, there is no eval in production, and everything else stays
 * same-origin. Dev keeps unsafe-inline/eval for HMR.
 */
export function proxy(request: NextRequest) {
  const isDev = process.env.NODE_ENV !== 'production';
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const connectSrc = isDev
    ? "connect-src 'self' ws: wss: stun: turn: turns: http: https:"
    : "connect-src 'self' stun: turn: turns:";
  const scriptSrc = isDev
    ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'"
    : `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`;
  const csp = [
    "default-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "manifest-src 'self'",
    scriptSrc,
    "style-src 'self'",
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    connectSrc,
    "worker-src 'self' blob:",
    "media-src 'self' blob:",
    isDev ? '' : 'upgrade-insecure-requests'
  ]
    .filter(Boolean)
    .join('; ');

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', csp);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy', csp);
  return response;
}

export const config = {
  matcher: [
    {
      // Pages only: API routes keep the static headers from
      // next.config.mjs and must not pay nonce/dynamic costs.
      source: '/((?!api|_next/static|_next/image|favicon.svg|icons|og.svg|manifest.webmanifest|robots.txt|sitemap.xml|sw.js).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' }
      ]
    }
  ]
};
