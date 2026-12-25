import type { FileMeta } from '@/lib/types';

/**
 * Encrypted relay fallback protocol.
 *
 * When a direct WebRTC connection cannot be established (different networks,
 * symmetric NAT, no TURN server configured), file data moves through the
 * existing session store as an ordered stream of items:
 *
 *   seq 0..N, each item is either an encrypted chunk frame (the same
 *   AES-256-GCM frame format used on the WebRTC data channel) or a small
 *   control event (file-start / file-end / all-complete / cancel).
 *
 * The server only ever stores ciphertext plus file metadata (names/sizes,
 * which it already holds for the session). ECDH public keys are exchanged
 * through the relay endpoint; as with WebRTC signaling, the server could in
 * principle substitute a public key, so paired-device identity signatures
 * are carried and verified when present.
 *
 * Flow control: the sender may run at most RELAY_WINDOW items ahead of the
 * receiver's acknowledged sequence, which bounds server storage per session
 * to roughly RELAY_WINDOW * RELAY_MAX_CHUNK_BYTES (96 x 512KB = 48MB raw,
 * ~21MB base64, only reached if the receiver goes offline mid-transfer;
 * acknowledged items are deleted immediately). Eight concurrent 6-item
 * upload batches and eight concurrent 6-item download batches keep up to
 * 48 items (up to ~24MB) in flight each way, so link bandwidth — not the
 * round-trip time to the relay server — is the limit on fast networks.
 * (A single download batch in flight capped receiving near 400KB/s from
 * Pakistan, where one relay round trip costs several hundred
 * milliseconds; four parallel batches reached only ~0.6-1.8MB/s on a
 * measured 40/49Mbps link, still latency-bound.) The window leaves
 * acknowledgement headroom beyond the in-flight items.
 */

export const RELAY_WINDOW = 64;
export const RELAY_MIN_CHUNK_BYTES = 16 * 1024;
/**
 * 512KB raw -> ~683KB base64 JSON item, safely under the ~1MB single-value
 * ceiling of hosted Redis REST stores, and a 6-item batch body (~4.2MB)
 * stays under the ~4.5MB serverless request/response limit. Bigger
 * batches amortise the fixed per-request latency and server processing
 * over more bytes.
 */
export const RELAY_MAX_CHUNK_BYTES = 512 * 1024;
// Start at the cap: on a fast link the first batches are already full-size
// instead of ramping up through latency-bound small pieces; adaptation
// shrinks chunks only when measured aggregate throughput is truly low.
export const RELAY_INITIAL_CHUNK_BYTES = RELAY_MAX_CHUNK_BYTES;
/** Items per put-batch request / get response. */
export const RELAY_BATCH_ITEMS = 6;
export const RELAY_GET_ITEMS = 6;
/** Concurrent put-batch requests the sender keeps in flight. */
export const RELAY_PUT_CONCURRENCY = 6;
/** Concurrent get requests the receiver keeps in flight (ordered ranges). */
export const RELAY_GET_CONCURRENCY = 6;
/** Base64 inflates by 4/3; frame header + GCM overhead is under 128 bytes. */
export const RELAY_MAX_ITEM_BASE64_LENGTH = Math.ceil((RELAY_MAX_CHUNK_BYTES + 1024) / 3) * 4;
export const RELAY_MAX_BODY_BYTES = 4_300_000;

export type RelayEvent =
  | {
      kind: 'file-start';
      file: FileMeta;
      rawFileSize: number;
      isCompressed: boolean;
      startOffset: number;
    }
  | { kind: 'file-end'; fileId: string; finalBytes: number; sha256?: string }
  | { kind: 'all-complete' }
  | { kind: 'cancel'; reason?: string };

export type RelayItem =
  | { seq: number; kind: 'chunk'; data: string }
  | { seq: number; kind: 'event'; event: RelayEvent };

