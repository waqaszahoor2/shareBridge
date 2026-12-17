import 'server-only';
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { incrementWithTtl } from './store';

export const SESSION_TTL_SECONDS = 10 * 60; // 10 minutes to join/approve
/** Approved/transferring sessions wait for an offline device to return:
 * heartbeat-extended to this generous cap instead of dying at 10 minutes. */
export const ACTIVE_SESSION_TTL_SECONDS = 6 * 60 * 60; // 6 hours
export const PROVISIONAL_CLAIM_TTL_SECONDS = 45; // 45 seconds provisional window

export function createCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

export function normalizeTransferCode(value: unknown): string {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const digits = String(value).replace(/\D/g, '');
  return /^\d{6}$/.test(digits) ? digits : '';
}

export const normalizeCode = normalizeTransferCode;

export function normalizeSessionKey(value: unknown): string {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const raw = String(value).trim();
  if (/^[a-f0-9]{64}$/i.test(raw)) return raw.toLowerCase();
  return normalizeTransferCode(raw);
}

export function createSecret(): string {
  return randomBytes(32).toString('base64url');
}

export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

export function safeSecretEquals(secret: string, expectedHash: string): boolean {
  if (!secret || !expectedHash) return false;
  try {
    const actual = Buffer.from(hashSecret(secret), 'hex');
    const expected = Buffer.from(expectedHash, 'hex');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

const TURN_SECRET_NAMES = ['TURN_SECRET', 'TURN_SHARED_SECRET', 'TURN_STATIC_AUTH_SECRET', 'COTURN_SECRET'];
const TURN_URL_NAMES = ['TURN_URLS', 'TURN_URL', 'TURN_SERVER_URL', 'TURN_SERVERS', 'NEXT_PUBLIC_TURN_URL', 'NEXT_PUBLIC_TURN_URLS'];
const TURN_USERNAME_NAMES = ['TURN_USERNAME', 'TURN_USER', 'NEXT_PUBLIC_TURN_USERNAME'];
const TURN_CREDENTIAL_NAMES = ['TURN_CREDENTIAL', 'TURN_PASSWORD', 'NEXT_PUBLIC_TURN_CREDENTIAL', 'NEXT_PUBLIC_TURN_PASSWORD'];

function readEnvAlias(names: string[]): { name: string; value: string } | null {
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (!value) continue;
    // Placeholder values copied from examples must not report as configured.
    if (/^(your[-_]|example|placeholder|changeme|xxx|turnuser$|turnpassword$)/i.test(value)) continue;
    return { name, value };
  }
  return null;
}

function parseTurnUrls(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map((url) => url.trim())
    .filter((url) => /^turns?:[^\s]+$/i.test(url) && !/example\.(com|org|net)/i.test(url));
}

export type TurnConfigDiagnostics = {
  configured: boolean;
  mode: 'hmac' | 'static' | null;
  presentNames: string[];
  missingNames: string[];
  invalidNames: string[];
};

/**
 * Names-only diagnostics so a misnamed / Preview-only / not-redeployed TURN
 * configuration is visible from /api/health without exposing any values.
 * Accepted forms:
 *   HMAC:   TURN_SECRET + TURN_URLS
 *   Static: TURN_URL(S) + TURN_USERNAME + TURN_CREDENTIAL
 * Common aliases for each are accepted (see *_NAMES above).
 */
export function turnConfigDiagnostics(): TurnConfigDiagnostics {
  const secret = readEnvAlias(TURN_SECRET_NAMES);
  const urls = readEnvAlias(TURN_URL_NAMES);
  const username = readEnvAlias(TURN_USERNAME_NAMES);
  const credential = readEnvAlias(TURN_CREDENTIAL_NAMES);
  const presentNames = [secret, urls, username, credential]
    .filter(Boolean)
    .map((entry) => (entry as { name: string }).name);
  const invalidNames: string[] = [];
  const parsedUrls = urls ? parseTurnUrls(urls.value) : [];
  if (urls && parsedUrls.length === 0) invalidNames.push(urls.name);

  if (secret && parsedUrls.length > 0) {
    return { configured: true, mode: 'hmac', presentNames, missingNames: [], invalidNames };
  }
  if (parsedUrls.length > 0 && username && credential) {
    return { configured: true, mode: 'static', presentNames, missingNames: [], invalidNames };
  }
  const missingNames: string[] = [];
  if (parsedUrls.length === 0 && !invalidNames.length) missingNames.push('TURN_URLS');
  if (!secret && !(username && credential)) {
    // Either complete form works; report the HMAC form as the canonical fix.
    missingNames.push('TURN_SECRET');
    if (!username && !credential) missingNames.push('TURN_USERNAME', 'TURN_CREDENTIAL');
    else if (!username) missingNames.push('TURN_USERNAME');
    else if (!credential) missingNames.push('TURN_CREDENTIAL');
  }
  return { configured: false, mode: null, presentNames, missingNames, invalidNames };
}

export function generateTurnCredentials(usernamePrefix = 'peerbridge', ttlSeconds = 3600) {
  const secret = readEnvAlias(TURN_SECRET_NAMES);
  const urls = readEnvAlias(TURN_URL_NAMES);
  const urlList = urls ? parseTurnUrls(urls.value) : [];

  if (secret && urlList.length > 0) {
    const expiry = Math.floor(Date.now() / 1000) + ttlSeconds;
    const username = `${expiry}:${usernamePrefix}`;
    const credential = createHmac('sha1', secret.value).update(username).digest('base64');
    return [{ urls: urlList, username, credential }];
  }

  const username = readEnvAlias(TURN_USERNAME_NAMES);
  const credential = readEnvAlias(TURN_CREDENTIAL_NAMES);
  if (urlList.length > 0 && username && credential) {
    return [{ urls: urlList, username: username.value, credential: credential.value }];
  }

  return [];
}

export function getClientIp(request: Request): string {
  return (
    request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown'
  ).slice(0, 80);
}

export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  if (!host) return false;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    return originHost === host.toLowerCase();
  } catch {
    return false;
  }
}

export async function enforceRateLimit(request: Request, action: string, limit: number): Promise<boolean> {
  const ip = getClientIp(request);
  const window = Math.floor(Date.now() / 60_000);
  const key = `pb:rate:${action}:${ip}:${window}`;
  const count = await incrementWithTtl(key, 90);
  return count <= limit;
}

export function noStoreJson(data: unknown, init: ResponseInit = {}) {
  const headers = new Headers(init.headers);
  headers.set('Cache-Control', 'no-store, max-age=0, must-revalidate');
  headers.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(data), { ...init, headers });
}
