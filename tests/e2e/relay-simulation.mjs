// Run from repo root after `npm run build`:  MODE=code node tests/e2e/relay-simulation.mjs
// MODE=link for secret-link join. Requires openssl for the mock Upstash cert.
// Faithful Node simulation of SendFlow.runRelaySend + ReceiveFlow.acceptRelay/runRelayReceive
// against production build + mock Upstash HTTPS. Uses actual repo crypto/frame TS modules.
import https from 'node:https';
import { execSync, spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const cryptoMod = await import('../../lib/crypto/sessionCrypto.ts');
const frameMod = await import('../../lib/webrtc/frameCodec.ts');
const MODE = process.env.MODE || 'code'; // 'code' = receiver typed 6-digit code (796-737), 'link' = secret link
const PATTERN = process.env.PATTERN || 'new'; // 'new' = batched parallel + piggyback ack, 'old' = sequential single put/get/ack
const SIZE_KB = Number(process.env.SIZE_KB || 0);
const MOCK_LATENCY_MS = Number(process.env.MOCK_LATENCY_MS || 0);
let redisHttpCalls = 0;
let relayHttpCalls = 0;
const { agreedSessionSecret, generateSessionSecret, deriveDiscoveryHash, generatePersistableEcdhKeyPair, exportPublicKeyJwk,
  importEcdhPublicKey, deriveSessionAesKey, encryptFramePayload, decryptFramePayload, sha256Bytes, sha256Hex } = cryptoMod;
const { packChunkFrame, unpackChunkFrame, gzipBytes, gunzipBytes, isChunkFrame } = frameMod;

// ---- mock Upstash ----
const dir = mkdtempSync(join(tmpdir(), 'sb-cert-'));
execSync(`openssl req -x509 -newkey rsa:2048 -keyout ${dir}/k.pem -out ${dir}/c.pem -days 1 -nodes -subj /CN=127.0.0.1 -addext subjectAltName=IP:127.0.0.1`, { stdio: 'ignore' });
import { readFileSync } from 'node:fs';
const kv = new Map(); const lists = new Map();
function cmd(args) {
  const [op, ...a] = args.map(String);
  switch (op.toUpperCase()) {
    case 'PING': return 'PONG';
    case 'SET': { const nx = a.includes('NX'); if (nx && kv.has(a[0])) return null; kv.set(a[0], a[1]); return 'OK'; }
    case 'GET': return kv.get(a[0]) ?? null;
    case 'MGET': return a.map(k => kv.get(k) ?? null);
    case 'DEL': { let n = 0; for (const k of a) { if (kv.delete(k)) n++; lists.delete(k); } return n; }
    case 'EXPIRE': return kv.has(a[0]) || lists.has(a[0]) ? 1 : 0;
    case 'INCR': { const v = Number(kv.get(a[0]) || 0) + 1; kv.set(a[0], String(v)); return v; }
    case 'INCRBY': { const v = Number(kv.get(a[0]) || 0) + Number(a[1] || 0); kv.set(a[0], String(v)); return v; }
    case 'RPUSH': { const l = lists.get(a[0]) || []; l.push(...a.slice(1)); lists.set(a[0], l); return l.length; }
    case 'LTRIM': { const l = lists.get(a[0]) || []; const s = Number(a[1]), e = Number(a[2]); lists.set(a[0], l.slice(s < 0 ? Math.max(0, l.length + s) : s, e < 0 ? l.length + e + 1 : e + 1)); return 'OK'; }
    case 'LRANGE': { const l = lists.get(a[0]) || []; return l.slice(Number(a[1]), Number(a[2]) === -1 ? undefined : Number(a[2]) + 1); }
    default: throw new Error('mock redis unknown ' + op);
  }
}
const mock = https.createServer({ key: readFileSync(`${dir}/k.pem`), cert: readFileSync(`${dir}/c.pem`) }, (req, res) => {
  redisHttpCalls += 1;
  let body = ''; req.on('data', c => body += c); req.on('end', async () => {
    if (MOCK_LATENCY_MS) await new Promise(r => setTimeout(r, MOCK_LATENCY_MS));
    try {
      const parsed = JSON.parse(body);
      const out = req.url.endsWith('/pipeline')
        ? parsed.map(c => ({ result: cmd(c) }))
        : { result: cmd(parsed) };
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(out));
    } catch (e) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: e.message })); }
  });
});
await new Promise(r => mock.listen(0, '127.0.0.1', r));
const redisUrl = `https://127.0.0.1:${mock.address().port}`;
console.log('mock upstash', redisUrl);

