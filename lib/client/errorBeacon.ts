'use client';

/**
 * Privacy-respecting client error beacon.
 *
 * Sends ONLY a fixed error kind + coarse page name to our own API, which
 * keeps an aggregate daily counter. Never sends messages, stack traces,
 * file names, codes, or anything typed by the user. Each kind is sent at
 * most once per page load so a looping error cannot spam the endpoint.
 */
export type ClientErrorKind =
  | 'window-error'
  | 'unhandled-rejection'
  | 'transfer-failed';

const sentKinds = new Set<ClientErrorKind>();

function coarsePage(): string {
  const path = window.location.pathname;
  if (path.startsWith('/send')) return 'send';
  if (path.startsWith('/receive')) return 'receive';
  if (path.startsWith('/history')) return 'history';
  if (path.startsWith('/settings')) return 'settings';
  return 'home';
}

export function reportClientError(kind: ClientErrorKind): void {
  try {
    if (sentKinds.has(kind)) return;
    sentKinds.add(kind);
    const body = JSON.stringify({ kind, page: coarsePage() });
    if (typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([body], { type: 'application/json' });
      if (navigator.sendBeacon('/api/client-error', blob)) return;
    }
    void fetch('/api/client-error', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
      cache: 'no-store'
    }).catch(() => undefined);
  } catch {
    // Monitoring must never break the transfer UI.
  }
}
