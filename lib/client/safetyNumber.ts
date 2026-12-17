'use client';

/**
 * Safety number: a short number both devices derive from the two public
 * keys used for this transfer. The keys reach each device through the
 * server, so if the server (or anyone in between) swapped a key, the two
 * devices would derive different numbers. Comparing the number out loud
 * or on screen is how the users catch that. It is shown for checking
 * only; the transfer never waits for it.
 */

function keyMaterial(key: JsonWebKey): string {
  // EC public keys: the curve point is the identity of the key. Anything
  // else falls back to a stable serialization of the whole key object.
  if (typeof key.x === 'string' && typeof key.y === 'string') {
    return `${key.x}.${key.y}`;
  }
  const entries = Object.entries(key)
    .filter(([, value]) => typeof value === 'string')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, value]) => `${name}=${value as string}`);
  return entries.join('&');
}

/**
 * Six digits, grouped as "123 456". Order-independent: each device passes
 * (own key, other key), so the pair is sorted before hashing and both
 * sides get the identical number for the identical pair of keys.
 */
export async function deriveSafetyNumber(
  firstKey: JsonWebKey,
  secondKey: JsonWebKey
): Promise<string> {
  const pair = [keyMaterial(firstKey), keyMaterial(secondKey)].sort();
  const input = new TextEncoder().encode(`sharebridge:safety:v1:${pair.join(':')}`);
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', input));
  const value =
    ((digest[0] << 24) | (digest[1] << 16) | (digest[2] << 8) | digest[3]) >>> 0;
  const digits = String(value % 1_000_000).padStart(6, '0');
  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
}
