import 'server-only';
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { get, incrementWithTtl } from './store';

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
 * Names-only diagnostics for server-side use (logs/tests) so a misnamed /
 * Preview-only / not-redeployed TURN configuration can be spotted. Never
 * return this from a public route: env var names are deployment internals.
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
  // x-vercel-forwarded-for is set by the platform and cannot be spoofed by
  // the client. The x-forwarded-for fallback takes the LAST hop (appended
  // by the closest proxy) rather than the first, which is fully
  // client-controlled whenever a proxy appends instead of replacing.
  const vercelIp = request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim();
  if (vercelIp) return vercelIp.slice(0, 80);
  const hops = (request.headers.get('x-forwarded-for') || '')
    .split(',')
    .map((hop) => hop.trim())
    .filter(Boolean);
  return (hops[hops.length - 1] || 'unknown').slice(0, 80);
}

export function isSameOrigin(request: Request): boolean {
  // Every state-changing route here is a POST, and browsers always send
  // Origin on POST fetch (same-origin included), so a missing Origin is
  // not a browser request from our own pages. The one exception accepted
  // is an explicit same-origin fetch-metadata signal.
  const origin = request.headers.get('origin');
  if (!origin) {
    return request.headers.get('sec-fetch-site') === 'same-origin';
  }
  // Prefer the Host header (what the request was addressed to) over
  // x-forwarded-host, which a client can spoof when no proxy overwrites it.
  const host = request.headers.get('host') || request.headers.get('x-forwarded-host');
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

/** Seconds until the current fixed rate-limit window rolls over. */
export function rateLimitRetryAfterSeconds(nowMs: number = Date.now()): number {
  return 60 - Math.floor((nowMs % 60_000) / 1000);
}

export function rateLimitHeaders(nowMs: number = Date.now()): Record<string, string> {
  return { 'Retry-After': String(rateLimitRetryAfterSeconds(nowMs)) };
}

/**
 * Per-code failed-join throttle. The per-IP limit alone lets a botnet
 * hammer one known/claimed code (e.g. guessing the receiver resume
 * token) from many addresses; this counter is keyed by the code itself,
 * so the source addresses do not matter. Only failures against an
 * existing session are recorded, and a receiver resuming with the real
 * token is exempt in the join route, so the legitimate receiver is never
 * locked out by someone else's failures.
 */
export const JOIN_FAILURE_LIMIT = 10;
export const JOIN_FAILURE_WINDOW_SECONDS = 10 * 60;

function joinFailureKey(code: string): string {
  return `pb:joinfail:${hashSecret(code)}`;
}

/** 0 = not throttled; otherwise seconds to wait, doubling per extra failure. */
export function joinFailureRetryAfterSeconds(failures: number): number {
  if (!Number.isFinite(failures) || failures < JOIN_FAILURE_LIMIT) return 0;
  return Math.min(300, 30 * 2 ** (failures - JOIN_FAILURE_LIMIT));
}

export async function failedJoinCount(code: string): Promise<number> {
  const raw = await get(joinFailureKey(code));
  const count = Number(raw ?? '0');
  return Number.isFinite(count) && count > 0 ? count : 0;
}

export async function recordFailedJoin(code: string): Promise<number> {
  return incrementWithTtl(joinFailureKey(code), JOIN_FAILURE_WINDOW_SECONDS);
}

export function noStoreJson(data: unknown, init: ResponseInit = {}) {
  const headers = new Headers(init.headers);
  headers.set('Cache-Control', 'no-store, max-age=0, must-revalidate');
  headers.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(data), { ...init, headers });
}

/**
 * Global failed-join velocity: per-IP and per-code limits do not stop a
 * botnet sweeping the 6-digit space looking for live sessions (each
 * guess is a different IP and a different code). Every failed join —
 * including codes that do not exist — feeds one global per-minute
 * counter; past the threshold, new (non-resume) joins get a generic
 * 429 until the minute rolls over. Legitimate resume with the real
 * token is exempt in the join route, and normal traffic is orders of
 * magnitude below the threshold.
 */
export const GLOBAL_JOIN_FAILURE_LIMIT_PER_MINUTE = 600;

function globalJoinFailureKey(nowMs: number = Date.now()): string {
  return `pb:joinfail:global:${Math.floor(nowMs / 60_000)}`;
}

export async function recordGlobalFailedJoin(): Promise<number> {
  return incrementWithTtl(globalJoinFailureKey(), 90);
}

export async function globalFailedJoinCount(): Promise<number> {
  const raw = await get(globalJoinFailureKey());
  const count = Number(raw ?? '0');
  return Number.isFinite(count) && count > 0 ? count : 0;
}

export function globalJoinThrottled(failuresThisMinute: number): boolean {
  return failuresThisMinute >= GLOBAL_JOIN_FAILURE_LIMIT_PER_MINUTE;
}
