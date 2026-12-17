'use client';

import { readSettings } from '@/lib/client/settings';
import type { IceRouteType } from '@/lib/types';

const DEFAULT_STUN_SERVERS: RTCIceServer = {
  urls: [
    process.env.NEXT_PUBLIC_STUN_URL || 'stun:stun.l.google.com:19302',
    'stun:stun1.l.google.com:19302',
    'stun:stun2.l.google.com:19302',
    'stun:stun.cloudflare.com:3478',
    'stun:stun.services.mozilla.com:3478'
  ]
};

const ICE_CREDENTIAL_TIMEOUT_MS = 5_000;
const ICE_SERVER_CACHE_MS = 5 * 60_000;
let iceServersCache: { key: string; expiresAt: number; promise: Promise<RTCIceServer[]> } | null = null;

export type IceServerAuth = { code: string; role: 'sender' | 'receiver'; token: string };

function isRelayServer(server: RTCIceServer): boolean {
  const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
  return urls.some((u) => /^turns?:/i.test(u));
}

export async function fetchIceServers(auth?: IceServerAuth): Promise<RTCIceServer[]> {
  if (!auth) return buildIceServersSync();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ICE_CREDENTIAL_TIMEOUT_MS);
  try {
    const res = await fetch('/api/turn-credentials', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(auth),
      cache: 'no-store',
      signal: controller.signal
    });
    if (res.ok) {
      const data = (await res.json()) as {
        success?: boolean;
        relayAvailable?: boolean;
        iceServers?: RTCIceServer[];
      };
      if (data.success && Array.isArray(data.iceServers)) {
        return mergeIceServers([...buildIceServersSync(), ...data.iceServers]);
      }
    }
  } catch {
    // Fall through to public STUN only; the encrypted backup path does
    // not depend on this request succeeding.
  } finally {
    clearTimeout(timeout);
  }

  return buildIceServersSync();
}

function getIceServers(auth?: IceServerAuth): Promise<RTCIceServer[]> {
  const key = auth ? `${auth.code}:${auth.role}` : 'anonymous';
  if (!iceServersCache || iceServersCache.key !== key || iceServersCache.expiresAt <= Date.now()) {
    iceServersCache = {
      key,
      expiresAt: Date.now() + ICE_SERVER_CACHE_MS,
      promise: fetchIceServers(auth)
    };
  }
  return iceServersCache.promise;
}

/** TURN credentials need session auth, so there is nothing to prefetch. */
export function prefetchIceServers() {}

function mergeIceServers(servers: RTCIceServer[]): RTCIceServer[] {
  const seen = new Set<string>();
  return servers.filter((server) => {
    const urls = Array.isArray(server.urls) ? [...server.urls].sort().join(',') : server.urls;
    const key = `${urls}|${server.username ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function buildIceServersSync(): RTCIceServer[] {
  // Public STUN only. TURN credentials are secrets: they are issued
  // short-lived by the authenticated server route and must never be
  // shipped in the client bundle via NEXT_PUBLIC_* variables.
  return [DEFAULT_STUN_SERVERS];
}

export const buildIceServers = buildIceServersSync;

export async function getIceRoute(pc: RTCPeerConnection): Promise<IceRouteType> {
  const stats = await pc.getStats();

  for (const report of stats.values()) {
    if (report.type !== 'candidate-pair') continue;
    const pair = report as RTCIceCandidatePairStats & { selected?: boolean };
    if (pair.state !== 'succeeded' || (!pair.selected && !pair.nominated)) continue;

    const local = stats.get(pair.localCandidateId);
    const remote = stats.get(pair.remoteCandidateId);
    const localType = local && 'candidateType' in local ? local.candidateType : undefined;
    const remoteType = remote && 'candidateType' in remote ? remote.candidateType : undefined;
    if (localType === 'relay' || remoteType === 'relay') return 'relay';
    if (localType === 'host' && remoteType === 'host') return 'lan';
    return 'direct';
  }

  return 'unknown';
}

export async function createPeerConnection(options: { forceTurn?: boolean; allowRelayFallback?: boolean; auth?: IceServerAuth } = {}) {
  const settings = readSettings();
  const allowRelay = options.allowRelayFallback ?? settings.allowRelayFallback;
  const allIceServers = await getIceServers(options.auth);
  const iceServers = allowRelay ? allIceServers : allIceServers.filter((s) => !isRelayServer(s));
  const forceTurn = allowRelay && Boolean(options.forceTurn);

  const configuration: RTCConfiguration = {
    iceServers,
    iceCandidatePoolSize: 4,
    bundlePolicy: 'max-bundle',
    iceTransportPolicy: forceTurn ? 'relay' : 'all'
  };

  const pc = new RTCPeerConnection(configuration);


  return pc;
}

export function isRelayDisabledErrorReasons(): string[] {
  return [
    'Backup connection is off in Settings',
    'Turn on "Use backup connection" in Settings and try again'
  ];
}

/**
 * Buffers remote ICE candidates received before setRemoteDescription() completes,
 * then flushes them in arrival order to prevent InvalidStateError race drops.
 */
export class IceCandidateQueue {
  private pending: RTCIceCandidateInit[] = [];

  async addOrQueue(
    pc: { remoteDescription: unknown; addIceCandidate(candidate: RTCIceCandidateInit): Promise<void> },
    candidate: RTCIceCandidateInit
  ): Promise<'added' | 'queued'> {
    if (pc.remoteDescription) {
      await pc.addIceCandidate(candidate).catch(() => undefined);
      return 'added';
    }
    this.pending.push(candidate);
    return 'queued';
  }

  async flush(pc: { addIceCandidate(candidate: RTCIceCandidateInit): Promise<void> }): Promise<number> {
    const items = this.pending.splice(0);
    for (const candidate of items) {
      await pc.addIceCandidate(candidate).catch(() => undefined);
    }
    return items.length;
  }

  get size(): number {
    return this.pending.length;
  }

  clear() {
    this.pending = [];
  }
}