export type RelayStatus = 'offered' | 'accepted' | 'complete' | 'cancelled';

export type RelayIdentity = {
  deviceId?: string;
  deviceName?: string;
  ecdsaPublicKey?: JsonWebKey;
  signature?: string;
};

export type RelayState = {
  status: RelayStatus;
  senderPublicKey: JsonWebKey;
  receiverPublicKey?: JsonWebKey;
  /** True only when receiver joined via link and holds the session secret. */
  receiverSecretKnown?: boolean;
  senderIdentity?: RelayIdentity;
  receiverIdentity?: RelayIdentity;
  manifest: FileMeta[];
  resumeOffsets: Record<string, number>;
  ackedSeq: number;
  maxSeq: number;
  createdAt: number;
  updatedAt: number;
};

const MAX_FILES = 200;
// Matches the session-create ceiling: 2 GB is the honest supported size.
const MAX_SINGLE_FILE_SIZE = 2 * 1024 * 1024 * 1024;

/**
 * Shared manifest validation used by the receiver (direct + relay) and by
 * the relay endpoint. Zero-byte files are valid.
 */
export function validateFileManifest(files: unknown): FileMeta[] | null {
  if (!Array.isArray(files) || files.length === 0 || files.length > MAX_FILES) return null;
  const seen = new Set<string>();
  const out: FileMeta[] = [];
  let totalSize = 0;
  for (const item of files) {
    const value = item as Partial<FileMeta> | null;
    if (
      !value ||
      typeof value.id !== 'string' ||
      value.id.length === 0 ||
      value.id.length > 80 ||
      seen.has(value.id) ||
      typeof value.name !== 'string' ||
      value.name.length === 0 ||
      value.name.length > 255 ||
      typeof value.size !== 'number' ||
      !Number.isSafeInteger(value.size) ||
      value.size < 0 ||
      value.size > MAX_SINGLE_FILE_SIZE
    ) {
      return null;
    }
    seen.add(value.id);
    totalSize += value.size;
    if (totalSize > MAX_SINGLE_FILE_SIZE) return null; // 2 GB total ceiling
    const rawFileSize =
      typeof value.rawFileSize === 'number' &&
      Number.isSafeInteger(value.rawFileSize) &&
      value.rawFileSize >= 0
        ? value.rawFileSize
        : value.size;
    out.push({
      id: value.id,
      name: value.name,
      size: value.size,
      rawFileSize,
      isCompressed: value.isCompressed === true,
      type: typeof value.type === 'string' ? value.type.slice(0, 120) : 'application/octet-stream',
      extension: typeof value.extension === 'string' ? value.extension.slice(0, 12) : '',
      ...(typeof value.relativePath === 'string'
        ? { relativePath: value.relativePath.slice(0, 512) }
        : {}),
      ...(value.isStreamedZip === true ? { isStreamedZip: true } : {})
    });
  }
  return out;
}

export function isValidEcdhPublicKeyJwk(value: unknown): value is JsonWebKey {
  if (!value || typeof value !== 'object') return false;
  const jwk = value as JsonWebKey;
  return (
    jwk.kty === 'EC' &&
    jwk.crv === 'P-256' &&
    typeof jwk.x === 'string' &&
    jwk.x.length >= 40 &&
    jwk.x.length <= 64 &&
    typeof jwk.y === 'string' &&
    jwk.y.length >= 40 &&
    jwk.y.length <= 64
  );
}

export function sanitizeRelayIdentity(value: unknown): RelayIdentity | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const identity: RelayIdentity = {};
  if (typeof raw.deviceId === 'string') identity.deviceId = raw.deviceId.slice(0, 80);
  if (typeof raw.deviceName === 'string') identity.deviceName = raw.deviceName.slice(0, 80);
  if (typeof raw.signature === 'string' && raw.signature.length <= 512) {
    identity.signature = raw.signature;
  }
  if (raw.ecdsaPublicKey && typeof raw.ecdsaPublicKey === 'object') {
    const jwk = raw.ecdsaPublicKey as JsonWebKey;
    if (
      jwk.kty === 'EC' &&
      jwk.crv === 'P-256' &&
      typeof jwk.x === 'string' &&
      jwk.x.length <= 64 &&
      typeof jwk.y === 'string' &&
      jwk.y.length <= 64
    ) {
      identity.ecdsaPublicKey = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
    }
  }
  return Object.keys(identity).length ? identity : undefined;
}

