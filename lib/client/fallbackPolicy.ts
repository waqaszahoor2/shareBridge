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

/** How long the receiver waits for a backup offer before giving up. */
export const BACKUP_OFFER_WAIT_MS = 90_000;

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

/** Minimum time backup retries must run before any terminal error shows. */
export const TERMINAL_ERROR_MIN_MS = 90_000;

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
 * Terminal "Interrupted" may only show after backup retries are exhausted
 * (>= TERMINAL_ERROR_MIN_MS of trying). A direct-path failure at ~15s,
 * while the backup is untried or still running, is never terminal.
 */
export function canShowTerminalError(input: {
  backupAllowed: boolean;
  backupStartedAt: number;
  now: number;
  backupExhausted?: boolean;
}): boolean {
  if (!input.backupAllowed) return true;
  if (input.backupExhausted) return true;
  if (!input.backupStartedAt) return false;
  return input.now - input.backupStartedAt >= TERMINAL_ERROR_MIN_MS;
}
