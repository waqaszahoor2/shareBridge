import type { NetworkQuality } from '@/lib/types';

export const ACK_WINDOW = 8 * 1024 * 1024;
export const ACK_STEP = 1024 * 1024;
export const BUFFER_LOW_THRESHOLD = 262_144; // 256 KB
export const BUFFER_HIGH_WATER_MARK = 1024 * 1024; // 1 MB
export const MULTI_PC_THRESHOLD_BYTES = 10 * 1024 * 1024; // 10 MB

export interface AdaptiveNetworkProfile {
  quality: NetworkQuality;
  chunkSize: number;
  highWaterMark: number;
  lowThreshold: number;
  ackStep: number;
}

export interface BrowserNetworkHint {
  effectiveType?: string;
  downlinkMbps?: number;
  rttMs?: number;
  saveData?: boolean;
}

export interface AdaptiveNetworkInput {
  maxMessageSize?: number;
  rttMs?: number;
  throughputBytesPerSec?: number;
  availableOutgoingBitrate?: number;
  packetLossRate?: number;
  downlinkMbps?: number;
  effectiveType?: string;
  saveData?: boolean;
}

const COMPRESSIBLE_EXTENSIONS = new Set([
  'json', 'csv', 'tsv', 'txt', 'sql', 'log', 'svg', 'js', 'ts', 'jsx', 'tsx', 'md', 'xml', 'yaml', 'yml', 'html', 'css'
]);

const INCOMPRESSIBLE_EXTENSIONS = new Set([
  'mp4', 'zip', 'jpg', 'jpeg', 'png', 'webp', 'gif', 'pdf', 'apk', 'exe', 'dmg', 'iso', 'gz', 'bz2', 'xz', '7z', 'rar', 'mp3', 'aac', 'ogg', 'mkv', 'mov', 'avi', 'webm', 'woff2'
]);

export function isCompressibleFile(name: string): boolean {
  const ext = name.split('.').pop()?.toLowerCase() || '';
  if (!ext || ext === name.toLowerCase()) return false;
  if (INCOMPRESSIBLE_EXTENSIONS.has(ext)) return false;
  return COMPRESSIBLE_EXTENSIONS.has(ext);
}

export function calculateChunkSize(maxMessageSize?: number) {
  const max = maxMessageSize && maxMessageSize > 0 ? maxMessageSize : 128 * 1024;
  return Math.max(1, Math.min(64 * 1024, Math.floor(max / 2)));
}

/**
 * Dynamically adapts WebRTC chunk size based on measured SCTP/ICE RTT:
 * - RTT > 150ms -> 16 KB (reduces head-of-line blocking on slow/lossy links)
 * - RTT < 30ms  -> 128 KB (maximizes LAN/fiber throughput)
 * - Otherwise   -> 64 KB default
 */
export function calculateAdaptiveChunkSize(maxMessageSize: number | undefined, rttMs?: number): number {
  let target = 64 * 1024;
  if (rttMs !== undefined && Number.isFinite(rttMs)) {
    if (rttMs > 150) target = 16 * 1024;
    else if (rttMs < 30) target = 128 * 1024;
  }

  if (maxMessageSize && maxMessageSize > 0) {
    // Leave headroom for 56-byte frame header + 28-byte AES-GCM IV/tag
    const safeCap = Math.max(1024, maxMessageSize - 128);
    return Math.min(target, safeCap);
  }
  return target;
}

/**
 * Safely reads optional Navigator Network Information hints when available in browsers.
 */
export function readBrowserNetworkHint(): BrowserNetworkHint {
  if (typeof navigator === 'undefined') return {};
  const nav = navigator as Navigator & {
    connection?: {
      effectiveType?: unknown;
      downlink?: unknown;
      rtt?: unknown;
      saveData?: unknown;
    };
  };
  const conn = nav.connection;
  if (!conn) return {};
  return {
    effectiveType: typeof conn.effectiveType === 'string' ? conn.effectiveType : undefined,
    downlinkMbps: typeof conn.downlink === 'number' && Number.isFinite(conn.downlink) ? conn.downlink : undefined,
    rttMs: typeof conn.rtt === 'number' && Number.isFinite(conn.rtt) ? conn.rtt : undefined,
    saveData: typeof conn.saveData === 'boolean' ? conn.saveData : undefined
  };
}