export function validateRelayEvent(value: unknown, manifest: FileMeta[]): RelayEvent | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;

  if (raw.kind === 'all-complete') return { kind: 'all-complete' };
  if (raw.kind === 'cancel') {
    return {
      kind: 'cancel',
      ...(typeof raw.reason === 'string' ? { reason: raw.reason.slice(0, 200) } : {})
    };
  }

  if (raw.kind === 'file-start') {
    const files = validateFileManifest([raw.file]);
    if (!files) return null;
    const file = files[0];
    if (!manifest.some((item) => item.id === file.id)) return null;
    const rawFileSize =
      typeof raw.rawFileSize === 'number' &&
      Number.isSafeInteger(raw.rawFileSize) &&
      raw.rawFileSize >= 0
        ? raw.rawFileSize
        : file.rawFileSize;
    const startOffset =
      typeof raw.startOffset === 'number' &&
      Number.isSafeInteger(raw.startOffset) &&
      raw.startOffset >= 0
        ? Math.min(raw.startOffset, rawFileSize)
        : 0;
    return {
      kind: 'file-start',
      file,
      rawFileSize,
      isCompressed: raw.isCompressed === true,
      startOffset
    };
  }

  if (raw.kind === 'file-end') {
    if (typeof raw.fileId !== 'string' || !manifest.some((item) => item.id === raw.fileId)) {
      return null;
    }
    if (
      typeof raw.finalBytes !== 'number' ||
      !Number.isSafeInteger(raw.finalBytes) ||
      raw.finalBytes < 0
    ) {
      return null;
    }
    const sha256 =
      typeof raw.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(raw.sha256)
        ? raw.sha256.toLowerCase()
        : undefined;
    return {
      kind: 'file-end',
      fileId: raw.fileId,
      finalBytes: raw.finalBytes,
      ...(sha256 ? { sha256 } : {})
    };
  }

  return null;
}

export function validateResumeOffsets(
  value: unknown,
  manifest: FileMeta[]
): Record<string, number> {
  const offsets: Record<string, number> = {};
  if (!value || typeof value !== 'object') return offsets;
  const raw = value as Record<string, unknown>;
  for (const file of manifest) {
    const offset = raw[file.id];
    if (typeof offset === 'number' && Number.isSafeInteger(offset) && offset > 0) {
      offsets[file.id] = Math.min(offset, file.rawFileSize ?? file.size);
    }
  }
  return offsets;
}

export function isValidRelayChunkData(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= RELAY_MAX_ITEM_BASE64_LENGTH &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(value)
  );
}

/**
 * Adapt relay chunk size to observed upload duration so slow links use small
 * pieces that complete and acknowledge quickly, while fast links grow.
 */
export function adaptRelayChunkSize(currentBytes: number, putDurationMs: number): number {
  const current = Math.max(RELAY_MIN_CHUNK_BYTES, Math.min(RELAY_MAX_CHUNK_BYTES, currentBytes));
  if (!Number.isFinite(putDurationMs) || putDurationMs < 0) return current;
  let next = current;
  if (putDurationMs > 2_500) next = Math.floor(current / 2);
  else if (putDurationMs > 1_200) next = Math.floor(current * 0.75);
  else if (putDurationMs < 250) next = current * 2;
  else if (putDurationMs < 600) next = Math.floor(current * 1.5);
  else if (putDurationMs < 1_000) next = Math.floor(current * 1.25);
  return Math.max(RELAY_MIN_CHUNK_BYTES, Math.min(RELAY_MAX_CHUNK_BYTES, next));
}

