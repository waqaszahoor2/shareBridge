import 'server-only';

type LocalValue = { value: string; expiresAt: number };

const globalStore = globalThis as unknown as {
  _pbKv?: Map<string, LocalValue>;
  _pbLists?: Map<string, { values: string[]; expiresAt: number }>;
};

const localKv = globalStore._pbKv ?? (globalStore._pbKv = new Map<string, LocalValue>());
const localLists = globalStore._pbLists ?? (globalStore._pbLists = new Map<string, { values: string[]; expiresAt: number }>());

function now() {
  return Date.now();
}

function cleanLocalKey(key: string) {
  const item = localKv.get(key);
  if (item && item.expiresAt <= now()) localKv.delete(key);
  const list = localLists.get(key);
  if (list && list.expiresAt <= now()) localLists.delete(key);
}

export function getRedisConfig(): { url?: string; token?: string } {
  const candidates = [
    process.env.UPSTASH_REDIS_REST_URL,
    process.env.KV_REST_API_URL,
    process.env.VERCEL_KV_API_URL,
    process.env.KV_URL,
    process.env.REDIS_URL,
    process.env.REST_KV_URL
  ];
  // Only an HTTPS REST endpoint works here; a redis:// URL would fail every
  // fetch() while looking "configured", so ignore non-HTTPS values.
  const url = candidates.find((value) => value && /^https:\/\//i.test(value.trim()))?.trim();

  const token =
    process.env.UPSTASH_REDIS_REST_TOKEN ||
    process.env.KV_REST_API_TOKEN ||
    process.env.VERCEL_KV_API_TOKEN ||
    process.env.KV_TOKEN ||
    process.env.REDIS_TOKEN ||
    process.env.REST_KV_TOKEN;

  return { url, token };
}

export function hasRedis(): boolean {
  const { url, token } = getRedisConfig();
  return Boolean(url && token);
}

async function redisCommand<T = unknown>(args: Array<string | number>): Promise<T> {
  const { url, token } = getRedisConfig();
  if (!url || !token) {
    throw new Error('Missing environment variable: UPSTASH_REDIS_REST_URL/KV_REST_API_URL or token');
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'User-Agent': 'ShareBridge/1.0'
      },
      body: JSON.stringify(args),
      cache: 'no-store',
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`Redis HTTP request failed (${response.status})`);
    const data = (await response.json()) as { result?: T; error?: string };
    if (data.error) throw new Error(`Redis command error: ${data.error}`);
    return data.result as T;
  } finally {
    clearTimeout(timeout);
  }
}

async function redisPipeline(commands: Array<Array<string | number>>): Promise<unknown[]> {
  const { url, token } = getRedisConfig();
  if (!url || !token) {
    throw new Error('Missing environment variable: UPSTASH_REDIS_REST_URL/KV_REST_API_URL or token');
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(`${url.replace(/\/+$/, '')}/pipeline`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'User-Agent': 'ShareBridge/1.0'
      },
      body: JSON.stringify(commands),
      cache: 'no-store',
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`Redis pipeline request failed (${response.status})`);
    const results = (await response.json()) as Array<{ result?: unknown; error?: string }>;
    if (!Array.isArray(results) || results.length !== commands.length) {
      throw new Error('Redis pipeline returned an invalid response.');
    }
    const failed = results.find((item) => item.error);
    if (failed?.error) throw new Error(`Redis pipeline command error: ${failed.error}`);
    return results.map((item) => item.result);
  } finally {
    clearTimeout(timeout);
  }
}

async function safeRedisCommand<T = unknown>(args: Array<string | number>): Promise<{ ok: boolean; result?: T }> {
  if (!hasRedis()) return { ok: false };
  try {
    const result = await redisCommand<T>(args);
    return { ok: true, result };
  } catch (err) {
    console.error('[Store] Redis operation failed; refusing process-local fallback:', err instanceof Error ? err.message : err);
    throw err;
  }
}

async function safeRedisPipeline(commands: Array<Array<string | number>>): Promise<{ ok: boolean; results?: unknown[] }> {
  if (!hasRedis()) return { ok: false };
  try {
    const results = await redisPipeline(commands);
    return { ok: true, results };
  } catch (err) {
    console.error('[Store] Redis pipeline failed; refusing process-local fallback:', err instanceof Error ? err.message : err);
    throw err;
  }
}

