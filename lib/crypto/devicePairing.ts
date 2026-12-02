'use client';

import { sha256Hex, toBase64Url, fromBase64Url } from './sessionCrypto';

const DB_NAME = 'sharebridge_devices_v1';
const DB_VERSION = 1;
const IDENTITY_STORE = 'identity';
const PAIRED_STORE = 'paired_devices';

export type LocalDeviceIdentity = {
  id: 'self';
  deviceId: string;
  deviceName: string;
  fingerprint: string;
  ecdhPublicKeyJwk: JsonWebKey;
  ecdhPrivateKey: CryptoKey;
  ecdsaPublicKeyJwk: JsonWebKey;
  ecdsaPrivateKey: CryptoKey;
  createdAt: number;
};

export type PairedDevice = {
  deviceId: string;
  deviceName: string;
  fingerprint: string;
  ecdhPublicKeyJwk: JsonWebKey;
  ecdsaPublicKeyJwk: JsonWebKey;
  pairedAt: number;
  lastSeenAt: number;
};

function openDeviceDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this browser.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDENTITY_STORE)) {
        db.createObjectStore(IDENTITY_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(PAIRED_STORE)) {
        db.createObjectStore(PAIRED_STORE, { keyPath: 'deviceId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open device store.'));
  });
}

function defaultDeviceName(): string {
  if (typeof navigator === 'undefined') return 'Browser Device';
  const ua = navigator.userAgent;
  const os = /Windows/i.test(ua)
    ? 'Windows'
    : /Mac OS X|Macintosh/i.test(ua)
      ? 'macOS'
      : /Android/i.test(ua)
        ? 'Android'
        : /iPhone|iPad/i.test(ua)
          ? 'iOS'
          : /Linux/i.test(ua)
            ? 'Linux'
            : 'Device';
  const browser = /Edg/i.test(ua)
    ? 'Edge'
    : /Chrome/i.test(ua)
      ? 'Chrome'
      : /Firefox/i.test(ua)
        ? 'Firefox'
        : /Safari/i.test(ua)
          ? 'Safari'
          : 'Browser';
  return `${os} · ${browser}`;
}

export async function getOrCreateDeviceIdentity(customName?: string): Promise<LocalDeviceIdentity> {
  const db = await openDeviceDb();
  const existing = await new Promise<LocalDeviceIdentity | undefined>((resolve, reject) => {
    const tx = db.transaction(IDENTITY_STORE, 'readonly');
    const req = tx.objectStore(IDENTITY_STORE).get('self');
    req.onsuccess = () => resolve(req.result as LocalDeviceIdentity | undefined);
    req.onerror = () => reject(req.error);
  });

  if (existing && existing.ecdhPrivateKey && existing.ecdsaPrivateKey) {
    if (customName && customName.trim() && customName.trim() !== existing.deviceName) {
      const updated = { ...existing, deviceName: customName.trim().slice(0, 48) };
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(IDENTITY_STORE, 'readwrite');
        tx.objectStore(IDENTITY_STORE).put(updated);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      return updated;
    }
    return existing;
  }

  // Non-extractable P-256 keys stored safely in IndexedDB
  const ecdhPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits']
  );
  const ecdsaPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify']
  );

  const ecdhPublicKeyJwk = await crypto.subtle.exportKey('jwk', ecdhPair.publicKey);
  const ecdsaPublicKeyJwk = await crypto.subtle.exportKey('jwk', ecdsaPair.publicKey);
  const fingerprint = (await sha256Hex(JSON.stringify(ecdhPublicKeyJwk))).slice(0, 16).toUpperCase();

  const identity: LocalDeviceIdentity = {
    id: 'self',
    deviceId: crypto.randomUUID(),
    deviceName: (customName?.trim() || defaultDeviceName()).slice(0, 48),
    fingerprint,
    ecdhPublicKeyJwk,
    ecdhPrivateKey: ecdhPair.privateKey,
    ecdsaPublicKeyJwk,
    ecdsaPrivateKey: ecdsaPair.privateKey,
    createdAt: Date.now()
  };

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(IDENTITY_STORE, 'readwrite');
    tx.objectStore(IDENTITY_STORE).put(identity);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  return identity;
}

