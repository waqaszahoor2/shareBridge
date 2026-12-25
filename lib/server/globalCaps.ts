import 'server-only';
import { incrementByWithTtl } from './store';

/**
 * Global daily abuse/cost caps.
 *
 * Per-IP rate limits do not stop a distributed sender from burning the
 * whole relay/storage quota for everyone. These counters are global
 * (all IPs together), keyed by UTC day, and configurable by env so the
 * owner can raise/lower them without a code change. A cap of 0 means
 * "no cap" for that counter. Counters only ever hold a day + a number:
 * no IPs, codes, file names, or content.
 */
export const DEFAULT_DAILY_SESSION_CAP = 2_000;
export const DEFAULT_DAILY_RELAY_BYTE_CAP = 20 * 1024 * 1024 * 1024; // 20 GiB/day

function parseCap(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) return fallback;
  return value;
}

export function dailySessionCap(env: NodeJS.ProcessEnv = process.env): number {
  return parseCap(env.SHAREBRIDGE_DAILY_SESSION_CAP, DEFAULT_DAILY_SESSION_CAP);
}

export function dailyRelayByteCap(env: NodeJS.ProcessEnv = process.env): number {
  return parseCap(env.SHAREBRIDGE_DAILY_RELAY_BYTE_CAP, DEFAULT_DAILY_RELAY_BYTE_CAP);
}

export function globalCapDay(nowMs: number = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10); // UTC YYYY-MM-DD
}

/** Pure decision helper (unit-tested): is this total within the cap? */
export function withinGlobalCap(totalAfterIncrement: number, cap: number): boolean {
  if (cap === 0) return true; // 0 = unlimited, owner opt-out
  return totalAfterIncrement <= cap;
}

const CAP_TTL_SECONDS = 48 * 60 * 60;

/**
 * Reserve `amount` against today's global counter. Returns false when the
 * cap would be exceeded; the reservation is rolled back in that case so
 * rejected requests do not consume quota. Increment-first (then compare)
 * keeps concurrent requests from all passing a check-then-increment race.
 */
async function reserveGlobal(
  kind: 'sessions' | 'relay-bytes',
  amount: number,
  cap: number
): Promise<boolean> {
  if (cap === 0 || amount <= 0) return true;
  const key = `pb:global:${kind}:${globalCapDay()}`;
  const total = await incrementByWithTtl(key, amount, CAP_TTL_SECONDS);
  if (withinGlobalCap(total, cap)) return true;
  await incrementByWithTtl(key, -amount, CAP_TTL_SECONDS).catch(() => undefined);
  return false;
}

export function reserveDailySession(): Promise<boolean> {
  return reserveGlobal('sessions', 1, dailySessionCap());
}

export function reserveDailyRelayBytes(bytes: number): Promise<boolean> {
  return reserveGlobal('relay-bytes', Math.max(0, Math.floor(bytes)), dailyRelayByteCap());
}

/**
 * Reservation coordinates for callers that fold the counter increment into
 * their own Redis pipeline (the relay put hot path: a separate reservation
 * round trip per batch added a full server-to-store latency to every
 * upload). The caller pipelines INCRBY key amount + EXPIRE key ttlSeconds
 * with its writes, checks withinGlobalCap(total, cap), and on rejection
 * deletes its writes and increments by -amount to roll back. Null when no
 * reservation is needed (cap disabled or nothing to count).
 */
export function dailyRelayBytesReservation(
  bytes: number
): { key: string; amount: number; cap: number; ttlSeconds: number } | null {
  const amount = Math.max(0, Math.floor(bytes));
  const cap = dailyRelayByteCap();
  if (cap === 0 || amount <= 0) return null;
  return {
    key: `pb:global:relay-bytes:${globalCapDay()}`,
    amount,
    cap,
    ttlSeconds: CAP_TTL_SECONDS
  };
}

/** Generic body for cap rejections: no quota numbers or internals leak. */
export const GLOBAL_CAP_ERROR = {
  success: false,
  error: 'Service is busy right now. Please try again later.',
  code: 'SERVICE_BUSY',
  reasons: ['Please try again in a few minutes.']
} as const;