export async function putIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean> {
  if (hasRedis()) {
    const res = await safeRedisCommand<string | null>(['SET', key, value, 'EX', ttlSeconds, 'NX']);
    if (res.ok) {
      return res.result === 'OK';
    }
  }

  cleanLocalKey(key);
  if (localKv.has(key)) return false;
  localKv.set(key, { value, expiresAt: now() + ttlSeconds * 1000 });
  return true;
}

export async function put(key: string, value: string, ttlSeconds: number): Promise<void> {
  if (hasRedis()) {
    const res = await safeRedisCommand(['SET', key, value, 'EX', ttlSeconds]);
    if (res.ok) return;
  }
  localKv.set(key, { value, expiresAt: now() + ttlSeconds * 1000 });
}

export async function get(key: string): Promise<string | null> {
  if (hasRedis()) {
    const res = await safeRedisCommand<string | null>(['GET', key]);
    if (res.ok) return res.result ?? null;
  }
  cleanLocalKey(key);
  return localKv.get(key)?.value ?? null;
}

export async function del(key: string): Promise<void> {
  if (hasRedis()) {
    const res = await safeRedisCommand(['DEL', key]);
    if (res.ok) return;
  }
  localKv.delete(key);
  localLists.delete(key);
}

export async function pushSignal(key: string, value: string, ttlSeconds: number): Promise<void> {
  if (hasRedis()) {
    const res = await safeRedisPipeline([
      ['RPUSH', key, value],
      ['LTRIM', key, -200, -1],
      ['EXPIRE', key, ttlSeconds]
    ]);
    if (res.ok) return;
  }

  cleanLocalKey(key);
  const item = localLists.get(key) ?? { values: [], expiresAt: now() + ttlSeconds * 1000 };
  item.values.push(value);
  if (item.values.length > 200) item.values = item.values.slice(-200);
  item.expiresAt = now() + ttlSeconds * 1000;
  localLists.set(key, item);
}

export async function readSignals(key: string): Promise<string[]> {
  if (hasRedis()) {
    const res = await safeRedisCommand<string[] | null>(['LRANGE', key, 0, -1]);
    if (res.ok) return res.result ?? [];
  }
  cleanLocalKey(key);
  return localLists.get(key)?.values ?? [];
}

export async function incrementByWithTtl(
  key: string,
  amount: number,
  ttlSeconds: number
): Promise<number> {
  if (hasRedis()) {
    const res = await safeRedisPipeline([
      ['INCRBY', key, amount],
      ['EXPIRE', key, ttlSeconds]
    ]);
    if (res.ok && res.results && res.results[0] !== undefined) {
      return Number(res.results[0]);
    }
  }

  cleanLocalKey(key);
  const existing = localKv.get(key);
  const current = Number(existing?.value ?? '0') + amount;
  localKv.set(key, {
    value: String(current),
    expiresAt: existing?.expiresAt ?? now() + ttlSeconds * 1000
  });
  return current;
}

export async function incrementWithTtl(key: string, ttlSeconds: number): Promise<number> {
  if (hasRedis()) {
    const res = await safeRedisPipeline([
      ['INCR', key],
      ['EXPIRE', key, ttlSeconds]
    ]);
    if (res.ok && res.results && res.results[0] !== undefined) {
      return Number(res.results[0]);
    }
  }

  cleanLocalKey(key);
  const current = Number(localKv.get(key)?.value ?? '0') + 1;
  localKv.set(key, { value: String(current), expiresAt: now() + ttlSeconds * 1000 });
  return current;
}

/** Real reachability check for /api/health; env presence alone proves nothing. */
export async function pingStore(timeoutMs = 2_000): Promise<boolean> {
  if (!hasRedis()) return false;
  const { url, token } = getRedisConfig();
  if (!url || !token) return false;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'User-Agent': 'ShareBridge/1.0'
      },
      body: JSON.stringify(['PING']),
      cache: 'no-store',
      signal: controller.signal
    });
    if (!response.ok) return false;
    const data = (await response.json()) as { result?: unknown; error?: string };
    return !data.error && data.result === 'PONG';
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

