'use client';

import {
  generateEcdhKeyPair,
  generatePersistableEcdhKeyPair
} from '@/lib/crypto/sessionCrypto';

/**
 * Backup-path ECDH key storage.
 *
 * Preferred: a NON-extractable private key held as a CryptoKey object in
 * IndexedDB. Structured clone stores the key handle, not key bytes, so
 * script (or an XSS payload / extension reading storage) cannot export
 * the private key material — exportKey('jwk', privateKey) rejects. The
 * public key stays exportable for the offer/accept handshake, and the
 * same pair survives a tab reload so resume keeps working (the server
 * rejects a different key once the backup is offered/accepted).
 *
 * Fallback: browsers without usable IndexedDB (private mode quirks,
 * blocked storage) get the previous extractable pair, which callers
 * persist as JWK in sessionStorage. That path is only taken when the
 * IndexedDB write actually fails, never by default.
 */
export type RelayKeyRole = 'sender' | 'receiver';

const DB_NAME = 'sharebridge-relay-keys';
const STORE_NAME = 'keypairs';
const DB_VERSION = 1;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB open failed'));
    request.onblocked = () => reject(new Error('IndexedDB blocked'));
  });
}

function idbRequest<T>(run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  // IndexedDB can hang forever (blocked upgrade, storage pressure);
  // a hung key restore froze transfers on Connecting. Time out and
  // let callers fall back to a fresh pair.
  const timeout = new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error('IndexedDB timed out')), 3_000)
  );
  return Promise.race([timeout, openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const request = run(tx.objectStore(STORE_NAME));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error('IndexedDB request failed'));
        tx.oncomplete = () => db.close();
        tx.onerror = () => {
          db.close();
          reject(tx.error || new Error('IndexedDB transaction failed'));
        };
      })
  )]);
}

function isKeyPair(value: unknown): value is CryptoKeyPair {
  if (!value || typeof value !== 'object') return false;
  const pair = value as CryptoKeyPair;
  return Boolean(
    pair.privateKey &&
      pair.publicKey &&
      typeof pair.privateKey === 'object' &&
      typeof pair.publicKey === 'object' &&
      (pair.privateKey as CryptoKey).type === 'private'
  );
}

export async function saveRelayKeyPair(role: RelayKeyRole, pair: CryptoKeyPair): Promise<boolean> {
  try {
    await idbRequest((store) => store.put(pair, role));
    return true;
  } catch {
    return false;
  }
}

export async function loadRelayKeyPair(role: RelayKeyRole): Promise<CryptoKeyPair | null> {
  try {
    const value = await idbRequest((store) => store.get(role));
    return isKeyPair(value) ? value : null;
  } catch {
    return null;
  }
}

export async function deleteRelayKeyPair(role: RelayKeyRole): Promise<void> {
  try {
    await idbRequest((store) => store.delete(role));
  } catch {
    // Cleanup is best-effort; the pair is useless once the session ends.
  }
}

/**
 * Create a fresh backup pair: non-extractable + IndexedDB when possible,
 * extractable (sessionStorage JWK) only when IndexedDB storage fails.
 * Callers check `pair.privateKey.extractable` to decide whether a JWK
 * snapshot is needed at all.
 */
export async function createRelayKeyPair(role: RelayKeyRole): Promise<CryptoKeyPair> {
  const pair = await generateEcdhKeyPair(); // extractable: false
  if (await saveRelayKeyPair(role, pair)) return pair;
  return generatePersistableEcdhKeyPair();
}

/**
 * Restore order: IndexedDB pair first, then a legacy sessionStorage JWK
 * pair (migrated into IndexedDB by the caller), else null.
 */
export async function restoreRelayKeyPair(
  role: RelayKeyRole,
  legacyPair: CryptoKeyPair | null
): Promise<CryptoKeyPair | null> {
  const stored = await loadRelayKeyPair(role);
  if (stored) return stored;
  if (legacyPair) {
    // Migrate: re-imported legacy keys are non-extractable, so from now
    // on the private key bytes live nowhere readable.
    await saveRelayKeyPair(role, legacyPair);
    return legacyPair;
  }
  return null;
}
