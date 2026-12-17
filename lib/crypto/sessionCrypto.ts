const textEncoder = new TextEncoder();

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  const mod = padded.length % 4;
  const base64 = mod === 0 ? padded : padded + '='.repeat(4 - mod);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buf = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buf).set(bytes);
  return buf;
}

export function generateSessionSecret(): string {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

export async function sha256Bytes(input: string | Uint8Array): Promise<Uint8Array> {
  const bytes = typeof input === 'string' ? textEncoder.encode(input) : input;
  const digest = await globalThis.crypto.subtle.digest('SHA-256', toArrayBuffer(bytes));
  return new Uint8Array(digest);
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const bytes = await sha256Bytes(input);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Client-side zero-knowledge discovery hash.
 * Upstash Redis only ever sees this SHA-256 lookup key, never the raw 32-byte secret.
 */
export async function deriveDiscoveryHash(secret: string): Promise<string> {
  return sha256Hex(`sharebridge:discovery:v1:${secret.trim()}`);
}

export function isDiscoveryHash(value: string): boolean {
  return /^[a-f0-9]{64}$/i.test(value.trim());
}

export function isZeroKnowledgeSecret(value: string): boolean {
  const trimmed = value.trim();
  return /^[A-Za-z0-9_-]{40,64}$/.test(trimmed) && !/^\d{6}$/.test(trimmed);
}

export type ParsedJoinInput =
  | { kind: 'secret'; secret: string }
  | { kind: 'short-code'; shortCode: string }
  | { kind: 'invalid' };

export function parseJoinInput(rawInput: string): ParsedJoinInput {
  const trimmed = rawInput.trim();
  if (!trimmed) return { kind: 'invalid' };

  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    try {
      const url = new URL(trimmed);
      const queryCode = url.searchParams.get('code')?.trim() || '';
      const hashSecret = new URLSearchParams(url.hash.replace(/^#/, '')).get('secret')?.trim() || '';
      const candidate = hashSecret || queryCode;
      if (isZeroKnowledgeSecret(candidate)) {
        return { kind: 'secret', secret: candidate };
      }
      const digits = candidate.replace(/\D/g, '');
      if (/^\d{6}$/.test(digits)) {
        return { kind: 'short-code', shortCode: digits };
      }
    } catch {
      return { kind: 'invalid' };
    }
  }

  if (isZeroKnowledgeSecret(trimmed)) {
    return { kind: 'secret', secret: trimmed };
  }

  const digits = trimmed.replace(/\D/g, '');
  if (/^\d{6}$/.test(digits)) {
    return { kind: 'short-code', shortCode: digits };
  }

  return { kind: 'invalid' };
}

export function buildReceiverDeepLink(origin: string, joinSecret: string): string {
  const cleanOrigin = (origin || 'https://sharebridge.my.id').replace(/\/+$/, '');
  // Secret in the fragment, not the query string: fragments are not sent to
  // the server, so the join secret stays out of server/proxy logs.
  return `${cleanOrigin}/receive#secret=${encodeURIComponent(joinSecret)}`;
}

export async function generateEcdhKeyPair(): Promise<CryptoKeyPair> {
  return globalThis.crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits']
  );
}

/**
 * Extractable pair ONLY as fallback when IndexedDB key storage fails
 * (see lib/client/relayKeyStore.ts): the preferred backup pair is
 * non-extractable in IndexedDB. The server rejects a different key
 * once the backup is offered/accepted, so the pair must survive reload
 * one way or the other.
 */
export async function generatePersistableEcdhKeyPair(): Promise<CryptoKeyPair> {
  return globalThis.crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
}

export async function exportPrivateKeyJwk(privateKey: CryptoKey): Promise<JsonWebKey> {
  return globalThis.crypto.subtle.exportKey('jwk', privateKey);
}

export async function importEcdhKeyPair(
  publicJwk: JsonWebKey,
  privateJwk: JsonWebKey
): Promise<CryptoKeyPair> {
  const [publicKey, privateKey] = await Promise.all([
    importEcdhPublicKey(publicJwk),
    globalThis.crypto.subtle.importKey(
      'jwk',
      privateJwk,
      { name: 'ECDH', namedCurve: 'P-256' },
      // Non-extractable: a legacy JWK pair migrated into IndexedDB can
      // never be exported again.
      false,
      ['deriveBits']
    )
  ]);
  return { publicKey, privateKey };
}

export async function exportPublicKeyJwk(publicKey: CryptoKey): Promise<JsonWebKey> {
  return globalThis.crypto.subtle.exportKey('jwk', publicKey);
}

export async function importEcdhPublicKey(jwk: JsonWebKey): Promise<CryptoKey> {
  return globalThis.crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    []
  );
}

/**
 * The link secret is mixed into key derivation only when BOTH sides hold
 * it. The sender always generates it, but a receiver who joins by typing
 * the 6-digit code never sees it: deriving with the secret on the sender
 * and without it on the receiver produces different AES keys, so every
 * chunk fails GCM decryption (live codes 796-737/526-969: sender 100%,
 * receiver 0 bytes, silent retry loop). The receiver therefore reports
 * `secretKnown` on accept/handshake and the sender agrees to derive
 * without the secret when the receiver does not hold it. Link joins keep
 * the secret binding; code joins rely on ECDH + sender approval.
 */
export function agreedSessionSecret(
  sessionSecret: string | undefined,
  receiverSecretKnown: boolean | undefined
): string | undefined {
  return receiverSecretKnown === true && sessionSecret ? sessionSecret : undefined;
}

export async function deriveSessionAesKey(
  localPrivateKey: CryptoKey,
  remotePublicKey: CryptoKey,
  sessionSecret?: string
): Promise<CryptoKey> {
  const sharedBits = await globalThis.crypto.subtle.deriveBits(
    { name: 'ECDH', public: remotePublicKey },
    localPrivateKey,
    256
  );

  const hkdfBase = await globalThis.crypto.subtle.importKey(
    'raw',
    sharedBits,
    'HKDF',
    false,
    ['deriveKey']
  );

  const salt = await sha256Bytes('sharebridge:ecdh-salt:v1');
  const info = await sha256Bytes(sessionSecret ? `sharebridge:aes-gcm:${sessionSecret}` : 'sharebridge:aes-gcm:ephemeral');

  return globalThis.crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toArrayBuffer(salt),
      info: toArrayBuffer(info)
    },
    hkdfBase,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export function buildChunkIv(streamId: number, chunkSeq: number): Uint8Array {
  const iv = new Uint8Array(12);
  const view = new DataView(iv.buffer);
  view.setUint32(0, streamId >>> 0, false);
  const high = Math.floor(chunkSeq / 0x1_0000_0000);
  const low = chunkSeq >>> 0;
  view.setUint32(4, high >>> 0, false);
  view.setUint32(8, low, false);
  return iv;
}

export async function encryptFramePayload(
  key: CryptoKey,
  plaintext: Uint8Array,
  // Kept for call-site compatibility; IVs are random per frame because
  // streamId/chunkSeq repeat across files, resumes and relay retries under
  // the same session key, and AES-GCM nonce reuse is catastrophic.
  _streamId?: number,
  _chunkSeq?: number
): Promise<Uint8Array> {
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);
  const ciphertext = new Uint8Array(
    await globalThis.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv) },
      key,
      toArrayBuffer(plaintext)
    )
  );
  const out = new Uint8Array(12 + ciphertext.byteLength);
  out.set(iv, 0);
  out.set(ciphertext, 12);
  return out;
}

export async function decryptFramePayload(key: CryptoKey, encrypted: Uint8Array): Promise<Uint8Array> {
  if (encrypted.byteLength < 28) {
    throw new Error('Encrypted frame payload is truncated.');
  }
  const iv = encrypted.subarray(0, 12);
  const ciphertext = encrypted.subarray(12);
  const plaintext = await globalThis.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(ciphertext)
  );
  return new Uint8Array(plaintext);
}
