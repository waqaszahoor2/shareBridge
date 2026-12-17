#!/usr/bin/env node
/**
 * Uptime / health check for ShareBridge (no PII, no secrets in output).
 * Usage: node scripts/check-health.mjs [baseUrl]
 * Exit 0 = healthy, 1 = degraded/unreachable. Point any free uptime
 * monitor (or a cron job) at the same /api/health URL for alerting.
 */
const base = (process.argv[2] || 'https://www.sharebridge.my.id').replace(/\/+$/, '');
const urls = [`${base}/api/health`, `${base}/`, `${base}/privacy`];
let ok = true;
for (const url of urls) {
  try {
    const started = Date.now();
    const res = await fetch(url, { cache: 'no-store' });
    const ms = Date.now() - started;
    let note = '';
    if (url.endsWith('/api/health')) {
      const data = await res.json().catch(() => ({}));
      note = `status=${data.status || 'unknown'}`;
      if (data.status !== 'ok') ok = false;
    }
    if (!res.ok) ok = false;
    console.log(`${res.ok ? 'OK ' : 'FAIL'} ${url} ${res.status} ${ms}ms ${note}`);
  } catch (err) {
    ok = false;
    console.log(`FAIL ${url} ${err instanceof Error ? err.message : 'unreachable'}`);
  }
}
console.log(ok ? 'ShareBridge health: OK' : 'ShareBridge health: DEGRADED');
process.exit(ok ? 0 : 1);