/**
 * Computes chunk sizing, SCTP backpressure ceilings, and ACK frequency
 * based on measured WebRTC throughput, RTT, packet loss, and browser network hints.
 */
export function computeAdaptiveNetworkProfile(input: AdaptiveNetworkInput): AdaptiveNetworkProfile {
  const {
    maxMessageSize,
    rttMs,
    throughputBytesPerSec,
    availableOutgoingBitrate,
    packetLossRate,
    downlinkMbps,
    effectiveType,
    saveData
  } = input;

  const safeCap = maxMessageSize && maxMessageSize > 0
    ? Math.max(1024, maxMessageSize - 128)
    : 240 * 1024;

  const isSevereLoss = packetLossRate !== undefined && Number.isFinite(packetLossRate) && packetLossRate > 0.05;
  const isModerateLoss = packetLossRate !== undefined && Number.isFinite(packetLossRate) && packetLossRate > 0.02;
  const isSevereSlowHint = effectiveType === 'slow-2g' || effectiveType === '2g';
  const isSlowHint = isSevereSlowHint || effectiveType === '3g' || saveData === true;
  const isSevereRtt = rttMs !== undefined && Number.isFinite(rttMs) && rttMs > 350;
  const isHighRtt = rttMs !== undefined && Number.isFinite(rttMs) && rttMs > 150;
  const isVerySlowThroughput =
    throughputBytesPerSec !== undefined && Number.isFinite(throughputBytesPerSec) && throughputBytesPerSec > 0 && throughputBytesPerSec < 80 * 1024;
  const isSlowThroughput =
    throughputBytesPerSec !== undefined && Number.isFinite(throughputBytesPerSec) && throughputBytesPerSec > 0 && throughputBytesPerSec < 350 * 1024;
  const isSlowBwe =
    availableOutgoingBitrate !== undefined && Number.isFinite(availableOutgoingBitrate) && availableOutgoingBitrate > 0 && availableOutgoingBitrate < 2_500_000;
  const isSlowDownlink =
    downlinkMbps !== undefined && Number.isFinite(downlinkMbps) && downlinkMbps > 0 && downlinkMbps < 2;

  if (isSevereLoss || isSevereSlowHint || isSevereRtt || isVerySlowThroughput) {
    return {
      quality: 'low',
      chunkSize: Math.min(8 * 1024, safeCap),
      highWaterMark: 128 * 1024,
      lowThreshold: 32 * 1024,
      ackStep: 256 * 1024
    };
  }

  if (isModerateLoss || isSlowHint || isHighRtt || isSlowThroughput || isSlowBwe || isSlowDownlink) {
    return {
      quality: 'low',
      chunkSize: Math.min(16 * 1024, safeCap),
      highWaterMark: 256 * 1024,
      lowThreshold: 64 * 1024,
      ackStep: 256 * 1024
    };
  }

  const hasLowLoss = packetLossRate === undefined || !Number.isFinite(packetLossRate) || packetLossRate <= 0.005;
  const hasUltraFastThroughput =
    throughputBytesPerSec !== undefined && Number.isFinite(throughputBytesPerSec) && throughputBytesPerSec >= 10 * 1024 * 1024;
  const hasHighThroughput =
    throughputBytesPerSec !== undefined && Number.isFinite(throughputBytesPerSec) && throughputBytesPerSec >= 3 * 1024 * 1024;
  const hasHighBwe =
    availableOutgoingBitrate !== undefined && Number.isFinite(availableOutgoingBitrate) && availableOutgoingBitrate >= 20_000_000;
  const hasLowRtt = rttMs !== undefined && Number.isFinite(rttMs) && rttMs < 35;
  const hasFastDownlink = downlinkMbps !== undefined && Number.isFinite(downlinkMbps) && downlinkMbps >= 25;

  if (hasLowLoss && (hasUltraFastThroughput || hasHighThroughput || hasHighBwe || hasLowRtt || hasFastDownlink)) {
    if (hasUltraFastThroughput || (hasHighBwe && hasLowRtt)) {
      return {
        quality: 'high',
        chunkSize: Math.min(240 * 1024, safeCap),
        highWaterMark: 4 * 1024 * 1024,
        lowThreshold: 1024 * 1024,
        ackStep: 2 * 1024 * 1024
      };
    }

    return {
      quality: 'high',
      chunkSize: Math.min(128 * 1024, safeCap),
      highWaterMark: 2 * 1024 * 1024,
      lowThreshold: 512 * 1024,
      ackStep: 2 * 1024 * 1024
    };
  }

  return {
    quality: 'medium',
    chunkSize: Math.min(64 * 1024, safeCap),
    highWaterMark: BUFFER_HIGH_WATER_MARK,
    lowThreshold: BUFFER_LOW_THRESHOLD,
    ackStep: ACK_STEP
  };
}

