# Security model

## What is protected, and how

- **Server-side authority.** Every sensitive action (create, join, approve,
  decline, signal, relay offer/accept/put/get/ack, release, TURN credentials)
  is re-validated on the server: same-origin check, per-IP rate limit with
  `Retry-After`, bounded request body, session token authentication
  (constant-time hash comparison), role checks (only the sender approves),
  manifest/sequence/window validation. Editing page code in a browser
  console cannot bypass any of this — the server rejects tampered requests.
- **No secrets in the browser bundle.** Redis and TURN credentials live only
  in server environment variables. TURN credentials are issued short-lived
  (1 hour) to authenticated session participants only. Never use
  `NEXT_PUBLIC_*` for a credential: Next.js inlines those into the bundle.
- **No source maps, minified bundle, no client console output** in
  production, no debug globals, generic error/health responses.
- **Strict headers:** CSP locked to same-origin (no third-party script,
  style, font, frame or connect origins; no eval in production), HSTS,
  COOP/CORP/COEP, `frame-ancestors 'none'`, restrictive Permissions-Policy.
  Production `script-src` uses a per-request nonce + `'strict-dynamic'`
  (`proxy.ts`; pages render dynamically) — no `'unsafe-inline'`, no eval.
  Inline style *attributes* remain allowed separately (`style-src-attr`)
  for progress-bar widths.
- **End-to-end encryption** of file contents (ECDH + AES-256-GCM, fresh IV
  per frame), safety number on both devices to detect key substitution,
  sender approval before any file metadata is disclosed to a receiver.
- **No XSS sinks:** no `dangerouslySetInnerHTML`, `innerHTML`, `eval` or
  `new Function` in client code; filenames and text snippets render as
  React text. Risky executable files never auto-download.

## What cannot be hidden in a web app (honest limits)

Any code delivered to a browser can be viewed and modified **on that
user's own device** — minification and no source maps make it hard to
read, not impossible. "Disable devtools / right-click" scripts are
theatre: they do not stop anyone, and they break accessibility and
legitimate use, so they are deliberately not used. The real protection
is that the client holds no secrets and no authority: a modified client
can only make requests the server independently validates.

Remaining risks: the backup ECDH private key is non-extractable in
IndexedDB (`lib/client/relayKeyStore.ts`, JWK in `sessionStorage` only
when IndexedDB storage fails), but session tokens and the link secret
still live in `sessionStorage` for offline resume (an XSS bug would
expose them; CSP and the no-sink rule are the mitigation — HttpOnly
cookies would need a redesign of the token flow). File contents are
encrypted; the session record stores only ids/sizes, but the approved
relay manifest still carries names/types/sizes to the server (the
receiver needs them before key agreement completes). The 6-hour
offline-wait window is a long session lifetime by design (visible
countdown + End session control; keys/snapshots are deleted on
complete/cancel); auto-download can be blocked by browsers. Code-space
sweeping is throttled per-IP, per-code, and by a global failed-join
velocity cap, but a 6-digit code is inherently guessable — sender
approval + the safety number are the real defence.

## Reporting

Please report vulnerabilities privately to the repository owner instead
of opening a public issue with exploit details.
