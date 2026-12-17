'use client';

import type { FileMeta, PeerRole } from '@/lib/types';
import type { RelayIdentity, RelayItem, RelayState } from '@/lib/relay/protocol';

export type RelayCredentials = {
  code: string;
  role: PeerRole;
  token: string;
};

export type RelayResponse = {
  success: boolean;
  relay?: RelayState | null;
  items?: RelayItem[];
  ackedSeq?: number;
  maxSeq?: number;
  status?: string;
  error?: string;
  code?: string;
};

export class RelayRequestError extends Error {
  status: number;
  code?: string;
  relay?: RelayState | null;

  constructor(message: string, status: number, code?: string, relay?: RelayState | null) {
    super(message);
    this.status = status;
    this.code = code;
    this.relay = relay;
  }
}

export async function relayRequest(
  credentials: RelayCredentials,
  action: string,
  payload: Record<string, unknown> = {},
  timeoutMs = 30_000
): Promise<RelayResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch('/api/relay', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...credentials, ...payload }),
      cache: 'no-store',
      signal: controller.signal
    });
  } catch (err) {
    throw new RelayRequestError(
      err instanceof Error && err.name === 'AbortError'
        ? 'Relay request timed out.'
        : 'Unable to reach the relay server.',
      0,
      'NETWORK'
    );
  } finally {
    clearTimeout(timer);
  }

  let data: RelayResponse;
  try {
    data = (await response.json()) as RelayResponse;
  } catch {
    throw new RelayRequestError(`Relay server returned an unreadable response (${response.status}).`, response.status);
  }
  if (!response.ok) {
    throw new RelayRequestError(data.error || `Relay request failed (${response.status}).`, response.status, data.code, data.relay);
  }
  return data;
}

/**
 * Retry transient relay failures (network change, timeout, 429, 5xx) with
 * backoff. This is what lets a transfer survive Wi-Fi <-> mobile-data
 * switches: the ordered item stream and server-side ack state are unchanged,
 * so retrying the same seq is always safe.
 */
export async function withRelayRetry<T>(
  operation: () => Promise<T>,
  options: {
    isCancelled: () => boolean;
    onRetry?: (attempt: number, error: Error) => void;
    maxAttempts?: number;
  }
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? 0; // 0 = retry until cancelled
  let attempt = 0;
  let delay = 500;
  for (;;) {
    if (options.isCancelled()) throw new Error('Transfer cancelled.');
    try {
      return await operation();
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      const status = err instanceof RelayRequestError ? err.status : 0;
      const retryable = status === 0 || status === 429 || status >= 500;
      attempt += 1;
      if (!retryable || (maxAttempts > 0 && attempt >= maxAttempts)) throw error;
      options.onRetry?.(attempt, error);
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(delay * 1.6, 5_000);
    }
  }
}

export function relayOffer(
  credentials: RelayCredentials,
  senderPublicKey: JsonWebKey,
  manifest: FileMeta[],
  identity?: RelayIdentity
) {
  return relayRequest(credentials, 'offer', { senderPublicKey, manifest, identity });
}

export function relayState(credentials: RelayCredentials) {
  return relayRequest(credentials, 'state', {}, 15_000);
}

export function relayAccept(
  credentials: RelayCredentials,
  receiverPublicKey: JsonWebKey,
  resumeOffsets: Record<string, number>,
  identity?: RelayIdentity,
  secretKnown = false
) {
  return relayRequest(credentials, 'accept', {
    receiverPublicKey,
    resumeOffsets,
    identity,
    receiverSecretKnown: secretKnown
  });
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

export function base64ToArrayBuffer(value: string): ArrayBuffer {
  const binary = atob(value);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return buffer;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Empty-poll backoff for the receiver get loop: while the sender is
 * offline/between pieces, polling every 200 ms for hours burns server
 * requests for nothing. Back off 200ms -> 2s cap (resume latency stays
 * <=2s), reset the moment items arrive.
 */
export function emptyPollDelayMs(emptyStreak: number): number {
  if (!Number.isFinite(emptyStreak) || emptyStreak <= 0) return 200;
  return Math.min(2_000, 200 * 2 ** Math.min(emptyStreak, 4));
}
