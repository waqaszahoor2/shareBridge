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
        if (!data.relayAvailable) {
          console.warn('[WebRTC] No TURN relay is configured; cross-network connectivity cannot be guaranteed.');
        }
        return mergeIceServers([...buildIceServersSync(), ...data.iceServers]);
      }
      console.warn('[WebRTC] TURN credentials response was invalid; trying configured fallback ICE servers.');
    } else {
      console.warn(`[WebRTC] TURN credentials request failed (${res.status}); trying configured fallback ICE servers.`);
    }
  } catch (error) {
    console.warn('[WebRTC] Could not fetch TURN credentials; trying configured fallback ICE servers.', error);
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
  const servers: RTCIceServer[] = [DEFAULT_STUN_SERVERS];

  const turnUrl = process.env.NEXT_PUBLIC_TURN_URL;
  const username = process.env.NEXT_PUBLIC_TURN_USERNAME;
  const credential = process.env.NEXT_PUBLIC_TURN_CREDENTIAL;
  if (turnUrl && username && credential) {
    servers.push({ urls: turnUrl, username, credential });
  }

  return servers;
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
  const forceTurn = allowRelay && (options.forceTurn ?? process.env.NEXT_PUBLIC_FORCE_TURN === 'true');

  const configuration: RTCConfiguration = {
    iceServers,
    iceCandidatePoolSize: 4,
    bundlePolicy: 'max-bundle',
    iceTransportPolicy: forceTurn ? 'relay' : 'all'
  };

  const pc = new RTCPeerConnection(configuration);

  pc.onicecandidateerror = (event) => {
    console.warn('[WebRTC ICE Candidate Error]', event.url, event.errorCode, event.errorText);
  };

  return pc;
}

export function isRelayDisabledErrorReasons(): string[] {
  return [
    'Relay fallback is disabled in Settings ("Allow Relay Fallback" is OFF)',
    'Symmetric NAT or a strict corporate firewall may be blocking direct P2P hole-punching',
    'Enable "Allow Relay Fallback" in Settings to route encrypted packets via a relay'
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