export async function listPairedDevices(): Promise<PairedDevice[]> {
  try {
    const db = await openDeviceDb();
    return await new Promise<PairedDevice[]>((resolve, reject) => {
      const tx = db.transaction(PAIRED_STORE, 'readonly');
      const req = tx.objectStore(PAIRED_STORE).getAll();
      req.onsuccess = () => {
        const items = (req.result as PairedDevice[]) || [];
        items.sort((a, b) => b.lastSeenAt - a.lastSeenAt);
        resolve(items);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function savePairedDevice(device: PairedDevice): Promise<void> {
  const db = await openDeviceDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(PAIRED_STORE, 'readwrite');
    tx.objectStore(PAIRED_STORE).put(device);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function removePairedDevice(deviceId: string): Promise<void> {
  const db = await openDeviceDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(PAIRED_STORE, 'readwrite');
    tx.objectStore(PAIRED_STORE).delete(deviceId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function computePairDiscoveryHash(fpA: string, fpB: string): Promise<string> {
  const sorted = [fpA.trim().toUpperCase(), fpB.trim().toUpperCase()].sort();
  return sha256Hex(`sharebridge:pair:v1:${sorted[0]}:${sorted[1]}`);
}

export async function signDeviceChallenge(privateKey: CryptoKey, challenge: string): Promise<string> {
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    new TextEncoder().encode(challenge)
  );
  return toBase64Url(new Uint8Array(sig));
}

export async function verifyDeviceChallenge(
  publicKeyJwk: JsonWebKey,
  signatureB64: string,
  challenge: string
): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey(
      'jwk',
      publicKeyJwk,
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['verify']
    );
    const sig = fromBase64Url(signatureB64);
    const buf = new ArrayBuffer(sig.byteLength);
    new Uint8Array(buf).set(sig);
    return crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      buf,
      new TextEncoder().encode(challenge)
    );
  } catch {
    return false;
  }
}

async function derivePairAesKey(selfPrivateKey: CryptoKey, peerPublicKeyJwk: JsonWebKey): Promise<CryptoKey> {
  const peerKey = await crypto.subtle.importKey(
    'jwk',
    peerPublicKeyJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    []
  );
  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: peerKey }, selfPrivateKey, 256);
  const hkdf = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  const salt = new TextEncoder().encode('sharebridge:pair-invite:v1');
  const info = new TextEncoder().encode('aes-gcm-256');
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info },
    hkdf,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptPairInvite(
  selfIdentity: LocalDeviceIdentity,
  peerDevice: PairedDevice,
  payload: { sessionSecret: string; files: { name: string; size: number }[] }
): Promise<string> {
  const aesKey = await derivePairAesKey(selfIdentity.ecdhPrivateKey, peerDevice.ecdhPublicKeyJwk);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(
    JSON.stringify({
      fromDeviceId: selfIdentity.deviceId,
      fromDeviceName: selfIdentity.deviceName,
      sentAt: Date.now(),
      ...payload
    })
  );
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, plaintext)
  );
  const combined = new Uint8Array(12 + ciphertext.byteLength);
  combined.set(iv, 0);
  combined.set(ciphertext, 12);
  return toBase64Url(combined);
}

export async function decryptPairInvite(
  selfIdentity: LocalDeviceIdentity,
  peerDevice: PairedDevice,
  encoded: string
): Promise<{ fromDeviceId: string; fromDeviceName: string; sentAt: number; sessionSecret: string; files: { name: string; size: number }[] }> {
  const bytes = fromBase64Url(encoded);
  if (bytes.byteLength < 28) throw new Error('Invalid paired invite payload.');
  const iv = bytes.subarray(0, 12);
  const ciphertext = bytes.subarray(12);
  const aesKey = await derivePairAesKey(selfIdentity.ecdhPrivateKey, peerDevice.ecdhPublicKeyJwk);
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: new Uint8Array(iv) },
    aesKey,
    new Uint8Array(ciphertext)
  );
  return JSON.parse(new TextDecoder().decode(plaintext));
}
