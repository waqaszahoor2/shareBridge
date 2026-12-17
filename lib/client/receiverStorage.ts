'use client';

/**
 * Receiver storage decisions, extracted from ReceiveFlow so they can be
 * unit-tested and shared. Covers the iOS/Safari reality: OPFS may exist
 * without createWritable (Safari exposes sync access handles in workers
 * only), there is no save-folder picker, and blob downloads of very
 * large files can exhaust memory — so capability is probed, never
 * assumed from the presence of getDirectory alone.
 */
export const MAX_IN_MEMORY_FILE_SIZE = 128 * 1024 * 1024;

export type StorageMode = 'folder' | 'opfs' | 'memory' | 'unsupported';

export interface StorageDecisionInput {
  hasDirectory: boolean;
  hasOpfsDirectory: boolean;
  /** createWritable actually present on a probed file handle. */
  opfsWritable: boolean;
  fileSize: number;
  /** navigator.storage.estimate() quota - usage, when known. */
  availableBytes?: number | null;
}

export function decideStorageMode(input: StorageDecisionInput): StorageMode {
  if (input.hasDirectory) return 'folder';
  if (input.hasOpfsDirectory && input.opfsWritable) {
    // Known quota too small for the file: fail honestly up front instead
    // of dying mid-transfer when the write hits the quota.
    if (
      typeof input.availableBytes === 'number' &&
      input.availableBytes > 0 &&
      input.fileSize > input.availableBytes &&
      input.fileSize > MAX_IN_MEMORY_FILE_SIZE
    ) {
      return 'unsupported';
    }
    return 'opfs';
  }
  if (input.fileSize <= MAX_IN_MEMORY_FILE_SIZE) return 'memory';
  return 'unsupported';
}

export function supportsOpfsDirectory(): boolean {
  if (typeof navigator === 'undefined') return false;
  const storage = navigator.storage as (StorageManager & { getDirectory?: unknown }) | undefined;
  return typeof storage?.getDirectory === 'function';
}

/** Remaining origin quota in bytes, or null when the browser won't say. */
export async function estimateAvailableBytes(): Promise<number | null> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return null;
    const { quota, usage } = await navigator.storage.estimate();
    if (typeof quota !== 'number') return null;
    return Math.max(0, quota - (usage || 0));
  } catch {
    return null;
  }
}

/** Ask the browser not to evict received-file storage under pressure. */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist) return false;
    if (await navigator.storage.persisted?.()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}
