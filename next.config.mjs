/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    agentUpgrade: 'security'
  },
  poweredByHeader: false,
  // Never ship browser source maps: the production bundle is minified and
  // there is no map back to the original source for a visitor to download.
  productionBrowserSourceMaps: false,
  async headers() {
    const isDev = process.env.NODE_ENV !== 'production';
    // All fetch/SSE traffic is same-origin; STUN/TURN schemes are listed for
    // completeness. No broad https: source is needed in production.
    const connectSrc = isDev
      ? "connect-src 'self' ws: wss: stun: turn: turns: http: https:"
      : "connect-src 'self' stun: turn: turns:";
    const csp = [
      "default-src 'self'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      "frame-src 'none'",
      "object-src 'none'",
      "manifest-src 'self'",
      // 'unsafe-inline' is required by Next.js hydration bootstrap scripts
      // in a statically rendered app; removing it needs per-request nonces
      // (dynamic rendering on every page). Everything else is locked to
      // same-origin, there is no eval in production, and no third-party
      // script origin is allowed, so injected external code cannot load.
      `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''}`,
      // Fonts are self-hosted by next/font at build time; no Google Fonts
      // origin is needed. Inline style attributes (progress widths) are
      // allowed via style-src-attr only, not style elements.
      "style-src 'self'",
      "style-src-attr 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      connectSrc,
      "worker-src 'self' blob:",
      "media-src 'self' blob:",
      isDev ? '' : 'upgrade-insecure-requests'
    ].filter(Boolean).join('; ');

    const headers = [
      { key: 'Content-Security-Policy', value: csp },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'X-Frame-Options', value: 'DENY' },
      {
        key: 'Permissions-Policy',
        value: [
          'camera=(self)', // QR scanning only
          'microphone=()',
          'geolocation=()',
          'payment=()',
          'usb=()',
          'serial=()',
          'bluetooth=()',
          'midi=()',
          'magnetometer=()',
          'gyroscope=()',
          'accelerometer=()',
          'ambient-light-sensor=()',
          'autoplay=()',
          'encrypted-media=()',
          'picture-in-picture=()',
          'display-capture=()',
          'idle-detection=()',
          'screen-wake-lock=(self)'
        ].join(', ')
      },
      { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
      { key: 'Cross-Origin-Resource-Policy', value: 'same-origin' },
      // credentialless (not require-corp) so blob/data downloads and QR
      // images keep working while cross-origin embeds stay isolated.
      { key: 'Cross-Origin-Embedder-Policy', value: 'credentialless' },
      { key: 'X-DNS-Prefetch-Control', value: 'off' }
    ];
    if (!isDev) {
      headers.push({
        key: 'Strict-Transport-Security',
        value: 'max-age=63072000; includeSubDomains; preload'
      });
    }

    return [{ source: '/(.*)', headers }];
  }
};

export default nextConfig;