/**
 * Size chunks from measured AGGREGATE throughput (all parallel batches
 * together). Measuring one batch in isolation was the old bug: its
 * duration includes the fixed relay round-trip latency plus bandwidth
 * shared with the other in-flight batches, so on a fast link far from the
 * server the estimate stayed low, chunks stayed small, and every batch
 * was again latency-bound — a vicious cycle capping speed far below the
 * link. Aggregate completions over a sliding window measure what the
 * link actually delivered; dividing by the batch concurrency gives the
 * per-batch rate, and chunks are sized so one batch takes ~2s of pure
 * transfer at that rate: on a multi-MB/s link they reach the 512KB cap,
 * on a 50KB/s link they shrink to the floor so pieces still complete,
 * ack and resume quickly. Smoothed against the current size to avoid
 * flapping, with snapping so the bounds are actually reached.
 */
export function adaptRelayChunkForAggregate(
  currentBytes: number,
  aggregateBytesPerSecond: number,
  concurrency: number
): number {
  const current = Math.max(RELAY_MIN_CHUNK_BYTES, Math.min(RELAY_MAX_CHUNK_BYTES, currentBytes));
  if (!Number.isFinite(aggregateBytesPerSecond) || aggregateBytesPerSecond <= 0) return current;
  const parallel = Math.max(1, Math.floor(concurrency) || 1);
  const perBatchBytesPerSecond = aggregateBytesPerSecond / parallel;
  // Very slow links go straight to the floor so pieces ack/resume fast.
  // On any link delivering at least ~512KB/s aggregate, never target
  // below 128KB: small pieces are latency-bound and drag aggregate down
  // further (the vicious cycle measured live).
  const target =
    aggregateBytesPerSecond <= 64 * 1024
      ? RELAY_MIN_CHUNK_BYTES
      : Math.max(
          perBatchBytesPerSecond * 0.5,
          aggregateBytesPerSecond >= 512 * 1024 ? 128 * 1024 : RELAY_MIN_CHUNK_BYTES
        );
  // Grow fast, shrink slow: a transient dip (one slow batch, a GC pause)
  // must not collapse chunk size and re-enter the latency-bound regime.
  const next =
    target >= current
      ? Math.floor(current * 0.35 + target * 0.65)
      : Math.floor(current * 0.7 + target * 0.3);
  if (target <= RELAY_MIN_CHUNK_BYTES && next <= RELAY_MIN_CHUNK_BYTES * 1.25) {
    return RELAY_MIN_CHUNK_BYTES;
  }
  if (target >= RELAY_MAX_CHUNK_BYTES && next >= RELAY_MAX_CHUNK_BYTES * 0.9) {
    return RELAY_MAX_CHUNK_BYTES;
  }
  return Math.max(RELAY_MIN_CHUNK_BYTES, Math.min(RELAY_MAX_CHUNK_BYTES, next));
}

/** A contiguous batch may be put only if its last seq is inside the window. */
export function relayBatchWithinWindow(
  firstSeq: number,
  itemCount: number,
  ackedSeq: number
): boolean {
  return (
    Number.isSafeInteger(firstSeq) &&
    Number.isSafeInteger(itemCount) &&
    itemCount > 0 &&
    itemCount <= RELAY_BATCH_ITEMS &&
    relaySeqWithinWindow(firstSeq, ackedSeq) &&
    firstSeq + itemCount - 1 <= ackedSeq + RELAY_WINDOW
  );
}

/** Sender may put `seq` only while it is inside the unacknowledged window. */
export function relaySeqWithinWindow(seq: number, ackedSeq: number): boolean {
  return Number.isSafeInteger(seq) && seq > ackedSeq && seq <= ackedSeq + RELAY_WINDOW;
}