/**
 * Exponential moving average speed estimator so live speed & ETA react quickly
 * when user internet speed changes mid-transfer.
 */
export function updateEmaSpeed(
  previousSpeed: number,
  sampleBytes: number,
  elapsedMs: number,
  alpha = 0.35
): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0 || !Number.isFinite(sampleBytes) || sampleBytes < 0) {
    return previousSpeed;
  }
  const instantBytesPerSec = (sampleBytes / elapsedMs) * 1000;
  if (!Number.isFinite(previousSpeed) || previousSpeed <= 0) {
    return instantBytesPerSec;
  }
  return alpha * instantBytesPerSec + (1 - alpha) * previousSpeed;
}

export type ByteRange = {
  streamId: number;
  start: number;
  end: number;
};

/**
 * Splits [startOffset, totalSize) into N non-overlapping contiguous byte ranges
 * for parallel RTCPeerConnection SCTP congestion windows.
 */
export function computeContiguousByteRanges(
  totalSize: number,
  startOffset: number,
  streamCount: number
): ByteRange[] {
  const clampedStart = Math.max(0, Math.min(startOffset, totalSize));
  const remaining = totalSize - clampedStart;
  if (remaining <= 0) return [];

  const count = Math.max(1, Math.min(4, Math.floor(streamCount), remaining));
  if (count === 1) {
    return [{ streamId: 0, start: clampedStart, end: totalSize }];
  }

  const baseSize = Math.floor(remaining / count);
  const remainder = remaining % count;
  const ranges: ByteRange[] = [];
  let cursor = clampedStart;

  for (let i = 0; i < count; i += 1) {
    const length = baseSize + (i < remainder ? 1 : 0);
    if (length <= 0) continue;
    ranges.push({
      streamId: i,
      start: cursor,
      end: cursor + length
    });
    cursor += length;
  }

  return ranges;
}

export async function waitForReceiverReady(
  isReady: () => boolean,
  isCancelled: () => boolean,
  timeoutMs = 60_000
) {
  const started = Date.now();
  while (!isReady()) {
    if (isCancelled()) throw new Error('Transfer cancelled by user.');
    if (Date.now() - started > timeoutMs) {
      throw new Error('Receiver acknowledgement timeout (60 seconds).');
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

export async function waitForReceiverAck(
  fileId: string,
  sent: number,
  ackedMap: Record<string, number>,
  isCancelled: () => boolean
) {
  const started = Date.now();
  while (sent - (ackedMap[fileId] ?? 0) > ACK_WINDOW) {
    if (isCancelled()) throw new Error('Transfer cancelled by user.');
    if (Date.now() - started > 5 * 60_000) {
      throw new Error('Receiver stopped acknowledging data chunks (5-minute inactivity timeout).');
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

export async function waitForFileSaved(
  fileId: string,
  savedMap: Record<string, boolean>,
  isCancelled: () => boolean
) {
  const started = Date.now();
  while (!savedMap[fileId]) {
    if (isCancelled()) throw new Error('Transfer cancelled by user.');
    if (Date.now() - started > 10 * 60_000) {
      throw new Error('Receiver did not finish saving the file (10-minute saving timeout).');
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
