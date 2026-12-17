'use client';

/**
 * What this browser can do.
 *
 * The default transfer path is the backup connection: plain HTTPS requests
 * plus Web Crypto. It needs neither WebRTC nor a data channel, so a browser
 * without them (older Safari, locked-down webviews) can still send and
 * receive. Only the optional direct connection needs WebRTC, and that is
 * reported separately as `directSupported` instead of blocking the whole
 * app.
 */
export interface BrowserCapabilities {
  /** Can use the default backup connection (fetch + Web Crypto + Blob). */
  supported: boolean;
  relaySupported: boolean;
  /** Can use the optional direct connection (WebRTC data channel). */
  directSupported: boolean;
  hasWebRTC: boolean;
  hasDataChannel: boolean;
  hasStreams: boolean;
  hasIndexedDB: boolean;
  hasFileSystemAccess: boolean;
  hasFetch: boolean;
  hasSecureCrypto: boolean;
  /** Plain-language list of what the backup connection is missing. */
  missing: string[];
}

export interface CapabilityFlags {
  hasWebRTC: boolean;
  hasDataChannel: boolean;
  hasStreams: boolean;
  hasIndexedDB: boolean;
  hasFileSystemAccess: boolean;
  hasFetch: boolean;
  hasSecureCrypto: boolean;
  hasBlob: boolean;
}

/** Pure decision logic, kept separate so it can be unit-tested. */
export function evaluateCapabilities(flags: CapabilityFlags): BrowserCapabilities {
  const missing: string[] = [];
  if (!flags.hasFetch) missing.push('internet requests');
  if (!flags.hasSecureCrypto) missing.push('secure connection support');
  if (!flags.hasBlob) missing.push('file handling');

  const relaySupported = flags.hasFetch && flags.hasSecureCrypto && flags.hasBlob;
  return {
    supported: relaySupported,
    relaySupported,
    directSupported: flags.hasWebRTC && flags.hasDataChannel,
    hasWebRTC: flags.hasWebRTC,
    hasDataChannel: flags.hasDataChannel,
    hasStreams: flags.hasStreams,
    hasIndexedDB: flags.hasIndexedDB,
    hasFileSystemAccess: flags.hasFileSystemAccess,
    hasFetch: flags.hasFetch,
    hasSecureCrypto: flags.hasSecureCrypto,
    missing
  };
}

export function checkBrowserCapabilities(): BrowserCapabilities {
  if (typeof window === 'undefined') {
    // Server render: assume capable; the client re-checks on mount.
    return evaluateCapabilities({
      hasWebRTC: true,
      hasDataChannel: true,
      hasStreams: true,
      hasIndexedDB: true,
      hasFileSystemAccess: false,
      hasFetch: true,
      hasSecureCrypto: true,
      hasBlob: true
    });
  }

  const hasWebRTC =
    typeof window.RTCPeerConnection !== 'undefined' ||
    typeof (window as unknown as { webkitRTCPeerConnection?: unknown }).webkitRTCPeerConnection !== 'undefined';

  const hasDataChannel =
    hasWebRTC &&
    (typeof window.RTCDataChannel !== 'undefined' ||
      'createDataChannel' in (window.RTCPeerConnection?.prototype || {}));

  return evaluateCapabilities({
    hasWebRTC,
    hasDataChannel,
    hasStreams: typeof window.ReadableStream !== 'undefined' && typeof window.Blob !== 'undefined',
    hasIndexedDB: typeof window.indexedDB !== 'undefined',
    hasFileSystemAccess:
      typeof (window as Window & { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function',
    hasFetch: typeof window.fetch === 'function',
    hasSecureCrypto:
      typeof window.crypto !== 'undefined' &&
      typeof window.crypto.subtle !== 'undefined' &&
      typeof window.crypto.getRandomValues === 'function',
    hasBlob: typeof window.Blob !== 'undefined'
  });
}