// ---- next server ----
const PORT = 3101, BASE = `http://127.0.0.1:${PORT}`;
const server = spawn('node', ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(PORT)], {
  cwd: new URL('../..', import.meta.url).pathname,
  env: { ...process.env, UPSTASH_REDIS_REST_URL: redisUrl, UPSTASH_REDIS_REST_TOKEN: 'test-token', NODE_TLS_REJECT_UNAUTHORIZED: '0' },
  stdio: ['ignore', 'pipe', 'pipe']
});
server.stdout.on('data', d => process.stdout.write('[next] ' + d));
server.stderr.on('data', d => process.stdout.write('[next-err] ' + d));
for (let i = 0; i < 60; i++) {
  try { const r = await fetch(BASE + '/api/health'); if (r.ok) { console.log('health', await r.text()); break; } } catch {}
  await new Promise(r => setTimeout(r, 500));
}

async function post(path, body, tag) {
  const r = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: BASE }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (path === '/api/relay') relayHttpCalls += 1;
  if (!SIZE_KB) console.log(`[${tag}] POST ${path} action=${body.action || '-'} -> ${r.status}`, JSON.stringify(data).slice(0, 260));
  else if (r.status >= 400) console.log(`[${tag}] POST ${path} action=${body.action || '-'} -> ${r.status}`, JSON.stringify(data).slice(0, 260));
  return { status: r.status, data };
}

// ---- sender create ----
const payload = SIZE_KB
  ? Buffer.from(Array.from({ length: SIZE_KB * 1024 }, (_, i) => (i * 31 + (i >> 8)) & 0xff))
  : Buffer.from('ShareBridge live test\nSender to receiver across separate browser tabs.\nCode check 2026-12-17\n');
const meta = SIZE_KB
  ? { id: 'file-1', name: 'sharebridge-bench.bin', size: payload.length, rawFileSize: payload.length, isCompressed: false, type: 'application/octet-stream', extension: 'bin' }
  : { id: 'file-1', name: 'sharebridge-test.txt', size: payload.length, rawFileSize: payload.length, isCompressed: true, type: 'text/plain', extension: 'txt' };
const secret = generateSessionSecret();
const discoveryHash = await deriveDiscoveryHash(secret);
const created = (await post('/api/session/create', { files: [meta], discoveryHash }, 'S')).data;
const sessionKey = created.discoveryHash || created.sessionId || created.code;
const senderToken = created.token;

// ---- receiver join (link secret) ----
const joined = (await post('/api/session/join', MODE === 'link' ? { discoveryHash, receiverId: 'recv-1' } : { code: created.code, receiverId: 'recv-1' }, 'R')).data;
const receiverToken = joined.resumeToken || joined.token;
console.log('sessionKey==discoveryHash?', sessionKey === discoveryHash, 'joined.code', joined.code, 'joined.sessionId', joined.sessionId, 'joined.discoveryHash', joined.discoveryHash);

// ---- approve ----
await post('/api/session/status', { action: 'approve', role: 'sender', code: sessionKey, token: senderToken }, 'S');

// ---- sender relay offer ----
const senderPair = await generatePersistableEcdhKeyPair();
const senderPubJwk = await exportPublicKeyJwk(senderPair.publicKey);
const offered = (await post('/api/relay', { action: 'offer', code: sessionKey, role: 'sender', token: senderToken, senderPublicKey: senderPubJwk, manifest: [meta] }, 'S')).data;

// ---- receiver watcher state + accept (mirror acceptRelay) ----
const stateRes = (await post('/api/relay', { action: 'state', code: sessionKey, role: 'receiver', token: receiverToken }, 'R')).data;
const relay = stateRes.relay;
const receiverPair = await generatePersistableEcdhKeyPair();
const receiverSecret = MODE === 'link' ? secret : undefined;
const receiverAes = await deriveSessionAesKey(receiverPair.privateKey, await importEcdhPublicKey(relay.senderPublicKey), receiverSecret);
const receiverPubJwk = await exportPublicKeyJwk(receiverPair.publicKey);
await post('/api/relay', { action: 'accept', code: sessionKey, role: 'receiver', token: receiverToken, receiverPublicKey: receiverPubJwk, resumeOffsets: { 'file-1': 0 }, receiverSecretKnown: MODE === 'link' }, 'R');

// ---- sender: wait accept, derive, put items (mirror runRelaySend) ----
const sState = (await post('/api/relay', { action: 'state', code: sessionKey, role: 'sender', token: senderToken }, 'S')).data;
console.log('sender sees receiverSecretKnown =', sState.relay.receiverSecretKnown);
const senderAes = await deriveSessionAesKey(senderPair.privateKey, await importEcdhPublicKey(sState.relay.receiverPublicKey), agreedSessionSecret(secret, sState.relay.receiverSecretKnown));