/** Refresh TTLs for existing keys; missing keys are left missing. */
export async function touch(keys: string[], ttlSeconds: number): Promise<void> {
  const unique = [...new Set(keys.filter(Boolean))];
  if (!unique.length) return;
  if (hasRedis()) {
    const res = await safeRedisPipeline(unique.map((key) => ['EXPIRE', key, ttlSeconds]));
    if (res.ok) return;
  }
  for (const key of unique) {
    cleanLocalKey(key);
    const item = localKv.get(key);
    if (item) item.expiresAt = now() + ttlSeconds * 1000;
    const list = localLists.get(key);
    if (list) list.expiresAt = now() + ttlSeconds * 1000;
  }
}

export async function getMany(keys: string[]): Promise<Array<string | null>> {
  if (!keys.length) return [];
  if (hasRedis()) {
    const res = await safeRedisCommand<Array<string | null>>(['MGET', ...keys]);
    if (res.ok && Array.isArray(res.result)) {
      return keys.map((_, index) => res.result?.[index] ?? null);
    }
  }
  return keys.map((key) => {
    cleanLocalKey(key);
    return localKv.get(key)?.value ?? null;
  });
}

export async function delMany(keys: string[]): Promise<void> {
  const unique = [...new Set(keys.filter(Boolean))];
  if (!unique.length) return;
  if (hasRedis()) {
    const res = await safeRedisCommand(['DEL', ...unique]);
    if (res.ok) return;
  }
  for (const key of unique) {
    localKv.delete(key);
    localLists.delete(key);
  }
}

function localCommand(args: Array<string | number>): unknown {
  const [op, ...rest] = args.map(String);
  switch (op.toUpperCase()) {
    case 'PING':
      return 'PONG';
    case 'SET': {
      const nx = rest.includes('NX');
      const exIndex = rest.indexOf('EX');
      const ttl = exIndex >= 0 ? Number(rest[exIndex + 1]) : 3600;
      cleanLocalKey(rest[0]);
      if (nx && localKv.has(rest[0])) return null;
      localKv.set(rest[0], { value: rest[1], expiresAt: now() + ttl * 1000 });
      return 'OK';
    }
    case 'GET':
      cleanLocalKey(rest[0]);
      return localKv.get(rest[0])?.value ?? null;
    case 'MGET':
      return rest.map((key) => {
        cleanLocalKey(key);
        return localKv.get(key)?.value ?? null;
      });
    case 'DEL': {
      let removed = 0;
      for (const key of rest) {
        if (localKv.delete(key)) removed += 1;
        localLists.delete(key);
      }
      return removed;
    }
    case 'EXPIRE': {
      cleanLocalKey(rest[0]);
      const item = localKv.get(rest[0]);
      if (item) item.expiresAt = now() + Number(rest[1]) * 1000;
      const list = localLists.get(rest[0]);
      if (list) list.expiresAt = now() + Number(rest[1]) * 1000;
      return item || list ? 1 : 0;
    }
    case 'INCRBY': {
      cleanLocalKey(rest[0]);
      const existing = localKv.get(rest[0]);
      const value = Number(existing?.value ?? '0') + Number(rest[1] || '0');
      localKv.set(rest[0], {
        value: String(value),
        expiresAt: existing?.expiresAt ?? now() + 90_000
      });
      return value;
    }
    case 'INCR': {
      cleanLocalKey(rest[0]);
      const value = Number(localKv.get(rest[0])?.value ?? '0') + 1;
      localKv.set(rest[0], {
        value: String(value),
        expiresAt: localKv.get(rest[0])?.expiresAt ?? now() + 90_000
      });
      return value;
    }
    default:
      throw new Error(`Unsupported local store command: ${op}`);
  }
}

/**
 * Run several commands in ONE Redis REST round trip. The relay hot path
 * previously made ~6 sequential REST calls per request (rate limit, auth,
 * session, meta, item, meta again), which capped throughput far below the
 * network speed; pipelining is what lets the link become the limit.
 */
export async function pipeline(
  commands: Array<Array<string | number>>
): Promise<unknown[]> {
  if (!commands.length) return [];
  if (hasRedis()) {
    const res = await safeRedisPipeline(commands);
    if (res.ok && res.results) return res.results;
  }
  return commands.map((command) => localCommand(command));
}
