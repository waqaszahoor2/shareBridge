/**
 * Pure decision helpers for switching a stalled direct transfer to the
 * backup connection. Kept side-effect free so the trigger rules are
 * unit-testable without a browser.
 *
 * Key rule learned from a live failure: channels opening is NOT progress.
 * The direct path is only healthy while handshake messages, bytes, or
 * acknowledgements keep arriving. Any long silence while connecting or
 * transferring must trigger the backup path, even if the channels opened
 * and the UI already showed "Transferring".
 */

/** Silence (no handshake/bytes/acks) after which direct is declared stalled. */
export const PROGRESS_STALL_MS = 20_000;

/** Grace period after a disconnect before switching to the backup path. */
export const DISCONNECT_GRACE_MS = 8_000;

/**
 * Offline-wait cap: if one device goes offline, the other waits and
 * auto-resumes from the last acknowledged offset when it returns. Only
 * after this generous cap (or explicit user cancel) may a terminal
 * error show. Server TTLs are heartbeat-extended to match (6 hours).
 */
export const OFFLINE_WAIT_CAP_MS = 6 * 60 * 60_000;

/** How long the receiver waits for a backup offer before giving up. */
export const BACKUP_OFFER_WAIT_MS = OFFLINE_WAIT_CAP_MS;

/** Session heartbeat cadence while waiting/transferring. */
export const HEARTBEAT_MS = 30_000;

/** How often the receiver re-asks the sender for the backup path. */
export const BACKUP_REQUEST_REPEAT_MS = 10_000;

export type FallbackState =
  | 'connecting'
  | 'joining'
  | 'waiting-for-sender-approval'
  | 'preparing-storage'
  | 'transferring'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'declined'
  | 'expired'
  | 'idle'
  | 'selecting'
  | 'creating-session'
  | 'waiting-for-receiver';

const ACTIVE_STATES: ReadonlySet<string> = new Set([
  'connecting',
  'joining',
  'waiting-for-sender-approval',
  'preparing-storage',
  'transferring'
]);

export function isActiveTransferState(state: string): boolean {
  return ACTIVE_STATES.has(state);
}

export function isProgressStalled(
  lastProgressAt: number,
  now: number,
  thresholdMs: number = PROGRESS_STALL_MS
): boolean {
  if (!lastProgressAt) return false;
  return now - lastProgressAt >= thresholdMs;
}

export type BackupDecisionInput = {
  state: string;
  backupAllowed: boolean;
  backupStarted: boolean;
  userCancelled: boolean;
  lastProgressAt: number;
  now: number;
  stallMs?: number;
};

/**
 * True when the direct path should be abandoned for the backup path due to
 * a progress stall. Deliberately ignores "channels open / connected" flags:
 * an open-but-silent channel is exactly the failure this guards against.
 */
export function shouldSwitchToBackup(input: BackupDecisionInput): boolean {
  if (!input.backupAllowed || input.backupStarted || input.userCancelled) return false;
  if (!isActiveTransferState(input.state)) return false;
  return isProgressStalled(input.lastProgressAt, input.now, input.stallMs);
}

/**
 * True when waiting for a backup offer has exceeded its deadline AND no
 * progress has been made recently. A previously-open direct channel must
 * not exempt the wait from expiring (that left receivers stuck forever).
 */
export function backupWaitExpired(
  deadlineAt: number,
  lastProgressAt: number,
  now: number,
  stallMs: number = PROGRESS_STALL_MS
): boolean {
  if (!deadlineAt || now <= deadlineAt) return false;
  return isProgressStalled(lastProgressAt, now, stallMs);
}

/** Next sequence a resumed backup receiver should ask for. */
export function resumeNextSeq(ackedSeq: number | null | undefined): number {
  return (typeof ackedSeq === 'number' && Number.isSafeInteger(ackedSeq) ? ackedSeq : -1) + 1;
}

/** Minimum time retries must run before any terminal error shows. */
export const TERMINAL_ERROR_MIN_MS = OFFLINE_WAIT_CAP_MS;

/** True once the offline-wait cap has fully elapsed. */
export function offlineWaitExpired(startedAt: number, now: number): boolean {
  return Boolean(startedAt) && now - startedAt >= OFFLINE_WAIT_CAP_MS;
}

/** Backoff for reconnect loops while the other device is offline. */
export function nextReconnectDelayMs(attempt: number): number {
  return Math.min(30_000, 1_000 * 2 ** Math.min(Math.max(attempt, 0), 5));
}

/** Heartbeat is due when the last successful one is older than HEARTBEAT_MS. */
export function heartbeatDue(lastHeartbeatAt: number, now: number): boolean {
  return !lastHeartbeatAt || now - lastHeartbeatAt >= HEARTBEAT_MS;
}

/**
 * Sender completion is confirmed when the receiver acked the final piece,
 * marked the relay complete, or purged the session after acknowledging
 * (session-gone after all pieces were put can only mean it finished).
 */
export function completionConfirmed(input: {
  ackedSeq: number;
  finalSeq: number;
  relayStatus?: string | null;
  sessionGone?: boolean;
}): boolean {
  if (input.relayStatus === 'complete') return true;
  if (input.finalSeq >= 0 && input.ackedSeq >= input.finalSeq) return true;
  return Boolean(input.sessionGone && input.finalSeq >= 0);
}

/**
 * Backup-first: once approved, the encrypted backup starts immediately in
 * parallel with the direct attempt. Direct is an optimisation, never a
 * gate: a stalled/blocked direct path must not delay or kill completion.
 */
export function shouldStartBackupImmediately(input: {
  backupAllowed: boolean;
  approved: boolean;
  backupStarted: boolean;
  userCancelled: boolean;
  completed: boolean;
}): boolean {
  return input.backupAllowed && input.approved && !input.backupStarted &&
    !input.userCancelled && !input.completed;
}

/**
 * Terminal "Interrupted" may only show after the offline-wait cap: if one
 * device is offline the other waits and resumes where it stopped. A
 * disconnect/stall at any earlier point is never terminal, whether or
 * not the backup setting is on. Explicit user cancel is handled by the
 * callers, not here.
 */
export function canShowTerminalError(input: {
  backupAllowed: boolean;
  backupStartedAt: number;
  now: number;
  backupExhausted?: boolean;
}): boolean {
  void input.backupAllowed;
  void input.backupExhausted;
  return offlineWaitExpired(input.backupStartedAt, input.now);
}