// pack like worker packBuffer
async function pack(raw, offset, chunkSeq) {
  const sha = await sha256Bytes(raw);
  let p = raw, isCompressed = false;
  if (!SIZE_KB && raw.byteLength >= 64) { const gz = await gzipBytes(raw); if (gz.byteLength < raw.byteLength) { p = gz; isCompressed = true; } }
  p = await encryptFramePayload(senderAes, p, 0, chunkSeq);
  return packChunkFrame({ isCompressed, isEncrypted: true, streamId: 0, fileIndex: 0, rawOffset: offset, rawLength: raw.byteLength, sha256: sha, payload: p });
}
const chunkBytes = PATTERN === 'new' ? 512 * 1024 : 64 * 1024;
const items = [{ kind: 'event', event: { kind: 'file-start', file: meta, rawFileSize: meta.rawFileSize, isCompressed: meta.isCompressed, startOffset: 0 } }];
for (let offset = 0, chunkSeq = 0; offset < payload.length; offset += chunkBytes, chunkSeq += 1) {
  const slice = new Uint8Array(payload.subarray(offset, Math.min(offset + chunkBytes, payload.length)));
  items.push({ kind: 'chunk', data: Buffer.from(await pack(slice, offset, chunkSeq)).toString('base64') });
}
items.push({ kind: 'event', event: { kind: 'file-end', fileId: meta.id, finalBytes: meta.rawFileSize, sha256: await sha256Hex(new Uint8Array(payload)) } });
items.push({ kind: 'event', event: { kind: 'all-complete' } });

const transferStarted = Date.now();
async function senderLoop() {
  if (PATTERN === 'old') {
    for (let seq = 0; seq < items.length; seq++) {
      const r = await post('/api/relay', { action: 'put', code: sessionKey, role: 'sender', token: senderToken, seq, item: items[seq] }, 'S');
      if (r.status === 409) { seq -= 1; await new Promise(r2 => setTimeout(r2, 100)); }
    }
    return;
  }
  const batches = [];
  for (let seq = 0; seq < items.length; seq += 4) {
    batches.push(items.slice(seq, seq + 4).map((item, i) => ({ seq: seq + i, item })));
  }
  let index = 0;
  async function worker() {
    while (index < batches.length) {
      const batch = batches[index++];
      for (;;) {
        const r = await post('/api/relay', { action: 'put-batch', code: sessionKey, role: 'sender', token: senderToken, items: batch }, 'S');
        if (r.status !== 409) break;
        await new Promise(r2 => setTimeout(r2, 100));
      }
    }
  }
  await Promise.all([worker(), worker()]);
}
async function receiverLoop() {
  let nextSeq = (relay.ackedSeq ?? -1) + 1;
  let writtenSeq = nextSeq - 1;
  const received = Buffer.alloc(payload.length);
  let receivedBytes = 0;
  for (;;) {
    const body = PATTERN === 'new'
      ? { action: 'get', code: sessionKey, role: 'receiver', token: receiverToken, afterSeq: nextSeq - 1, ackedSeq: writtenSeq }
      : { action: 'get', code: sessionKey, role: 'receiver', token: receiverToken, afterSeq: nextSeq - 1 };
    const got = await post('/api/relay', body, 'R');
    const entries = got.data.items || [];
    if (!entries.length) { await new Promise(r => setTimeout(r, 50)); continue; }
    let completed = false;
    for (const entry of entries) {
      if (entry.seq !== nextSeq) break;
      if (entry.kind === 'chunk') {
        const buf = Buffer.from(entry.data, 'base64');
        const { header, payload: p } = unpackChunkFrame(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
        let working = p;
        if (header.isEncrypted) working = await decryptFramePayload(receiverAes, working);
        if (header.isCompressed) working = await gunzipBytes(working);
        Buffer.from(working).copy(received, header.rawOffset);
        receivedBytes += working.byteLength;
      } else if (entry.event?.kind === 'all-complete') completed = true;
      nextSeq = entry.seq + 1;
    }
    writtenSeq = nextSeq - 1;
    if (PATTERN === 'old' || completed) {
      await post('/api/relay', { action: 'ack', code: sessionKey, role: 'receiver', token: receiverToken, ackedSeq: writtenSeq, complete: completed }, 'R');
    }
    if (completed) return { received, receivedBytes };
  }
}
const [, receivedResult] = await Promise.all([senderLoop(), receiverLoop()]);
const elapsedMs = Date.now() - transferStarted;
const identical = receivedResult.received.equals(payload);
console.log(`RESULT pattern=${PATTERN} mode=${MODE} size=${payload.length} identical=${identical} elapsedMs=${elapsedMs} throughputKBs=${Math.round(payload.length / elapsedMs)} relayHttpCalls=${relayHttpCalls} redisHttpCalls=${redisHttpCalls} sha=${createHash('sha256').update(receivedResult.received).digest('hex')}`);
server.kill(); mock.close();
process.exit(identical ? 0 : 2);
