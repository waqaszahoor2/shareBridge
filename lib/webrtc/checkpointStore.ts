'use client';

const DB_NAME = 'sharebridge_checkpoints_v1';
const DB_VERSION = 1;
const STORE_NAME = 'checkpoints';
const CHECKPOINT_TTL_MS = 24 * 60 * 60 * 1000;

export type TransferCheckpoint = {
  key: string;
  fileId: string;
  fileName: string;
  rawFileSize: number;
  totalBytes: number;
  flushedByteOffset: number;
  opfsTempName: string;
  sha256?: string;
  hash?: string;
  updatedAt: number;
};

function openCheckpointDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open checkpoint DB'));
  });
}

export function buildCheckpointKey(fileName: string, totalBytes: number): string {
  return `${fileName}:${totalBytes}`;
}

export async function getTransferCheckpoint(fileName: string, totalBytes: number): Promise<TransferCheckpoint | null> {
  try {
    const db = await openCheckpointDb();
    const key = buildCheckpointKey(fileName, totalBytes);
    const record = await new Promise<TransferCheckpoint | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve(req.result as TransferCheckpoint | undefined);
      req.onerror = () => reject(req.error);
    });
    if (!record) return null;
    if (Date.now() - record.updatedAt > CHECKPOINT_TTL_MS) {
      await deleteTransferCheckpoint(key);
      return null;
    }
    return record;
  } catch {
    return null;
  }
}

export async function saveTransferCheckpoint(checkpoint: TransferCheckpoint): Promise<void> {
  try {
    const db = await openCheckpointDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(checkpoint);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Non-fatal if IndexedDB is restricted
  }
}

export async function deleteTransferCheckpoint(key: string): Promise<void> {
  try {
    const db = await openCheckpointDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore
  }
}
