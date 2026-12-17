// Live transfer speed / percentage helpers (pure, unit-tested).
//
// Speed is computed from received-byte deltas over a short sliding
// window, NOT total/elapsed-since-start: the old average included
// approval/waiting time, was inflated by resume offsets, and stayed
// frozen at the last value forever when the other device went offline
// (it only updated when a chunk arrived). Here `current(now)` decays
// to 0 while waiting/offline, and sampling starts from the resume
// offset so already-received bytes never count as instant speed.

export const SPEED_WINDOW_MS = 3_000;
/** Grace before decay starts, so normal chunk gaps don't flicker to 0. */
export const SPEED_DECAY_AFTER_MS = 1_000;
/** Time from last byte until displayed speed reaches exactly 0. */
export const SPEED_DECAY_TO_ZERO_MS = 3_000;

type Sample = { at: number; bytes: number };

export class TransferSpeedTracker {
  private samples: Sample[] = [];
  private smoothed = 0;
  private readonly windowMs: number;

  constructor(windowMs: number = SPEED_WINDOW_MS) {
    this.windowMs = windowMs;
  }

  /** Start (or restart) measuring from `bytes` already transferred. */
  reset(bytes: number, now: number): void {
    this.samples = [{ at: now, bytes: Math.max(0, bytes) }];
    this.smoothed = 0;
  }

  /** Record cumulative transferred bytes; returns current speed B/s. */
  sample(bytes: number, now: number): number {
    const total = Math.max(0, bytes);
    const last = this.samples[this.samples.length - 1];
    if (!last || total < last.bytes) {
      // New transfer / counter went backwards: re-baseline, no fake speed.
      this.reset(total, now);
      return 0;
    }
    if (now > last.at) this.samples.push({ at: now, bytes: total });
    else last.bytes = total;
    this.prune(now);

    const first = this.samples[0];
    const spanSeconds = (now - first.at) / 1000;
    if (spanSeconds >= 0.2 && total > first.bytes) {
      const windowRate = (total - first.bytes) / spanSeconds;
      // Smooth so per-chunk bursts don't make the number jump around.
      this.smoothed = this.smoothed > 0 ? this.smoothed * 0.5 + windowRate * 0.5 : windowRate;
    }
    return this.current(now);
  }

  /** Speed right now; decays to 0 when no bytes are arriving. */
  current(now: number): number {
    const last = this.samples[this.samples.length - 1];
    if (!last || this.smoothed <= 0) return 0;
    const idleMs = now - last.at;
    if (idleMs <= SPEED_DECAY_AFTER_MS) return this.smoothed;
    if (idleMs >= SPEED_DECAY_TO_ZERO_MS) return 0;
    const fraction =
      1 - (idleMs - SPEED_DECAY_AFTER_MS) / (SPEED_DECAY_TO_ZERO_MS - SPEED_DECAY_AFTER_MS);
    return this.smoothed * Math.max(0, fraction);
  }

  private prune(now: number): void {
    const cutoff = now - this.windowMs;
    // Keep the newest sample at/before the cutoff as the window baseline.
    let drop = 0;
    while (drop < this.samples.length - 1 && this.samples[drop + 1].at <= cutoff) drop += 1;
    if (drop > 0) this.samples.splice(0, drop);
  }
}

/** Overall percentage 0–100 across all files; 0 when total unknown. */
export function progressPercent(receivedBytes: number, totalBytes: number): number {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return 0;
  const pct = (Math.max(0, receivedBytes) / totalBytes) * 100;
  return Math.min(100, Math.max(0, pct));
}

/** Seconds remaining at current speed; 0 when not calculable/done. */
export function etaSeconds(remainingBytes: number, speedBytesPerSecond: number): number {
  if (remainingBytes <= 0 || !Number.isFinite(speedBytesPerSecond) || speedBytesPerSecond <= 0) {
    return 0;
  }
  return remainingBytes / speedBytesPerSecond;
}

/** e.g. 0 B, 512 KB, 4.2 MB, 10 MB */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** index;
  return `${value >= 100 || index === 0 ? value.toFixed(0) : value.toFixed(value >= 10 ? 1 : 2)} ${units[index]}`;
}

/** e.g. 0 B/s, 1.2 MB/s */
export function formatSpeed(bytesPerSecond: number): string {
  return `${formatBytes(Math.max(0, bytesPerSecond))}/s`;
}

/** e.g. 0s, 45s, 2m 5s */
export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  // Round the total first: ceil on the remainder alone produced "3m 60s".
  const total = Math.ceil(seconds);
  if (total < 60) return `${total}s`;
  if (total < 3600) return `${Math.floor(total / 60)}m ${total % 60}s`;
  return `${Math.floor(total / 3600)}h ${Math.floor((total % 3600) / 60)}m`;
}
