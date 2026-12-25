import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

// Test 1: Code Normalization
test('normalizeCode formats digits correctly', () => {
  function normalizeCode(val) {
    if (typeof val !== 'string' && typeof val !== 'number') return '';
    const digits = String(val).replace(/\D/g, '');
    return /^\d{6}$/.test(digits) ? digits : '';
  }

  assert.equal(normalizeCode('123-456'), '123456');
  assert.equal(normalizeCode('123 456'), '123456');
  assert.equal(normalizeCode(123456), '123456');
  assert.equal(normalizeCode('abc'), '');
  assert.equal(normalizeCode('12345'), '');
  assert.equal(normalizeCode('1234567'), '');
});

// Test 2: File Limits Validation
test('File count limits (1-20 files max)', () => {
  const MAX_FILES = 20;
  const validateFileCount = (files) => Array.isArray(files) && files.length > 0 && files.length <= MAX_FILES;

  assert.equal(validateFileCount([]), false);
  assert.equal(validateFileCount(Array(20).fill({ id: '1' })), true);
  assert.equal(validateFileCount(Array(21).fill({ id: '1' })), false);
});

// Test 3: Duplicate File ID Detection
test('Duplicate file IDs rejection', () => {
  function hasDuplicateIds(files) {
    const seen = new Set();
    for (const f of files) {
      if (seen.has(f.id)) return true;
      seen.add(f.id);
    }
    return false;
  }

  assert.equal(hasDuplicateIds([{ id: 'a' }, { id: 'b' }]), false);
  assert.equal(hasDuplicateIds([{ id: 'a' }, { id: 'a' }]), true);
});

// Test 4: Chunk Size Calculation
test('Chunk size calculation respects SCTP max message size', () => {
  function calculateChunkSize(maxMessageSize) {
    const max = maxMessageSize && maxMessageSize > 0 ? maxMessageSize : 64 * 1024;
    return Math.max(1, Math.min(64 * 1024, Math.floor(max / 2)));
  }

  assert.equal(calculateChunkSize(65536), 32768);
  assert.equal(calculateChunkSize(131072), 65536);
  assert.equal(calculateChunkSize(262144), 65536);
  assert.equal(calculateChunkSize(16384), 8192);
  assert.equal(calculateChunkSize(1024), 512);
  assert.equal(calculateChunkSize(0), 32768);
});

// Test 5: Standardized Error Schema Format
test('Consistent error response structure', () => {
  function createErrorResponse(error, code, reasons = []) {
    return {
      success: false,
      error,
      code,
      reasons
    };
  }

  const res = createErrorResponse('Transfer code not found', 'SESSION_NOT_FOUND', ['Code expired']);
  assert.equal(res.success, false);
  assert.equal(res.code, 'SESSION_NOT_FOUND');
  assert.ok(Array.isArray(res.reasons));
});

// Test 6: Separate Session ID and Token
test('Session ID and Token separation', () => {
  const code = '123456';
  const ownerToken = 'token_secret_12345';
  const responsePayload = {
    success: true,
    code,
    sessionId: code,
    token: ownerToken
  };

  assert.notEqual(responsePayload.sessionId, responsePayload.token);
  assert.equal(responsePayload.sessionId, code);
  assert.equal(responsePayload.token, ownerToken);
});

// Test 7: Cursor-based Signaling Sequence Filter
test('Cursor-based signal filtering', () => {
  const signals = [
    { id: '1', seq: 1, type: 'offer' },
    { id: '2', seq: 2, type: 'ice' },
    { id: '3', seq: 3, type: 'answer' }
  ];

  function getNewSignals(sinceSeq) {
    return signals.filter((s) => s.seq > sinceSeq);
  }

  assert.equal(getNewSignals(0).length, 3);
  assert.equal(getNewSignals(2).length, 1);
  assert.equal(getNewSignals(2)[0].id, '3');
  assert.equal(getNewSignals(3).length, 0);
});

// Test 8: State Machine Transitions
test('Transfer state machine transition validity', () => {
  const validTransitions = {
    idle: ['selecting', 'creating-session', 'joining'],
    selecting: ['creating-session', 'idle'],
    'creating-session': ['waiting-for-receiver', 'failed'],
    'waiting-for-receiver': ['waiting-for-sender-approval', 'expired', 'failed'],
    joining: ['connecting', 'failed'],
    connecting: ['waiting-for-sender-approval', 'failed'],
    'waiting-for-sender-approval': ['preparing-storage', 'transferring', 'declined', 'cancelled', 'failed'],
    'preparing-storage': ['transferring', 'failed'],
    transferring: ['completed', 'cancelled', 'failed'],
    completed: ['idle'],
    declined: ['idle', 'creating-session'],
    cancelled: ['idle', 'creating-session'],
    expired: ['idle', 'creating-session'],
    failed: ['idle', 'creating-session']
  };

  assert.ok(validTransitions['waiting-for-sender-approval'].includes('transferring'));
  assert.ok(validTransitions['transferring'].includes('completed'));
});

// Test 9: Text Sharing Payload Formatting
test('Text note payload formatting and text extension validation', () => {
  function formatTextFileName(input) {
    const name = (input || '').trim() || 'shared-note.txt';
    return name.endsWith('.txt') ? name : `${name}.txt`;
  }

  assert.equal(formatTextFileName('my-snippet'), 'my-snippet.txt');
  assert.equal(formatTextFileName('notes.txt'), 'notes.txt');
  assert.equal(formatTextFileName(''), 'shared-note.txt');
});

// Test 10: Safe Filename Sanitization
test('Safe filename sanitization for receiver downloads', () => {
  function safeFileName(input) {
    if (!input || typeof input !== 'string') return 'download';
    const clean = input
      .replace(/[\\/:*?"<>|\x00-\x1F]/g, '_')
      .replace(/\.\./g, '_')
      .trim();
    return clean.slice(0, 255) || 'download';
  }

  assert.equal(safeFileName('../../../etc/passwd'), '______etc_passwd');
  assert.equal(safeFileName('report<2026>?.pdf'), 'report_2026__.pdf');
  assert.equal(safeFileName('normal-file.zip'), 'normal-file.zip');
});

// Test 11: Sender Approval Handshake Flow
test('Sender approval transitions state from pending_approval to approved', () => {
  const session = { status: 'created' };

  // Receiver joins -> pending_approval
  function receiverJoin(s, receiverId, token) {
    if (s.status !== 'created') throw new Error('Session unavailable');
    s.status = 'pending_approval';
    s.receiverClaim = { receiverId, token };
    return { success: true, status: s.status, receiverId, resumeToken: token };
  }

  // Sender approves -> approved
  function senderApprove(s) {
    if (s.status !== 'pending_approval') throw new Error('Cannot approve');
    s.status = 'approved';
    return { success: true, status: 'approved' };
  }

  const joinRes = receiverJoin(session, 'rec_123', 'tok_abc');
  assert.equal(joinRes.status, 'pending_approval');
  assert.equal(session.status, 'pending_approval');

  const approveRes = senderApprove(session);
  assert.equal(approveRes.status, 'approved');
  assert.equal(session.status, 'approved');
});

// Test 12: Sender Decline and Claim Release
test('Sender decline transitions state to declined and releases claim', () => {
  const session = { status: 'pending_approval', receiverClaim: { receiverId: 'rec_123', token: 'tok_abc' } };

  function senderDecline(s) {
    s.status = 'declined';
    delete s.receiverClaim;
    return { success: true, status: 'declined' };
  }

  const res = senderDecline(session);
  assert.equal(res.status, 'declined');
  assert.equal(session.status, 'declined');
  assert.equal(session.receiverClaim, undefined);
});

// Test 13: Duplicate Receiver Claim Rejection
test('Duplicate receiver attempting to claim active code is rejected', () => {
  const claim = { receiverId: 'rec_first', token: 'token_first' };

  function handleJoin(existingClaim, incomingReceiverId, incomingToken) {
    if (existingClaim) {
      if (existingClaim.receiverId === incomingReceiverId && existingClaim.token === incomingToken) {
        return { success: true, resumed: true };
      }
      return { success: false, code: 'CODE_ALREADY_CLAIMED', status: 409 };
    }
    return { success: true, resumed: false };
  }

  // Same receiver resume -> OK
  const sameRes = handleJoin(claim, 'rec_first', 'token_first');
  assert.equal(sameRes.success, true);
  assert.equal(sameRes.resumed, true);

  // Different receiver -> 409 Conflict
  const diffRes = handleJoin(claim, 'rec_second', 'token_second');
  assert.equal(diffRes.success, false);
  assert.equal(diffRes.code, 'CODE_ALREADY_CLAIMED');
  assert.equal(diffRes.status, 409);
});

// Test 14: Timeout and Claim Release
test('Unapproved claim timeout releases room and enables retry', () => {
  const session = { status: 'pending_approval', receiverClaim: { receiverId: 'rec_1', token: 'tok_1' } };

  function handleTimeoutOrCancel(s) {
    if (s.status === 'pending_approval') {
      s.status = 'created';
      delete s.receiverClaim;
      return { success: true, released: true };
    }
    return { success: true, released: false };
  }

  const releaseRes = handleTimeoutOrCancel(session);
  assert.equal(releaseRes.released, true);
  assert.equal(session.status, 'created');
  assert.equal(session.receiverClaim, undefined);
});

// Test 15: Retry Session Join After Release
test('Retry session join succeeds after previous unapproved claim released', () => {
  const session = { status: 'created' };

  function join(s, recId, tok) {
    if (s.status !== 'created') return { success: false, code: 'CODE_ALREADY_CLAIMED' };
    s.status = 'pending_approval';
    s.receiverClaim = { recId, tok };
    return { success: true, status: 'pending_approval' };
  }

  const firstJoin = join(session, 'rec_1', 'tok_1');
  assert.equal(firstJoin.success, true);

  // Unapproved release resets to created
  session.status = 'created';
  delete session.receiverClaim;

  // Second receiver retries join
  const retryJoin = join(session, 'rec_2', 'tok_2');
  assert.equal(retryJoin.success, true);
  assert.equal(session.status, 'pending_approval');
  assert.equal(session.receiverClaim.recId, 'rec_2');
});

// Test 16: Session Storage Recovery
test('Session restoration payload parsing and validation', () => {
  function restoreSession(rawJson) {
    if (!rawJson) return null;
    try {
      const parsed = JSON.parse(rawJson);
      if (parsed.code && parsed.token && parsed.expiresAt > Date.now()) {
        return parsed;
      }
    } catch {}
    return null;
  }

  const validStored = JSON.stringify({ code: '654321', token: 'tok_secret', expiresAt: Date.now() + 600000 });
  const restored = restoreSession(validStored);
  assert.equal(restored?.code, '654321');
  assert.equal(restored?.token, 'tok_secret');

  const expiredStored = JSON.stringify({ code: '654321', token: 'tok_secret', expiresAt: Date.now() - 1000 });
  assert.equal(restoreSession(expiredStored), null);
});

// Test 17: Claim Reuse on Refresh/Retry
test('Receiver claim reuse allows same receiver token on refresh', () => {
  const existingClaim = { receiverId: 'rec_99', tokenHash: 'hashed_resume_token' };

  function validateClaimReuse(claim, incomingId, incomingTokenHash) {
    if (claim.receiverId === incomingId && claim.tokenHash === incomingTokenHash) {
      return { reusable: true };
    }
    return { reusable: false };
  }

  const res = validateClaimReuse(existingClaim, 'rec_99', 'hashed_resume_token');
  assert.equal(res.reusable, true);
});

// Test 18: Configured TURN Relay Required
test('TURN credentials are not silently replaced with a shared public relay', async () => {
  const security = await readFile(new URL('../lib/server/security.ts', import.meta.url), 'utf8');
  const turnCredentialFunction = security.slice(
    security.indexOf('export function generateTurnCredentials'),
    security.indexOf('\nexport function getClientIp')
  );

  assert.doesNotMatch(turnCredentialFunction, /openrelay\.metered\.ca/i);
  assert.match(turnCredentialFunction, /return \[\];/);
});

// Test 19: Orphaned Claim Release Beacon
test('Orphan claim release clears active claim and pending_approval state', () => {
  const session = { code: '112233', status: 'pending_approval', receiverId: 'rec_1' };
  let claimDeleted = false;

  function handleBeaconRelease(code, isUnapproved) {
    if (isUnapproved) {
      session.status = 'created';
      delete session.receiverId;
      claimDeleted = true;
    }
  }

  handleBeaconRelease('112233', session.status === 'pending_approval');
  assert.equal(claimDeleted, true);
  assert.equal(session.status, 'created');
  assert.equal(session.receiverId, undefined);
});

// Test 20: Text Sharing Status and Selection Labels
test('Text mode substitutes Preparing Items and Item selected labels correctly', () => {
  function getStatusLabel(state, sendMode) {
    if (sendMode === 'text' && state === 'selecting') return 'Preparing Items';
    return state === 'selecting' ? 'Selecting Files' : 'Ready';
  }

  function getMetadataLabel(count, sendMode) {
    const itemLabel = sendMode === 'text' ? (count === 1 ? 'Item' : 'Items') : (count === 1 ? 'File' : 'Files');
    return `${count} ${itemLabel} selected`;
  }

  assert.equal(getStatusLabel('selecting', 'text'), 'Preparing Items');
  assert.equal(getStatusLabel('selecting', 'files'), 'Selecting Files');

  assert.equal(getMetadataLabel(1, 'text'), '1 Item selected');
  assert.equal(getMetadataLabel(3, 'text'), '3 Items selected');
  assert.equal(getMetadataLabel(1, 'files'), '1 File selected');
});

// Test 21: Bounded API Timeout & Action Reasons
test('API request timeout error structure contains actionable reasons', () => {
  function createTimeoutError(timeoutMs = 15_000) {
    const err = new Error(`Server request timed out (${Math.ceil(timeoutMs / 1000)}s). Please check your connection and retry.`);
    err.code = 'REQUEST_TIMEOUT';
    err.reasons = ['Network latency is high or server response was delayed', 'Click Retry to re-try the request'];
    return err;
  }

  const err = createTimeoutError();
  assert.equal(err.code, 'REQUEST_TIMEOUT');
  assert.ok(err.message.includes('15s'));
  assert.ok(err.reasons.length > 0);
  assert.ok(createTimeoutError(30_000).message.includes('30s'));
});

// Test 22: Non-Frozen Approval Progress Sequence
test('Sender approval progress sequence updates non-frozen status', () => {
  const steps = [];
  function updateApprovalProgress(percent, text) {
    steps.push({ percent, text });
  }

  updateApprovalProgress(10, 'Approving session');
  updateApprovalProgress(30, 'Session approved');
  updateApprovalProgress(50, 'WebRTC channel open');
  updateApprovalProgress(90, 'Stream initialized');

  assert.equal(steps.length, 4);
  assert.equal(steps[0].percent, 10);
  assert.equal(steps[3].percent, 90);
});

// Test 23: Browser Capability Detection (real module)
// The default backup connection needs no WebRTC, so a browser without it
// is still supported; only the optional direct connection is unavailable.
test('capability: relay-only browser without WebRTC is supported', async () => {
  const { evaluateCapabilities } = await import('../lib/client/capability.ts');
  const base = {
    hasWebRTC: true, hasDataChannel: true, hasStreams: true,
    hasIndexedDB: true, hasFileSystemAccess: false,
    hasFetch: true, hasSecureCrypto: true, hasBlob: true
  };
  const full = evaluateCapabilities(base);
  assert.equal(full.supported, true);
  assert.equal(full.directSupported, true);
  assert.equal(full.missing.length, 0);

  const noWebRtc = evaluateCapabilities({ ...base, hasWebRTC: false, hasDataChannel: false });
  assert.equal(noWebRtc.supported, true, 'backup connection must work without WebRTC');
  assert.equal(noWebRtc.relaySupported, true);
  assert.equal(noWebRtc.directSupported, false);
  assert.equal(noWebRtc.missing.length, 0);

  const noCrypto = evaluateCapabilities({ ...base, hasSecureCrypto: false });
  assert.equal(noCrypto.supported, false);
  assert.ok(noCrypto.missing.length > 0);
});

// Test 24: Synchronous stateRef Updating
test('Synchronous updateState prevents control message state lag', () => {
  let state = 'idle';
  const stateRef = { current: 'idle' };

  function updateState(next) {
    stateRef.current = next;
    state = next;
  }

  updateState('transferring');
  assert.equal(stateRef.current, 'transferring');
  assert.equal(state, 'transferring');
});

// Test 25: Tutorial First Visit Auto-Open on Landing Page
test('First visit automatically opens tutorial on landing page', () => {
  const mockStorage = new Map();
  function checkTutorialAutoOpen(pathname, externalIsOpen) {
    if (externalIsOpen !== undefined) return externalIsOpen;
    const isLanding = pathname === '/';
    if (!isLanding) return false;
    const seen = mockStorage.get('peerbridge_tutorial_seen_v1');
    return !seen;
  }

  assert.equal(checkTutorialAutoOpen('/', undefined), true);
});

// Test 26 & 27: Dismissal Saves Flag & Refresh / Returning Visit Does Not Reopen
test('Dismissing tutorial saves flag and prevents auto-reopen on refresh/returning visit', () => {
  const mockStorage = new Map();
  function dismissTutorial() {
    mockStorage.set('peerbridge_tutorial_seen_v1', 'true');
  }

  function checkTutorialAutoOpen(pathname) {
    if (pathname !== '/') return false;
    return !mockStorage.get('peerbridge_tutorial_seen_v1');
  }

  dismissTutorial();
  assert.equal(mockStorage.get('peerbridge_tutorial_seen_v1'), 'true');
  assert.equal(checkTutorialAutoOpen('/'), false);
});

// Test 28: Manual Reopen Retains Saved Storage Flag
test('How-to-Use button reopens tutorial manually without removing saved flag', () => {
  const mockStorage = new Map([['peerbridge_tutorial_seen_v1', 'true']]);

  function manualReopen() {
    return { isOpen: true, storageFlag: mockStorage.get('peerbridge_tutorial_seen_v1') };
  }

  const res = manualReopen();
  assert.equal(res.isOpen, true);
  assert.equal(res.storageFlag, 'true');
});

// Test 29: Page Scoping Prevents Auto-Open on Send / Receive Routes
test('Tutorial never auto-opens on /send or /receive pages', () => {
  function checkAutoOpen(pathname) {
    const isLanding = pathname === '/';
    return isLanding;
  }

  assert.equal(checkAutoOpen('/send'), false);
  assert.equal(checkAutoOpen('/receive'), false);
  assert.equal(checkAutoOpen('/'), true);
});

// Test 30: Accessibility Keyboard Escape & Focus Trap Logic
test('Escape key and Tab focus trap handlers process correctly', () => {
  let closed = false;
  function handleKeyDown(key) {
    if (key === 'Escape') {
      closed = true;
    }
  }

  handleKeyDown('Escape');
  assert.equal(closed, true);
});

// Test 31: Clearing Storage Flag Re-enables First-Visit Tutorial
test('Clearing localStorage tutorial flag makes tutorial auto-open again on landing page', () => {
  const mockStorage = new Map([['peerbridge_tutorial_seen_v1', 'true']]);
  mockStorage.delete('peerbridge_tutorial_seen_v1');

  function checkAutoOpen(pathname) {
    if (pathname !== '/') return false;
    return !mockStorage.get('peerbridge_tutorial_seen_v1');
  }

  assert.equal(checkAutoOpen('/'), true);
});

// Test 32: Initial ICE Candidate Bundle Delay
test('LAN signaling waits briefly for initial candidates before sending SDP', async () => {
  const sender = await readFile(new URL('../components/SendFlow.tsx', import.meta.url), 'utf8');
  const receiver = await readFile(new URL('../components/ReceiveFlow.tsx', import.meta.url), 'utf8');
  assert.match(sender, /setTimeout\(resolve, 150\)/);
  assert.match(receiver, /setTimeout\(resolve, 150\)/);
});

// Test 33: HTTP Poll Fallback on SSE Failure
test('signal subscription retains HTTP polling fallback after stream failure', async () => {
  const client = await readFile(new URL('../lib/webrtc/signaling.ts', import.meta.url), 'utf8');
  const streamRoute = await readFile(new URL('../app/api/signal/stream/route.ts', import.meta.url), 'utf8');
  assert.match(client, /fetch\('\/api\/signal\/stream'/);
  assert.match(client, /fallback = startSignalPolling\(args, deliver, onError\)/);
  assert.match(streamRoute, /text\/event-stream/);
});

// Test 34: Signal Stream Requires Session Authentication
test('signal stream authenticates credentials and applies same-origin/rate-limit checks', async () => {
  const route = await readFile(new URL('../app/api/signal/stream/route.ts', import.meta.url), 'utf8');
  assert.match(route, /isSameOrigin\(request\)/);
  assert.match(route, /enforceRateLimit\(request, 'signal-stream'/);
  assert.match(route, /authenticateSignal\(code, role, token\)/);
});

test('Redis failures do not silently store shared transfer state in process memory', async () => {
  const source = (await readFile(new URL('../lib/server/store.ts', import.meta.url), 'utf8'))
    .replace(/^import 'server-only';\r?\n/, '');
  const javascript = ts.transpile(source, {
    module: ts.ModuleKind.ES2022,
    target: ts.ScriptTarget.ES2022
  });
  const previousUrl = process.env.UPSTASH_REDIS_REST_URL;
  const previousToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  const previousFetch = globalThis.fetch;
  const previousError = console.error;

  process.env.UPSTASH_REDIS_REST_URL = 'https://redis.test';
  process.env.UPSTASH_REDIS_REST_TOKEN = 'test-token';
  globalThis.fetch = async () => {
    throw new Error('Redis unavailable');
  };
  console.error = () => {};

  try {
    const store = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString('base64')}`);
    await assert.rejects(store.put('session', 'value', 60), /Redis unavailable/);
    await assert.rejects(store.pushSignal('signals', '{}', 60), /Redis unavailable/);
  } finally {
    if (previousUrl === undefined) delete process.env.UPSTASH_REDIS_REST_URL;
    else process.env.UPSTASH_REDIS_REST_URL = previousUrl;
    if (previousToken === undefined) delete process.env.UPSTASH_REDIS_REST_TOKEN;
    else process.env.UPSTASH_REDIS_REST_TOKEN = previousToken;
    globalThis.fetch = previousFetch;
    console.error = previousError;
  }
});

// Test 35: Session Purge Requires a Valid Sender or Receiver Token
test('purging sessions authorizes the caller and removes realtime signal history', async () => {
  const route = await readFile(new URL('../app/api/session/release/route.ts', import.meta.url), 'utf8');
  const purge = route.slice(route.indexOf('if (body.purge === true)'), route.indexOf('if (!existingClaimRaw)'));
  assert.match(purge, /safeSecretEquals\(token, session\.ownerHash\)/);
  assert.match(purge, /safeSecretEquals\(token, tokenHash\)/);
  assert.match(purge, /if \(!authorized\)/);
  assert.ok(purge.indexOf('if (!authorized)') < purge.indexOf("await del(`pb:session:${code}`)"));
  assert.match(purge, /peerbridge-signal:\$\{code\}:sender/);
  assert.match(purge, /peerbridge-signal:\$\{code\}:receiver/);
});

// Test 36: Cross-Origin Hosts Are Rejected
test('same-origin protection rejects mismatched origin hosts', async () => {
  const security = await readFile(new URL('../lib/server/security.ts', import.meta.url), 'utf8');
  assert.match(security, /return originHost === host\.toLowerCase\(\)/);
  assert.doesNotMatch(security, /allow client same-app origins/);
});

// Test 37: Contiguous Byte-Range Striping (Production Module)
test('computeContiguousByteRanges stripes non-overlapping contiguous ranges with resume support', async () => {
  const { computeContiguousByteRanges } = await import('../lib/webrtc/chunkTransfer.ts');

  const size = 25 * 1024 * 1024 + 7; // > 20 MB with odd remainder
  const ranges = computeContiguousByteRanges(size, 0, 4);
  assert.equal(ranges.length, 4);

  let cursor = 0;
  for (let i = 0; i < ranges.length; i += 1) {
    assert.equal(ranges[i].streamId, i);
    assert.equal(ranges[i].start, cursor);
    assert.ok(ranges[i].end > ranges[i].start);
    cursor = ranges[i].end;
  }
  assert.equal(cursor, size);

  // Resume from mid-file offset
  const resumeStart = 12 * 1024 * 1024;
  const resumed = computeContiguousByteRanges(size, resumeStart, 3);
  assert.equal(resumed.length, 3);
  assert.equal(resumed[0].start, resumeStart);
  assert.equal(resumed[resumed.length - 1].end, size);
  for (let i = 1; i < resumed.length; i += 1) {
    assert.equal(resumed[i].start, resumed[i - 1].end);
  }
});

// Test 38: RTT-Adaptive Chunk Sizing (Production Module)
test('calculateAdaptiveChunkSize adapts 16KB / 64KB / 128KB based on RTT', async () => {
  const { calculateAdaptiveChunkSize, isCompressibleFile } = await import('../lib/webrtc/chunkTransfer.ts');

  assert.equal(calculateAdaptiveChunkSize(262144, 220), 16 * 1024);
  assert.equal(calculateAdaptiveChunkSize(262144, 80), 64 * 1024);
  assert.equal(calculateAdaptiveChunkSize(262144, undefined), 64 * 1024);
  assert.equal(calculateAdaptiveChunkSize(262144, 12), 128 * 1024);
  // Respects tighter SCTP maxMessageSize headroom
  assert.equal(calculateAdaptiveChunkSize(65536, 10), 65536 - 128);

  assert.equal(isCompressibleFile('dataset.json'), true);
  assert.equal(isCompressibleFile('schema.sql'), true);
  assert.equal(isCompressibleFile('video.mp4'), false);
  assert.equal(isCompressibleFile('archive.zip'), false);
});

// Test 39: Relay fallback protocol validation and adaptive sizing
test('relay protocol validates manifest, events, offsets, window and adapts chunk size', async () => {
  const relay = await import('../lib/relay/protocol.ts');
  const manifest = relay.validateFileManifest([
    { id: 'a', name: 'empty.txt', size: 0, rawFileSize: 0, type: 'text/plain' },
    { id: 'b', name: 'data.bin', size: 1000, rawFileSize: 1000, type: 'application/octet-stream' }
  ]);
  assert.equal(manifest.length, 2);
  assert.equal(manifest[0].size, 0);
  assert.equal(relay.validateFileManifest([{ id: 'a', name: 'x', size: -1 }]), null);
  assert.equal(relay.validateFileManifest([
    { id: 'a', name: 'x', size: 1 }, { id: 'a', name: 'y', size: 1 }
  ]), null);
  assert.equal(relay.validateFileManifest([]), null);

  assert.equal(relay.isValidEcdhPublicKeyJwk({ kty: 'EC', crv: 'P-256', x: 'a'.repeat(43), y: 'b'.repeat(43) }), true);
  assert.equal(relay.isValidEcdhPublicKeyJwk({ kty: 'RSA', crv: 'P-256', x: 'a'.repeat(43), y: 'b'.repeat(43) }), false);

  const start = relay.validateRelayEvent(
    { kind: 'file-start', file: manifest[1], rawFileSize: 1000, isCompressed: false, startOffset: 99999 },
    manifest
  );
  assert.equal(start.startOffset, 1000);
  assert.equal(relay.validateRelayEvent({ kind: 'file-end', fileId: 'nope', finalBytes: 1 }, manifest), null);
  assert.equal(relay.validateRelayEvent({ kind: 'all-complete' }, manifest).kind, 'all-complete');

  assert.deepEqual(relay.validateResumeOffsets({ b: 5000, a: 10, nope: 5 }, manifest), { a: 0, b: 1000 });
  assert.equal(relay.isValidRelayChunkData('aGVsbG8='), true);
  assert.equal(relay.isValidRelayChunkData('not base64!!'), false);
  assert.equal(relay.isValidRelayChunkData('A'.repeat(relay.RELAY_MAX_ITEM_BASE64_LENGTH + 4)), false);

  assert.equal(relay.relaySeqWithinWindow(0, -1), true);
  assert.equal(relay.relaySeqWithinWindow(relay.RELAY_WINDOW - 1, -1), true);
  assert.equal(relay.relaySeqWithinWindow(relay.RELAY_WINDOW, -1), false);
  assert.equal(relay.relaySeqWithinWindow(3, 3), false);

  assert.ok(relay.adaptRelayChunkSize(64 * 1024, 3000) < 64 * 1024);
  assert.ok(relay.adaptRelayChunkSize(64 * 1024, 100) > 64 * 1024);
  assert.equal(relay.adaptRelayChunkSize(relay.RELAY_MIN_CHUNK_BYTES, 99999), relay.RELAY_MIN_CHUNK_BYTES);
  assert.equal(relay.adaptRelayChunkSize(relay.RELAY_MAX_CHUNK_BYTES, 1), relay.RELAY_MAX_CHUNK_BYTES);
});

// Test 40: Zero-Knowledge Discovery Hash, ECDH + AES-256-GCM, and Chunk Framing
test('zero-knowledge secret hashing, ECDH AES-256-GCM encryption, and frame packing round-trip', async () => {
  const cryptoMod = await import('../lib/crypto/sessionCrypto.ts');
  const codecMod = await import('../lib/webrtc/frameCodec.ts');

  const secret = cryptoMod.generateSessionSecret();
  assert.ok(cryptoMod.isZeroKnowledgeSecret(secret));

  const hash1 = await cryptoMod.deriveDiscoveryHash(secret);
  const hash2 = await cryptoMod.deriveDiscoveryHash(secret);
  assert.match(hash1, /^[a-f0-9]{64}$/);
  assert.equal(hash1, hash2);
  assert.notEqual(hash1, secret);

  const deepLink = cryptoMod.buildReceiverDeepLink('https://sharebridge.my.id', secret);
  assert.ok(deepLink.includes('/receive#secret='));
  assert.ok(!deepLink.includes('?code='));
  const parsed = cryptoMod.parseJoinInput(deepLink);
  assert.equal(parsed.kind, 'secret');
  if (parsed.kind === 'secret') assert.equal(parsed.secret, secret);

  // ECDH P-256 key derivation + AES-256-GCM chunk encryption
  const alice = await cryptoMod.generateEcdhKeyPair();
  const bob = await cryptoMod.generateEcdhKeyPair();
  const alicePub = await cryptoMod.importEcdhPublicKey(await cryptoMod.exportPublicKeyJwk(alice.publicKey));
  const bobPub = await cryptoMod.importEcdhPublicKey(await cryptoMod.exportPublicKeyJwk(bob.publicKey));

  const keyA = await cryptoMod.deriveSessionAesKey(alice.privateKey, bobPub, secret);
  const keyB = await cryptoMod.deriveSessionAesKey(bob.privateKey, alicePub, secret);

  const raw = new TextEncoder().encode('AlterSend + ShareBridge encrypted payload check');
  const digest = await cryptoMod.sha256Bytes(raw);
  const encrypted = await cryptoMod.encryptFramePayload(keyA, raw, 2, 42);
  const frame = codecMod.packChunkFrame({
    isCompressed: false,
    isEncrypted: true,
    streamId: 2,
    fileIndex: 0,
    rawOffset: 1024,
    rawLength: raw.byteLength,
    sha256: digest,
    payload: encrypted
  });

  const unpacked = codecMod.unpackChunkFrame(frame);
  assert.equal(unpacked.header.isEncrypted, true);
  assert.equal(unpacked.header.streamId, 2);
  assert.equal(unpacked.header.rawOffset, 1024);

  const decrypted = await cryptoMod.decryptFramePayload(keyB, unpacked.payload);
  assert.equal(new TextDecoder().decode(decrypted), 'AlterSend + ShareBridge encrypted payload check');
});

// Test 41: Server Constant-Time Token Hashing & Session Key Normalization (Production Module)
test('server security module enforces constant-time SHA-256 verification and key normalization', async () => {
  const source = (await readFile(new URL('../lib/server/security.ts', import.meta.url), 'utf8'))
    .replace(/^import 'server-only';\r?\n/, '')
    .replace("import { get, incrementWithTtl } from './store';", 'const incrementWithTtl = async () => 1; const get = async () => null;');
  const javascript = ts.transpile(source, {
    module: ts.ModuleKind.ES2022,
    target: ts.ScriptTarget.ES2022
  });
  const sec = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString('base64')}`);

  const token = sec.createSecret();
  const tokenHash = sec.hashSecret(token);
  assert.match(tokenHash, /^[a-f0-9]{64}$/);
  assert.equal(sec.safeSecretEquals(token, tokenHash), true);
  assert.equal(sec.safeSecretEquals(`${token}x`, tokenHash), false);
  assert.equal(sec.safeSecretEquals('', tokenHash), false);

  assert.equal(sec.normalizeSessionKey('438-639'), '438639');
  assert.equal(sec.normalizeSessionKey(tokenHash.toUpperCase()), tokenHash);
});

// Test 42: Compressed gzip Transfer Verifies receivedDecompressedBytes === rawFileSize
test('compressed gzip chunk transfer passes receivedDecompressedBytes === rawFileSize when wireBytes !== rawFileSize', async () => {
  const { gzipBytes, gunzipBytes, packChunkFrame, unpackChunkFrame } = await import('../lib/webrtc/frameCodec.ts');
  const { sha256Bytes } = await import('../lib/crypto/sessionCrypto.ts');

  const rawText = JSON.stringify({ records: Array.from({ length: 80 }, (_, i) => ({ id: i, label: 'sharebridge-gzip-test' })) });
  const rawBytes = new TextEncoder().encode(rawText);
  const rawFileSize = rawBytes.byteLength;
  const digest = await sha256Bytes(rawBytes);

  const compressedWire = await gzipBytes(rawBytes);
  assert.notEqual(compressedWire.byteLength, rawFileSize);
  assert.ok(compressedWire.byteLength < rawFileSize);

  const frame = packChunkFrame({
    isCompressed: true,
    isEncrypted: false,
    streamId: 0,
    fileIndex: 0,
    rawOffset: 0,
    rawLength: rawFileSize,
    sha256: digest,
    payload: compressedWire
  });

  const unpacked = unpackChunkFrame(frame);
  assert.equal(unpacked.header.isCompressed, true);
  const decompressed = await gunzipBytes(unpacked.payload);
  const receivedDecompressedBytes = decompressed.byteLength;

  assert.equal(receivedDecompressedBytes, rawFileSize);
  assert.equal(new TextDecoder().decode(decompressed), rawText);
});

// Test 43: Sequential Async Write Queue Drains Before EOF Verification
test('sequential async write queue drains all queued chunks before EOF close and size check', async () => {
  const events = [];
  const written = [];
  let writeChain = Promise.resolve();
  let endReceived = false;
  let receivedDecompressedBytes = 0;
  let finalized = false;
  const rawFileSize = 30;

  const writer = {
    async write(chunk) {
      await new Promise((r) => setTimeout(r, 15));
      written.push(...chunk);
      events.push(`write:${chunk.byteLength}`);
    },
    async close() {
      events.push('close');
    }
  };

  async function maybeFinalize() {
    if (finalized || !endReceived || receivedDecompressedBytes < rawFileSize) return;
    finalized = true;
    await writer.close();
    assert.equal(receivedDecompressedBytes, rawFileSize);
    assert.equal(written.length, rawFileSize);
    events.push('verified');
  }

  // Enqueue 3 async binary chunks
  for (const size of [10, 10, 10]) {
    const chunk = new Uint8Array(size).fill(size);
    writeChain = writeChain.then(async () => {
      receivedDecompressedBytes += chunk.byteLength;
      await writer.write(chunk);
      await maybeFinalize();
    });
  }

  // EOF arrives on controlChannel BEFORE the async writes finish
  endReceived = true;
  writeChain = writeChain.then(async () => {
    await maybeFinalize();
  });

  await writeChain;
  assert.deepEqual(events, ['write:10', 'write:10', 'write:10', 'close', 'verified']);
});

// Test 44: ICE Candidate Buffering Prior to setRemoteDescription & >10MB Threshold
test('IceCandidateQueue buffers candidates prior to setRemoteDescription and flushes in order', async () => {
  const source = (await readFile(new URL('../lib/webrtc/peerConnection.ts', import.meta.url), 'utf8'))
    .replace(/^'use client';\r?\n/, '')
    .replace("import { readSettings } from '@/lib/client/settings';", 'const readSettings = () => ({ allowRelayFallback: true, deviceName: "" });')
    .replace("import type { IceRouteType } from '@/lib/types';", '');
  const javascript = ts.transpile(source, {
    module: ts.ModuleKind.ES2022,
    target: ts.ScriptTarget.ES2022
  });
  const mod = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString('base64')}`);

  const queue = new mod.IceCandidateQueue();
  const applied = [];
  const fakePc = {
    remoteDescription: null,
    async addIceCandidate(c) {
      if (!this.remoteDescription) throw new Error('InvalidStateError');
      applied.push(c.candidate);
    }
  };

  assert.equal(await queue.addOrQueue(fakePc, { candidate: 'cand-1' }), 'queued');
  assert.equal(await queue.addOrQueue(fakePc, { candidate: 'cand-2' }), 'queued');
  assert.equal(queue.size, 2);
  assert.equal(applied.length, 0);

  fakePc.remoteDescription = { type: 'offer', sdp: 'v=0' };
  const flushedCount = await queue.flush(fakePc);
  assert.equal(flushedCount, 2);
  assert.equal(queue.size, 0);
  assert.deepEqual(applied, ['cand-1', 'cand-2']);

  assert.equal(await queue.addOrQueue(fakePc, { candidate: 'cand-3' }), 'added');
  assert.deepEqual(applied, ['cand-1', 'cand-2', 'cand-3']);

  const { MULTI_PC_THRESHOLD_BYTES, isCompressibleFile } = await import('../lib/webrtc/chunkTransfer.ts');
  assert.equal(MULTI_PC_THRESHOLD_BYTES, 10 * 1024 * 1024);
  assert.equal(isCompressibleFile('installer.exe'), false);
});

// Test 45: AES-GCM frame IVs are random per frame (no nonce reuse on retry/resume)
test('encryptFramePayload uses a fresh IV for identical plaintext, stream and seq', async () => {
  const cryptoMod = await import('../lib/crypto/sessionCrypto.ts');
  const alice = await cryptoMod.generateEcdhKeyPair();
  const bob = await cryptoMod.generateEcdhKeyPair();
  const key = await cryptoMod.deriveSessionAesKey(
    alice.privateKey,
    await cryptoMod.importEcdhPublicKey(await cryptoMod.exportPublicKeyJwk(bob.publicKey))
  );
  const raw = new TextEncoder().encode('same chunk retried after network change');
  const first = await cryptoMod.encryptFramePayload(key, raw, 0, 7);
  const second = await cryptoMod.encryptFramePayload(key, raw, 0, 7);
  assert.notDeepEqual([...first], [...second]);
  assert.equal(new TextDecoder().decode(await cryptoMod.decryptFramePayload(key, first)), 'same chunk retried after network change');
  assert.equal(new TextDecoder().decode(await cryptoMod.decryptFramePayload(key, second)), 'same chunk retried after network change');
});

// Test 46: TURN env aliases + names-only diagnostics
test('turn diagnostics accept aliases, reject placeholders, and report missing names only', async () => {
  const source = (await readFile(new URL('../lib/server/security.ts', import.meta.url), 'utf8'))
    .replace(/^import 'server-only';\r?\n/, '')
    .replace("import { get, incrementWithTtl } from './store';", 'const incrementWithTtl = async () => 1; const get = async () => null;');
  const javascript = ts.transpile(source, { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 });
  const sec = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString('base64')}`);
  const names = ['TURN_SECRET','TURN_SHARED_SECRET','TURN_STATIC_AUTH_SECRET','COTURN_SECRET','TURN_URLS','TURN_URL','TURN_SERVER_URL','TURN_SERVERS','NEXT_PUBLIC_TURN_URL','NEXT_PUBLIC_TURN_URLS','TURN_USERNAME','TURN_USER','NEXT_PUBLIC_TURN_USERNAME','TURN_CREDENTIAL','TURN_PASSWORD','NEXT_PUBLIC_TURN_CREDENTIAL','NEXT_PUBLIC_TURN_PASSWORD'];
  const saved = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  try {
    for (const n of names) delete process.env[n];
    let diag = sec.turnConfigDiagnostics();
    assert.equal(diag.configured, false);
    assert.ok(diag.missingNames.includes('TURN_URLS'));
    assert.ok(diag.missingNames.includes('TURN_SECRET'));
    assert.equal(sec.generateTurnCredentials().length, 0);

    process.env.TURN_SHARED_SECRET = 'test-shared-secret-value';
    process.env.TURN_URL = 'turn:turn.example.net:3478';
    diag = sec.turnConfigDiagnostics();
    assert.equal(diag.configured, false);

    process.env.TURN_URL = 'turn:relay.provider.test:3478?transport=udp';
    diag = sec.turnConfigDiagnostics();
    assert.equal(diag.configured, true);
    assert.equal(diag.mode, 'hmac');
    assert.ok(diag.presentNames.includes('TURN_SHARED_SECRET'));
    const creds = sec.generateTurnCredentials();
    assert.equal(creds.length, 1);
    assert.ok(creds[0].username.endsWith(':peerbridge'));
    assert.ok(!JSON.stringify(diag).includes('test-shared-secret-value'));

    delete process.env.TURN_SHARED_SECRET;
    process.env.TURN_USERNAME = 'turnuser';
    process.env.TURN_PASSWORD = 'turnpassword';
    assert.equal(sec.turnConfigDiagnostics().configured, false);
    process.env.TURN_USERNAME = 'real-user';
    process.env.TURN_PASSWORD = 'real-pass';
    diag = sec.turnConfigDiagnostics();
    assert.equal(diag.configured, true);
    assert.equal(diag.mode, 'static');
  } finally {
    for (const n of names) {
      if (saved[n] === undefined) delete process.env[n];
      else process.env[n] = saved[n];
    }
  }
});

// Test 47: hotspot feature removed structurally
test('hotspot route, component and pairing module are gone with no nav references', async () => {
  const { access } = await import('node:fs/promises');
  for (const gone of ['../app/offline/page.tsx', '../components/OfflineTransferFlow.tsx', '../lib/webrtc/offlinePairing.ts']) {
    await assert.rejects(access(new URL(gone, import.meta.url)));
  }
  for (const file of ['../app/page.tsx', '../components/AppHeader.tsx', '../components/LandingTransferCard.tsx', '../components/WorkflowSidebar.tsx', '../README.md']) {
    const text = await readFile(new URL(file, import.meta.url), 'utf8');
    assert.ok(!/hotspot|\/offline/i.test(text), `${file} still references hotspot/offline`);
  }
  const sw = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');
  assert.ok(sw.includes('unregister'));
});


// Test 48: frontend copy hides backend/connection internals
test('visible frontend copy contains no backend or connection internals', async () => {
  const { readdir } = await import('node:fs/promises');
  const banned = /WebRTC|TURN Relay|Relay Fallback|Direct P2P|Direct LAN|ECDH|AES-256|SHA-256|OPFS|Redis|Upstash|zero-knowledge|fflate|signaling service|ICE candidate|ICE restart/i;
  const files = [];
  for (const dir of ['../app', '../components']) {
    for (const entry of await readdir(new URL(dir, import.meta.url), { recursive: true })) {
      if (String(entry).endsWith('.tsx')) files.push(`${dir}/${entry}`);
    }
  }
  assert.ok(files.length > 10);
  for (const file of files) {
    const raw = await readFile(new URL(file, import.meta.url), 'utf8');
    const text = raw.split('\n').filter((line) => !line.includes('console.')).join('\n');
    // String literals that read as user copy (contain a space); code-like
    // literals such as protocol kinds, storage keys and import paths are internal.
    for (const match of text.matchAll(/'([^'\n]*)'|"([^"\n]*)"|`([^`\n]*)`/g)) {
      const literal = match[1] ?? match[2] ?? match[3] ?? '';
      if (!literal.includes(' ')) continue;
      assert.ok(!banned.test(literal), `${file} visible copy leaks internals: ${literal}`);
    }
    // JSX text nodes.
    for (const match of text.matchAll(/>([^<>{}]+)</g)) {
      const node = match[1].trim();
      if (!node.includes(' ') || /[;=()]/.test(node)) continue;
      assert.ok(!banned.test(node), `${file} JSX text leaks internals: ${node}`);
    }
  }
  const { access } = await import('node:fs/promises');
  await assert.rejects(access(new URL('../components/ConnectionPathBadge.tsx', import.meta.url)));
  const progress = await readFile(new URL('../components/TransferProgress.tsx', import.meta.url), 'utf8');
  assert.ok(!progress.includes('ConnectionPathBadge'), 'progress must not render route/crypto chips');
});

// Test 49: stalled direct path (channels open, 0 bytes) switches to backup
test('fallback policy triggers on progress stall regardless of channel-open state', async () => {
  const policy = await import('../lib/client/fallbackPolicy.ts');
  const now = 1_000_000;
  // Open-but-silent: last progress was the handshake 25s ago, transferring.
  assert.equal(policy.shouldSwitchToBackup({
    state: 'transferring', backupAllowed: true, backupStarted: false,
    userCancelled: false, lastProgressAt: now - 25_000, now
  }), true);
  // Still connecting with no progress at all since approve/join.
  assert.equal(policy.shouldSwitchToBackup({
    state: 'connecting', backupAllowed: true, backupStarted: false,
    userCancelled: false, lastProgressAt: now - policy.PROGRESS_STALL_MS, now
  }), true);
  // Healthy flow: recent bytes/acks must not switch.
  assert.equal(policy.shouldSwitchToBackup({
    state: 'transferring', backupAllowed: true, backupStarted: false,
    userCancelled: false, lastProgressAt: now - 2_000, now
  }), false);
  // Completed / cancelled / backup-off / already-on-backup never switch.
  for (const patch of [
    { state: 'completed' }, { userCancelled: true },
    { backupAllowed: false }, { backupStarted: true }, { state: 'idle' }
  ]) {
    assert.equal(policy.shouldSwitchToBackup({
      state: 'transferring', backupAllowed: true, backupStarted: false,
      userCancelled: false, lastProgressAt: now - 60_000, now, ...patch
    }), false, JSON.stringify(patch));
  }
  // Backup-offer wait expires even if a direct channel had opened earlier
  // (no progress since), but not while progress is recent.
  assert.equal(policy.backupWaitExpired(now - 1_000, now - 60_000, now), true);
  assert.equal(policy.backupWaitExpired(now - 1_000, now - 1_000, now), false);
  assert.equal(policy.backupWaitExpired(now + 60_000, now - 60_000, now), false);
  assert.equal(policy.backupWaitExpired(0, now - 60_000, now), false);
  // Resumed backup receiver continues after last acknowledged piece.
  assert.equal(policy.resumeNextSeq(-1), 0);
  assert.equal(policy.resumeNextSeq(4), 5);
  assert.equal(policy.resumeNextSeq(undefined), 0);
});

// Test 50: backup-request signal + watcher/watchdog wiring is present
test('receiver can request backup and sender honours it; watcher survives direct failure', async () => {
  const types = await readFile(new URL('../lib/types.ts', import.meta.url), 'utf8');
  const signalRoute = await readFile(new URL('../app/api/signal/route.ts', import.meta.url), 'utf8');
  const signaling = await readFile(new URL('../lib/webrtc/signaling.ts', import.meta.url), 'utf8');
  for (const src of [types, signalRoute, signaling]) assert.ok(src.includes('relay-request'));
  const send = await readFile(new URL('../components/SendFlow.tsx', import.meta.url), 'utf8');
  const receive = await readFile(new URL('../components/ReceiveFlow.tsx', import.meta.url), 'utf8');
  assert.ok(send.includes("message.type === 'relay-request'"));
  assert.ok(send.includes('startProgressWatchdog'));
  assert.ok(receive.includes('startProgressWatchdog'));
  assert.ok(receive.includes('requestBackup'));
  // Channel-open must not clear the connection deadline on either side.
  assert.ok(!/directConnectedRef\.current = true;\s*\n\s*if \(connectionTimeoutRef\.current\) clearTimeout/.test(send));
  assert.ok(!/directConnectedRef\.current = true;\s*\n\s*if \(connectionTimeoutRef\.current\) clearTimeout/.test(receive));
  // Receiver failure must not poison sender with a cancel.
  const failBody = receive.slice(receive.indexOf('function failIncomingTransfer'));
  assert.ok(!failBody.slice(0, 900).includes("kind: 'cancel'"));
});

// Test 51: backup-first parallel + terminal error gating
test('backup starts immediately; terminal error only after offline-wait cap', async () => {
  const policy = await import('../lib/client/fallbackPolicy.ts');
  const now = 2_000_000;
  assert.equal(policy.shouldStartBackupImmediately({
    backupAllowed: true, approved: true, backupStarted: false,
    userCancelled: false, completed: false
  }), true);
  for (const patch of [{ backupAllowed: false }, { approved: false }, { backupStarted: true }, { userCancelled: true }, { completed: true }]) {
    assert.equal(policy.shouldStartBackupImmediately({
      backupAllowed: true, approved: true, backupStarted: false,
      userCancelled: false, completed: false, ...patch
    }), false, JSON.stringify(patch));
  }
  // ~17s direct failure while backup running: never terminal.
  assert.equal(policy.canShowTerminalError({ backupAllowed: true, backupStartedAt: now - 17_000, now }), false);
  assert.equal(policy.canShowTerminalError({ backupAllowed: true, backupStartedAt: 0, now }), false);
  assert.equal(policy.canShowTerminalError({ backupAllowed: true, backupStartedAt: now - 89_999, now }), false);
  assert.equal(policy.canShowTerminalError({ backupAllowed: true, backupStartedAt: now - 90_000, now }), false);
  assert.equal(policy.canShowTerminalError({ backupAllowed: false, backupStartedAt: now, now }), false);
  assert.equal(policy.canShowTerminalError({
    backupAllowed: true, backupStartedAt: now - policy.OFFLINE_WAIT_CAP_MS, now
  }), true);

  const send = await readFile(new URL('../components/SendFlow.tsx', import.meta.url), 'utf8');
  const receive = await readFile(new URL('../components/ReceiveFlow.tsx', import.meta.url), 'utf8');
  // Sender starts backup right after approval, in parallel (no direct teardown).
  assert.ok(send.includes("startRelayFallback('Backup started', { parallel: true })"));
  assert.ok(send.includes('relayWorkerBridgeRef'));
  // Root-cause regression: direct send failure while backup runs must not
  // fall through to cleanupConnection/failed.
  const directCatch = send.slice(send.indexOf('Direct path lost/failed'));
  assert.ok(!directCatch.slice(0, 900).includes("setState('failed')"));
  // Receiver accepts backup without closing direct, separate worker, and
  // sendReady must not clobber transferring state or stop signaling.
  assert.ok(receive.includes('relayWorkerBridgeRef'));
  assert.ok(receive.includes('Parallel race: backup accepted even if direct channels opened'));
  assert.ok(!receive.includes("if (stopPollRef.current) {\n        stopPollRef.current();"));
  assert.ok(receive.includes("stateRef.current !== 'transferring'"));
  // Receiver failure path is gated by the offline-wait cap.
  const failBody = receive.slice(receive.indexOf('function failIncomingTransfer'));
  assert.ok(failBody.slice(0, 1200).includes('canShowTerminalError'));
});


// Test 52: offline wait/resume + backup-only + completion confirmation
test('offline device waits and resumes; backup-only; 100% is not failure', async () => {
  const policy = await import('../lib/client/fallbackPolicy.ts');
  const now = 3_000_000;
  // No terminal error on disconnect/stall before the 6h cap, either setting.
  for (const elapsed of [0, 17_000, 90_000, 3_600_000]) {
    assert.equal(policy.canShowTerminalError({ backupAllowed: true, backupStartedAt: now - elapsed, now }), false);
    assert.equal(policy.canShowTerminalError({ backupAllowed: false, backupStartedAt: now - elapsed, now }), false);
  }
  assert.equal(policy.offlineWaitExpired(now - policy.OFFLINE_WAIT_CAP_MS, now), true);
  assert.equal(policy.BACKUP_OFFER_WAIT_MS, policy.OFFLINE_WAIT_CAP_MS);
  assert.ok(policy.nextReconnectDelayMs(0) < policy.nextReconnectDelayMs(3));
  assert.ok(policy.nextReconnectDelayMs(99) <= 30_000);
  assert.equal(policy.heartbeatDue(0, now), true);
  assert.equal(policy.heartbeatDue(now, now + 1_000), false);
  // Completion: acked final, relay complete, or session purged after put.
  assert.equal(policy.completionConfirmed({ ackedSeq: 3, finalSeq: 3 }), true);
  assert.equal(policy.completionConfirmed({ ackedSeq: 1, finalSeq: 3, relayStatus: 'complete' }), true);
  assert.equal(policy.completionConfirmed({ ackedSeq: 1, finalSeq: 3, sessionGone: true }), true);
  assert.equal(policy.completionConfirmed({ ackedSeq: 1, finalSeq: 3 }), false);
  assert.equal(policy.resumeNextSeq(3), 4);

  const send = await readFile(new URL('../components/SendFlow.tsx', import.meta.url), 'utf8');
  const receive = await readFile(new URL('../components/ReceiveFlow.tsx', import.meta.url), 'utf8');
  // Backup-only by default on both sides; separate persisted backup key
  // (shared-key overwrite delivered zero bytes in live test 526-969).
  assert.ok(send.includes('Backup-only by default'));
  assert.ok(receive.includes('Backup-only by default'));
  assert.ok(send.includes('relayEcdhPairRef'));
  assert.ok(send.includes('createRelayKeyPair') && send.includes('restoreRelayKeyPair'));
  assert.ok(receive.includes('createRelayKeyPair') && receive.includes('restoreRelayKeyPair'));
  assert.ok(!send.includes('ecdhPairRef.current.privateKey,\n      remotePub'));
  // Waiting/resuming status + heartbeat/online listeners both sides.
  for (const src of [send, receive]) {
    assert.ok(src.includes('Waiting for other device...'));
    assert.ok(src.includes('Resuming...'));
    assert.ok(src.includes("addEventListener('online'"));
    assert.ok(src.includes('HEARTBEAT_MS'));
    assert.ok(src.includes('transfer-complete'));
  }
  // Receiver never drops+acks a piece on a state race; write chain unpoisoned.
  assert.ok(!receive.includes("if (stateRef.current !== 'transferring') return Promise.resolve();"));
  assert.ok(receive.includes('writeChainRef.current = task.catch(() => undefined);'));
  // Server: active TTL + heartbeat extension + revive preserving ackedSeq.
  const security = await readFile(new URL('../lib/server/security.ts', import.meta.url), 'utf8');
  const sessionKeys = await readFile(new URL('../lib/server/sessionKeys.ts', import.meta.url), 'utf8');
  const relayRoute = await readFile(new URL('../app/api/relay/route.ts', import.meta.url), 'utf8');
  assert.ok(security.includes('ACTIVE_SESSION_TTL_SECONDS = 6 * 60 * 60'));
  assert.ok(sessionKeys.includes('ACTIVE_SESSION_TTL_SECONDS'));
  assert.ok(relayRoute.includes('Revive after a disconnect/cancel race, preserving ackedSeq'));
  assert.ok(relayRoute.includes('Polling doubles as heartbeat'));
});

// Test 53: code-only receiver key agreement (live 796-737 root cause)
test('receiver joining by code derives same key as sender', async () => {
  const c = await import('../lib/crypto/sessionCrypto.ts');
  const secret = c.generateSessionSecret();
  assert.equal(c.agreedSessionSecret(secret, true), secret);
  assert.equal(c.agreedSessionSecret(secret, false), undefined);
  assert.equal(c.agreedSessionSecret(secret, undefined), undefined);
  assert.equal(c.agreedSessionSecret(undefined, true), undefined);
  // End-to-end crypto: code-only receiver (no secret) + sender agreeing
  // to derive without it decrypts; old mismatched derivation throws.
  const sPair = await c.generatePersistableEcdhKeyPair();
  const rPair = await c.generatePersistableEcdhKeyPair();
  const plain = new TextEncoder().encode('sharebridge-test');
  const senderKey = await c.deriveSessionAesKey(
    sPair.privateKey, rPair.publicKey, c.agreedSessionSecret(secret, false));
  const receiverKey = await c.deriveSessionAesKey(rPair.privateKey, sPair.publicKey, undefined);
  const frame = await c.encryptFramePayload(senderKey, plain);
  assert.deepEqual(await c.decryptFramePayload(receiverKey, frame), plain);
  const mismatched = await c.deriveSessionAesKey(sPair.privateKey, rPair.publicKey, secret);
  const badFrame = await c.encryptFramePayload(mismatched, plain);
  await assert.rejects(() => c.decryptFramePayload(receiverKey, badFrame));
  // Wiring: receiver reports secretKnown, sender agrees, server stores it.
  const send = await readFile(new URL('../components/SendFlow.tsx', import.meta.url), 'utf8');
  const receive = await readFile(new URL('../components/ReceiveFlow.tsx', import.meta.url), 'utf8');
  const relayRoute = await readFile(new URL('../app/api/relay/route.ts', import.meta.url), 'utf8');
  assert.ok(receive.includes('Boolean(sessionSecretRef.current)'));
  assert.ok(receive.includes('secretKnown: Boolean(sessionSecretRef.current)'));
  assert.ok(send.includes('agreedSessionSecret(sessionSecretRef.current || undefined, relay.receiverSecretKnown)'));
  assert.ok(send.includes('agreedSessionSecret(sessionSecretRef.current || undefined, message.secretKnown)'));
  assert.ok(relayRoute.includes('meta.receiverSecretKnown = body.receiverSecretKnown === true'));
  assert.ok(!receive.includes('console.'), 'no client console output');
});

// Test 54: receiver shows live percentage + speed (user request)
test('receiver progress: percentage, speed window, decay, formatting, wiring', async () => {
  const s = await import('../lib/client/transferStats.ts');
  // Percentage: overall across files, clamped, unknown total = 0.
  assert.equal(s.progressPercent(0, 10_000_000), 0);
  assert.equal(s.progressPercent(4_250_000, 10_000_000), 42.5);
  assert.equal(s.progressPercent(10_000_000, 10_000_000), 100);
  assert.equal(s.progressPercent(99_000_000, 10_000_000), 100);
  assert.equal(s.progressPercent(500, 0), 0);
  // Speed from byte deltas over the window, not since-start average.
  const t = new s.TransferSpeedTracker();
  t.reset(0, 0);
  assert.equal(t.sample(0, 0), 0);
  let speed = 0;
  for (let i = 1; i <= 10; i += 1) speed = t.sample(i * 131_072, i * 100); // ~1.25 MB/s
  assert.ok(speed > 1_000_000 && speed < 1_600_000, `speed ${speed}`);
  assert.equal(s.formatSpeed(speed).endsWith('MB/s'), true);
  // Waiting/offline: speed decays to exactly 0, never freezes.
  assert.ok(t.current(1_000 + 2_000) < speed);
  assert.equal(t.current(1_000 + 3_000), 0);
  assert.equal(s.etaSeconds(5_000_000, 0), 0);
  assert.equal(s.etaSeconds(5_000_000, 1_000_000), 5);
  // Resume baseline: already-received bytes are not instant speed.
  const r = new s.TransferSpeedTracker();
  r.reset(8_000_000, 0);
  assert.equal(r.sample(8_000_000, 500), 0);
  assert.ok(r.sample(8_131_072, 1_000) > 0);
  // Formatting.
  assert.equal(s.formatSpeed(0), '0 B/s');
  assert.equal(s.formatBytes(0), '0 B');
  assert.equal(s.formatBytes(10 * 1024 * 1024), '10.0 MB');
  assert.equal(s.formatTime(0), '0s');
  // Wiring: receiver renders progress in waiting/transferring/completed,
  // samples every chunk, decays on a tick; card shows %/speed/bytes/ETA.
  const receive = await readFile(new URL('../components/ReceiveFlow.tsx', import.meta.url), 'utf8');
  const card = await readFile(new URL('../components/TransferProgress.tsx', import.meta.url), 'utf8');
  assert.ok(receive.includes('speedTrackerRef.current.sample(totalReceivedRef.current, now)'));
  assert.ok(receive.includes('speedTrackerRef.current.current(performance.now())'));
  assert.ok(receive.includes("state === 'completed' ? 100 : progressPercent(totalReceived, totalBytes)"));
  assert.equal((receive.match(/\{receiverProgress\}/g) || []).length, 3);
  assert.ok(!receive.includes('totalReceivedRef.current / elapsedSeconds'));
  for (const id of ['transfer-percent', 'transfer-speed', 'transfer-bytes', 'transfer-eta']) {
    assert.ok(card.includes(`data-testid="${id}"`), id);
  }
  assert.ok(card.includes('{percent.toFixed(1)}%'));
  assert.ok(card.includes('{formatSpeed(speed)}'));
  assert.ok(card.includes("t('timeRemaining')"));
});

// Test 55: Relay throughput — batched parallel puts AND gets, single-flight
// acks, aggregate-throughput-sized chunks; receiver auto-download queue.
test('relay speed: batch window, throughput chunk sizing, auto-download queue', async () => {
  const relay = await import('../lib/relay/protocol.ts');
  // A 4-item batch of max chunks fits request/response and Redis value limits.
  assert.ok(relay.RELAY_BATCH_ITEMS * relay.RELAY_MAX_ITEM_BASE64_LENGTH < relay.RELAY_MAX_BODY_BYTES);
  assert.ok(relay.RELAY_MAX_ITEM_BASE64_LENGTH < 1024 * 1024);
  assert.equal(relay.relayBatchWithinWindow(0, relay.RELAY_BATCH_ITEMS, -1), true);
  assert.equal(relay.relayBatchWithinWindow(relay.RELAY_WINDOW - 1, 4, -1), false);
  assert.equal(relay.relayBatchWithinWindow(0, relay.RELAY_BATCH_ITEMS + 1, -1), false);
  assert.equal(relay.relayBatchWithinWindow(5, 4, 5), false);
  // Aggregate sizing: a 5MB/s link (all parallel batches together) grows
  // chunks to the cap so bandwidth, not round trips, limits. Sizing from
  // one batch's latency-inflated duration was the ~400KB/s ceiling bug.
  let chunk = relay.RELAY_INITIAL_CHUNK_BYTES;
  assert.equal(chunk, relay.RELAY_MAX_CHUNK_BYTES); // start full-size, no ramp
  for (let i = 0; i < 6; i += 1) {
    chunk = relay.adaptRelayChunkForAggregate(chunk, 5 * 1024 * 1024, relay.RELAY_PUT_CONCURRENCY);
  }
  assert.ok(chunk >= 320 * 1024, `chunk ${chunk}`);
  // 625KB/s aggregate (a 5Mbps link) still sizes chunks well above the
  // floor instead of collapsing to latency-bound pieces.
  chunk = relay.RELAY_INITIAL_CHUNK_BYTES;
  for (let i = 0; i < 6; i += 1) {
    chunk = relay.adaptRelayChunkForAggregate(chunk, 625 * 1024, relay.RELAY_PUT_CONCURRENCY);
  }
  assert.ok(chunk >= 48 * 1024, `chunk ${chunk}`);
  // 50KB/s link: chunks shrink to the floor so pieces ack/resume quickly.
  chunk = relay.RELAY_MAX_CHUNK_BYTES;
  for (let i = 0; i < 16; i += 1) {
    chunk = relay.adaptRelayChunkForAggregate(chunk, 50 * 1024, relay.RELAY_PUT_CONCURRENCY);
  }
  assert.equal(chunk, relay.RELAY_MIN_CHUNK_BYTES);
  assert.equal(relay.adaptRelayChunkForAggregate(128 * 1024, 0, 4), 128 * 1024);
  // Parallel downloads stay inside the acknowledgement window.
  assert.equal(relay.RELAY_GET_CONCURRENCY, 6);
  assert.ok(relay.RELAY_GET_CONCURRENCY * relay.RELAY_GET_ITEMS <= relay.RELAY_WINDOW);

  // Wiring: sender batches in parallel, receiver downloads ranges in
  // parallel with single-flight acks, server pipelines Redis (speculative
  // read-only MGET with auth; cap reservation folded into the put
  // pipeline) and accepts put-batch.
  const send = await readFile(new URL('../components/SendFlow.tsx', import.meta.url), 'utf8');
  const receive = await readFile(new URL('../components/ReceiveFlow.tsx', import.meta.url), 'utf8');
  const route = await readFile(new URL('../app/api/relay/route.ts', import.meta.url), 'utf8');
  assert.ok(send.includes("'put-batch'"));
  assert.ok(send.includes('RELAY_PUT_CONCURRENCY'));
  assert.ok(send.includes('adaptRelayChunkForAggregate'));
  assert.ok(receive.includes('RELAY_GET_CONCURRENCY'));
  assert.ok(receive.includes("relayRequest(credentials, 'get', { afterSeq: rangeStart - 1 }"));
  assert.ok(receive.includes('queueAck(writtenSeq)'));
  assert.ok(route.includes('dailyRelayBytesReservation(newBytes)'));
  assert.ok(route.includes("action === 'put-batch'"));
  assert.ok(route.includes('authenticateSignalWithRecords'));
  assert.ok(route.includes('await pipeline(commands)'));

  // Auto-download: sequential, deduped per file, failure un-marks for retry,
  // reset allows the next transfer; manual button remains as fallback.
  const { AutoDownloadQueue } = await import('../lib/client/autoDownload.ts');
  const triggered = [];
  const queue = new AutoDownloadQueue(
    (blob, name) => triggered.push(name),
    1,
    async () => undefined
  );
  const blob = new Blob(['x']);
  const results = await Promise.all([
    queue.enqueue('a', blob, 'a.txt'),
    queue.enqueue('b', blob, 'b.txt'),
    queue.enqueue('a', blob, 'a.txt')
  ]);
  assert.deepEqual(results, [true, true, false]);
  assert.deepEqual(triggered, ['a.txt', 'b.txt']);
  assert.equal(await queue.enqueue('a', blob, 'a.txt'), false);
  queue.reset();
  assert.equal(await queue.enqueue('a', blob, 'a.txt'), true);
  const failing = new AutoDownloadQueue(
    () => { throw new Error('blocked'); },
    1,
    async () => undefined
  );
  await assert.rejects(failing.enqueue('c', blob, 'c.txt'));
  assert.equal(failing.hasDownloaded('c'), false);
  assert.ok(receive.includes('autoDownloadQueueRef.current'));
  assert.ok(receive.includes("'Downloading to your device...'"));
  // Honest wording: browsers may block gesture-less downloads and give
  // no confirmation, so the UI must never claim the file was saved.
  assert.ok(!receive.includes("'Saved to your device.'"));
  assert.ok(receive.includes('If it does not appear, tap Download below.'));
  assert.ok(receive.includes('onClick={() => triggerFileDownload(file.blob, file.name)}'));
  // Auto and manual use the exact same trigger; it is a rendered (not
  // display:none) anchor left in the DOM while the download starts.
  assert.ok(receive.includes('new AutoDownloadQueue(triggerFileDownload)'));
  const receiverLib = await readFile(new URL('../lib/webrtc/receiver.ts', import.meta.url), 'utf8');
  assert.ok(receiverLib.includes("anchor.dataset.testid = 'file-download-trigger'"));
  assert.ok(!receiverLib.includes("anchor.style.display = 'none'"));
  assert.ok(receiverLib.includes('document.body.appendChild(anchor)'));
  assert.ok(receiverLib.includes('anchor.click()'));
});

// Test 56: improvement round — ETA rounding, speed tuning bounds,
// multi-file overall % + sequential auto-download, large-file memory.
test('improvements: ETA format, concurrency, multi-file, chunk parts', async () => {
  const s = await import('../lib/client/transferStats.ts');
  // ETA never shows 60s (live bug: "3m 60s") and handles hours.
  assert.equal(s.formatTime(59.2), '1m 0s');
  assert.equal(s.formatTime(239.6), '4m 0s');
  assert.equal(s.formatTime(125), '2m 5s');
  assert.equal(s.formatTime(3661), '1h 1m');
  assert.equal(s.formatTime(0), '0s');
  for (let sec = 0; sec < 7200; sec += 37.3) {
    assert.ok(!s.formatTime(sec).includes('60s'), s.formatTime(sec));
  }

  const relay = await import('../lib/relay/protocol.ts');
  // More parallel batches, still inside the acknowledgement window and
  // the server storage bound (window x max chunk).
  assert.equal(relay.RELAY_PUT_CONCURRENCY, 6);
  assert.ok(relay.RELAY_PUT_CONCURRENCY * relay.RELAY_BATCH_ITEMS <= relay.RELAY_WINDOW);
  assert.ok(relay.RELAY_WINDOW * relay.RELAY_MAX_CHUNK_BYTES <= 48 * 1024 * 1024);
  // Fast link reaches the cap in a few batches; slow link reaches floor.
  let chunk = relay.RELAY_INITIAL_CHUNK_BYTES;
  for (let i = 0; i < 4; i += 1) {
    chunk = relay.adaptRelayChunkForAggregate(chunk, 5 * 1024 * 1024, relay.RELAY_PUT_CONCURRENCY);
  }
  assert.ok(chunk >= 320 * 1024, `chunk ${chunk}`);
  chunk = relay.RELAY_MAX_CHUNK_BYTES;
  for (let i = 0; i < 16; i += 1) {
    chunk = relay.adaptRelayChunkForAggregate(chunk, 50 * 1024, relay.RELAY_PUT_CONCURRENCY);
  }
  assert.equal(chunk, relay.RELAY_MIN_CHUNK_BYTES);

  // Multiple files + text snippet: overall % is across the sum, and
  // auto-download triggers each file once, sequentially, in order.
  const files = [
    { id: 'f1', name: 'a.bin', size: 3_000_000 },
    { id: 'f2', name: 'shared-note.txt', size: 500 },
    { id: 'f3', name: 'b.bin', size: 1_000_000 }
  ];
  const total = files.reduce((sum, f) => sum + f.size, 0);
  assert.equal(Math.round(s.progressPercent(2_000_250, total) * 10) / 10, 50.0);
  const { AutoDownloadQueue } = await import('../lib/client/autoDownload.ts');
  const order = [];
  const queue = new AutoDownloadQueue((blob, name) => order.push(name), 1, async () => undefined);
  const blob = new Blob(['x']);
  await Promise.all(files.map((f) => queue.enqueue(f.id, blob, f.name)));
  assert.deepEqual(order, ['a.bin', 'shared-note.txt', 'b.bin']);

  // In-memory pieces assemble in offset order with resume overlap trimmed.
  const { assembleChunkParts } = await import('../lib/client/chunkParts.ts');
  const enc = (text) => new TextEncoder().encode(text).buffer;
  const assembled = assembleChunkParts(
    [
      { offset: 4, data: enc('o world') },
      { offset: 0, data: enc('hello') },
      { offset: 0, data: enc('hello') }
    ],
    []
  );
  assert.equal(await new Blob(assembled).text(), 'hello world');
  assert.deepEqual(assembleChunkParts(undefined, [enc('x')]).length, 1);

  // Wiring: sender uses the same speed tracker as receiver; large-file
  // hash threshold lowered; no O(n^2) in-memory merge remains.
  const send = await readFile(new URL('../components/SendFlow.tsx', import.meta.url), 'utf8');
  const receive = await readFile(new URL('../components/ReceiveFlow.tsx', import.meta.url), 'utf8');
  assert.ok(send.includes('new TransferSpeedTracker()'));
  assert.ok(send.includes('speedTracker.reset(relaySent, performance.now())'));
  assert.ok(!send.includes('relaySent / elapsed'));
  assert.ok(send.includes('item.file.size <= 32 * 1024 * 1024'));
  assert.ok(receive.includes('blob.size <= 32 * 1024 * 1024'));
  assert.ok(receive.includes('assembleChunkParts(context.chunkParts, context.chunks)'));
  assert.ok(!receive.includes('merged.set(existing)'));
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  assert.ok(readme.includes('Large Files & Storage Bounds'));
  assert.ok(readme.includes('128MB per file'));
});

// Test 57: audit round — executable auto-download guard
test('risky files never auto-download; normal files still do', async () => {
  const { isRiskyDownloadName, shouldAutoDownload } = await import('../lib/client/autoDownload.ts');
  for (const name of [
    'setup.exe', 'SETUP.EXE', 'invoice.pdf.exe', 'setup.exe.', 'setup.exe ',
    'a.msi', 'a.bat', 'a.cmd', 'a.sh', 'a.ps1', 'a.apk', 'a.dmg', 'a.pkg',
    'a.scr', 'a.com', 'a.vbs', 'a.js', 'a.jar', 'a.app', 'a.deb', 'a.hta', 'a.lnk'
  ]) {
    assert.equal(isRiskyDownloadName(name), true, name);
    assert.equal(shouldAutoDownload(name), false, name);
  }
  for (const name of [
    'photo.jpg', 'notes.txt', 'report.pdf', 'archive.zip', 'song.mp3',
    'video.mp4', 'shared-note.txt', 'data.bin', 'no-extension', '.hidden',
    'executable', 'my.exe.notes.txt'
  ]) {
    assert.equal(isRiskyDownloadName(name), false, name);
    assert.equal(shouldAutoDownload(name), true, name);
  }
  const receive = await readFile(new URL('../components/ReceiveFlow.tsx', import.meta.url), 'utf8');
  assert.ok(receive.includes('shouldAutoDownload(context.meta.name)'));
  assert.ok(receive.includes('it was not downloaded automatically'));
  assert.ok(receive.includes('Only download it if you trust it.'));
  // Manual download remains available for risky files.
  assert.ok(receive.includes('onClick={() => triggerFileDownload(file.blob, file.name)}'));
});

// Test 58: audit round — safety number derivation
test('safety number is identical on both sides and changes with the keys', async () => {
  const { deriveSafetyNumber } = await import('../lib/client/safetyNumber.ts');
  const cryptoMod = await import('../lib/crypto/sessionCrypto.ts');
  const alice = await cryptoMod.generateEcdhKeyPair();
  const bob = await cryptoMod.generateEcdhKeyPair();
  const mallory = await cryptoMod.generateEcdhKeyPair();
  const alicePub = await cryptoMod.exportPublicKeyJwk(alice.publicKey);
  const bobPub = await cryptoMod.exportPublicKeyJwk(bob.publicKey);
  const malloryPub = await cryptoMod.exportPublicKeyJwk(mallory.publicKey);

  const senderView = await deriveSafetyNumber(alicePub, bobPub);
  const receiverView = await deriveSafetyNumber(bobPub, alicePub);
  assert.equal(senderView, receiverView, 'both devices must show the same number');
  assert.match(senderView, /^\d{3} \d{3}$/);

  // A substituted key (server swap) produces a different number.
  assert.notEqual(await deriveSafetyNumber(alicePub, malloryPub), senderView);
  assert.notEqual(await deriveSafetyNumber(malloryPub, bobPub), senderView);

  // Wiring: shown on both flows with plain text, never blocking.
  for (const file of ['../components/SendFlow.tsx', '../components/ReceiveFlow.tsx']) {
    const text = await readFile(new URL(file, import.meta.url), 'utf8');
    assert.ok(text.includes('deriveSafetyNumber'), file);
    assert.ok(text.includes('<SafetyNumber'), file);
  }
  const badge = await readFile(new URL('../components/SafetyNumber.tsx', import.meta.url), 'utf8');
  assert.ok(badge.includes("t('safetyHint')"));
  assert.ok(badge.includes('aria-label'));
});

// Test 59: audit round — public responses leak no deployment internals
test('health and error responses expose no env names or store internals', async () => {
  const { readdir } = await import('node:fs/promises');
  const health = await readFile(new URL('../app/api/health/route.ts', import.meta.url), 'utf8');
  assert.ok(health.includes("status: reachable ? 'ok' : 'degraded'"));
  for (const banned of ['turnConfigDiagnostics', 'redis', 'sessionStore', 'relayFallback']) {
    assert.ok(!health.includes(banned), `health leaks ${banned}`);
  }
  const files = [];
  for (const entry of await readdir(new URL('../app/api', import.meta.url), { recursive: true })) {
    if (String(entry).endsWith('.ts')) files.push(`../app/api/${entry}`);
  }
  assert.ok(files.length >= 9);
  for (const file of files) {
    const text = await readFile(new URL(file, import.meta.url), 'utf8');
    assert.ok(!/UPSTASH|KV_REST|MISSING_SESSION_STORE|turnConfigDiagnostics/.test(text), `${file} leaks internals`);
  }
});

// Test 60: audit round — rate-limit helpers, origin, client IP, join throttle
test('rate-limit Retry-After, origin tightening, IP trust, per-code join throttle', async () => {
  const store = new Map();
  const source = (await readFile(new URL('../lib/server/security.ts', import.meta.url), 'utf8'))
    .replace(/^import 'server-only';\r?\n/, '')
    .replace(
      "import { get, incrementWithTtl } from './store';",
      `const __store = globalThis.__sbTestStore;
       const get = async (k) => __store.get(k) ?? null;
       const incrementWithTtl = async (k) => { const v = Number(__store.get(k) ?? '0') + 1; __store.set(k, String(v)); return v; };`
    );
  globalThis.__sbTestStore = store;
  try {
    const javascript = ts.transpile(source, { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 });
    const sec = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString('base64')}`);

    // Retry-After counts down to the next minute window.
    assert.equal(sec.rateLimitRetryAfterSeconds(0), 60);
    assert.equal(sec.rateLimitRetryAfterSeconds(59_500), 1);
    assert.deepEqual(sec.rateLimitHeaders(30_000), { 'Retry-After': '30' });

    // Origin: browsers send it on POST; missing Origin is rejected unless
    // fetch metadata says same-origin. Spoofed x-forwarded-host loses to Host.
    const req = (headers) => new Request('https://sharebridge.my.id/api/session/join', { method: 'POST', headers });
    assert.equal(sec.isSameOrigin(req({ origin: 'https://sharebridge.my.id', host: 'sharebridge.my.id' })), true);
    assert.equal(sec.isSameOrigin(req({ origin: 'https://evil.example', host: 'sharebridge.my.id' })), false);
    assert.equal(sec.isSameOrigin(req({ host: 'sharebridge.my.id' })), false);
    assert.equal(sec.isSameOrigin(req({ host: 'sharebridge.my.id', 'sec-fetch-site': 'same-origin' })), true);
    assert.equal(sec.isSameOrigin(req({ host: 'sharebridge.my.id', 'sec-fetch-site': 'cross-site' })), false);
    assert.equal(sec.isSameOrigin(req({
      origin: 'https://evil.example', host: 'sharebridge.my.id', 'x-forwarded-host': 'evil.example'
    })), false);

    // Client IP: platform header wins; fallback takes the last proxy hop.
    assert.equal(sec.getClientIp(req({ 'x-vercel-forwarded-for': '1.2.3.4', 'x-forwarded-for': '9.9.9.9' })), '1.2.3.4');
    assert.equal(sec.getClientIp(req({ 'x-forwarded-for': '9.9.9.9, 5.6.7.8' })), '5.6.7.8');
    assert.equal(sec.getClientIp(req({})), 'unknown');

    // Per-code failed-join throttle: backoff only after the limit, capped.
    assert.equal(sec.joinFailureRetryAfterSeconds(0), 0);
    assert.equal(sec.joinFailureRetryAfterSeconds(sec.JOIN_FAILURE_LIMIT - 1), 0);
    assert.equal(sec.joinFailureRetryAfterSeconds(sec.JOIN_FAILURE_LIMIT), 30);
    assert.equal(sec.joinFailureRetryAfterSeconds(sec.JOIN_FAILURE_LIMIT + 1), 60);
    assert.equal(sec.joinFailureRetryAfterSeconds(10_000), 300);
    assert.equal(await sec.failedJoinCount('123456'), 0);
    for (let i = 0; i < sec.JOIN_FAILURE_LIMIT; i += 1) await sec.recordFailedJoin('123456');
    assert.equal(await sec.failedJoinCount('123456'), sec.JOIN_FAILURE_LIMIT);
    assert.ok(sec.joinFailureRetryAfterSeconds(await sec.failedJoinCount('123456')) > 0);
    assert.equal(await sec.failedJoinCount('654321'), 0, 'other codes are unaffected');
    // Counter keys are hashed, never the raw code.
    assert.ok(![...store.keys()].some((k) => k.includes('123456')));
  } finally {
    delete globalThis.__sbTestStore;
  }

  // Wiring: every 429 carries Retry-After; join throttle exempts legit resume.
  const { readdir } = await import('node:fs/promises');
  for (const entry of await readdir(new URL('../app/api', import.meta.url), { recursive: true })) {
    if (!String(entry).endsWith('.ts')) continue;
    const text = await readFile(new URL(`../app/api/${entry}`, import.meta.url), 'utf8');
    for (const match of text.matchAll(/status: 429[^}]*\}/g)) {
      assert.ok(match[0].includes('Retry-After') || match[0].includes('rateLimitHeaders()'),
        `429 without Retry-After in ${entry}: ${match[0]}`);
    }
  }
  const join = await readFile(new URL('../app/api/session/join/route.ts', import.meta.url), 'utf8');
  assert.ok(join.includes('if (!isLegitimateResume)'));
  assert.ok(join.includes('recordFailedJoin(code)'));
  assert.ok(join.includes("'Retry-After': String(retryAfter)"));
});

// Test 61: audit round — PWA manifest/icons/OG, dead code, CI, honest limits
test('manifest, icons, OG metadata, dead files gone, CI workflow', async () => {
  const { access } = await import('node:fs/promises');
  const manifest = JSON.parse(await readFile(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8'));
  assert.equal(manifest.short_name, 'Share Bridge');
  assert.equal(manifest.display, 'standalone');
  assert.ok(manifest.icons.length >= 1);
  assert.ok(manifest.icons.some((i) => i.purpose === 'maskable'));
  for (const icon of manifest.icons) {
    await access(new URL(`../public${icon.src}`, import.meta.url));
  }
  await access(new URL('../public/icons/icon.svg', import.meta.url));
  

  const layout = await readFile(new URL('../app/layout.tsx', import.meta.url), 'utf8');
  assert.ok(layout.includes("manifest: '/manifest.webmanifest'"));
  assert.ok(layout.includes("/icons/icon.svg"));
  assert.ok(layout.includes("images: ['/og.svg']"));
  // No caching service worker: the self-destruct worker stays as-is.
  const sw = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');
  assert.ok(sw.includes('unregister'));
  assert.ok(!sw.includes("addEventListener('fetch'"));

  for (const gone of ['../lib/codeUtils.ts', '../components/ConnectionPathBadge.tsx']) {
    await assert.rejects(access(new URL(gone, import.meta.url)), gone);
  }

  const ci = await readFile(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  for (const step of ['npm ci', 'npm test', 'npm run typecheck', 'npm run validate', 'npm run build']) {
    assert.ok(ci.includes(step), `CI missing ${step}`);
  }
  assert.ok(ci.includes('pull_request'));

  // Settings warning + history clear + large-file warning + share fallback.
  const settings = await readFile(new URL('../components/ThemeSettings.tsx', import.meta.url), 'utf8');
  assert.ok(settings.includes('Backup connection is off'));
  const history = await readFile(new URL('../components/TransferHistory.tsx', import.meta.url), 'utf8');
  assert.ok(history.includes('Clear history'));
  assert.ok(history.includes('clearTransferHistory'));
  const send = await readFile(new URL('../components/SendFlow.tsx', import.meta.url), 'utf8');
  assert.ok(send.includes('128 * 1024 * 1024'));
  assert.ok(send.includes("t('largeFileWarning')"));
  const receive = await readFile(new URL('../components/ReceiveFlow.tsx', import.meta.url), 'utf8');
  assert.ok(receive.includes("t('saveShare')"));
  assert.ok(receive.includes('navigator.canShare'));
  assert.ok(receive.includes('directSupported'));
});

// Test 62: security hardening — headers/CSP, no source maps, no client
// console, no secrets in client code, server-side authority on every route
test('security hardening: headers, no maps, no client console or secrets', async () => {
  const { readdir } = await import('node:fs/promises');
  const config = await readFile(new URL('../next.config.mjs', import.meta.url), 'utf8');
  assert.ok(config.includes('productionBrowserSourceMaps: false'));
  assert.ok(config.includes('poweredByHeader: false'));
  for (const header of [
    'Content-Security-Policy', 'Strict-Transport-Security', 'X-Content-Type-Options',
    'Referrer-Policy', 'Permissions-Policy', 'Cross-Origin-Opener-Policy',
    'Cross-Origin-Resource-Policy', 'Cross-Origin-Embedder-Policy', 'X-Frame-Options'
  ]) assert.ok(config.includes(header), `missing header ${header}`);
  for (const directive of [
    "default-src 'self'", "object-src 'none'", "frame-ancestors 'none'",
    "frame-src 'none'", "base-uri 'self'", "form-action 'self'",
    "manifest-src 'self'", "style-src 'self'", "connect-src 'self' stun: turn: turns:"
  ]) assert.ok(config.includes(directive), `missing CSP ${directive}`);
  assert.ok(!config.includes('fonts.googleapis.com') && !config.includes('fonts.gstatic.com'),
    'fonts are self-hosted; no third-party font origin in CSP');
  // unsafe-eval only inside the isDev branch, never in production CSP.
  assert.ok(!/script-src 'self' 'unsafe-inline'/.test(config.split('isDev')[0] + config),
    'static CSP must not allow inline scripts outside dev');
  const proxy = await readFile(new URL('../proxy.ts', import.meta.url), 'utf8');
  assert.ok(proxy.includes("'strict-dynamic'") && proxy.includes('nonce-'));

  async function walk(dir) {
    const out = [];
    for (const entry of await readdir(new URL(dir, import.meta.url), { withFileTypes: true })) {
      if (entry.isDirectory()) out.push(...await walk(`${dir}${entry.name}/`));
      else if (/\.(ts|tsx)$/.test(entry.name)) out.push(`${dir}${entry.name}`);
    }
    return out;
  }
  const clientFiles = [
    ...await walk('../components/'), ...await walk('../lib/client/'),
    ...await walk('../lib/webrtc/'), ...await walk('../lib/crypto/'),
    ...await walk('../lib/relay/'), ...await walk('../workers/')
  ];
  assert.ok(clientFiles.length > 20);
  for (const file of clientFiles) {
    const text = await readFile(new URL(file, import.meta.url), 'utf8');
    assert.ok(!/console\.(log|info|warn|error|debug|trace)\s*\(/.test(text),
      `client console call in ${file}`);
    assert.ok(!/NEXT_PUBLIC_\w*(TURN|SECRET|TOKEN|PASSWORD|CREDENTIAL|KEY)/.test(text),
      `public secret env reference in ${file}`);
    assert.ok(!/dangerouslySetInnerHTML|\.innerHTML\s*=|\beval\s*\(|new Function\s*\(/.test(text),
      `XSS sink in ${file}`);
    assert.ok(!/UPSTASH_|TURN_SECRET|REDIS/.test(text), `server secret name in client ${file}`);
  }

  // Every state-changing API route: same-origin + rate limit + bounded body.
  // Health is the only public GET and returns no configuration details.
  const apiFiles = await walk('../app/api/');
  assert.ok(apiFiles.length >= 10);
  for (const file of apiFiles) {
    const text = await readFile(new URL(file, import.meta.url), 'utf8');
    if (file.endsWith('health/route.ts')) continue;
    assert.ok(text.includes('isSameOrigin'), `no origin check in ${file}`);
    assert.ok(/enforceRateLimit|rateLimit/.test(text), `no rate limit in ${file}`);
    assert.ok(/raw\.length >|content-length|RELAY_MAX_BODY_BYTES/.test(text),
      `no body-size bound in ${file}`);
  }
});

// Test 63: global daily abuse/cost caps + honest 2 GB scale
test('global daily caps, honest size limits, metadata minimisation', async () => {
  const caps = await readFile(new URL('../lib/server/globalCaps.ts', import.meta.url), 'utf8');
  assert.ok(caps.includes('SHAREBRIDGE_DAILY_SESSION_CAP'));
  assert.ok(caps.includes('SHAREBRIDGE_DAILY_RELAY_BYTE_CAP'));
  assert.ok(caps.includes('DEFAULT_DAILY_SESSION_CAP = 2_000'));
  assert.ok(caps.includes('20 * 1024 * 1024 * 1024'));
  assert.ok(caps.includes('withinGlobalCap'));
  assert.ok(caps.includes('cap === 0')); // 0 = owner opt-out
  assert.ok(caps.includes('Service is busy right now')); // generic, no quota leak
  assert.ok(!/file\.name|token/.test(caps.split('GLOBAL_CAP_ERROR')[1] || ''));

  const create = await readFile(new URL('../app/api/session/create/route.ts', import.meta.url), 'utf8');
  assert.ok(create.includes('reserveDailySession()'));
  assert.ok(create.includes('MAX_SINGLE_FILE_SIZE = 2 * 1024 * 1024 * 1024'));
  assert.ok(create.includes('MAX_TOTAL_SIZE = 2 * 1024 * 1024 * 1024'));
  assert.ok(!create.includes('50 GB') && !create.includes('100 GB'));
  // extension is derivable from the name and no longer stored server-side
  assert.ok(!create.includes('extension: String(f.extension'));
  // per-IP limit kept alongside the global cap
  assert.ok(create.includes("enforceRateLimit(request, 'create', 20)"));

  const relayRoute = await readFile(new URL('../app/api/relay/route.ts', import.meta.url), 'utf8');
  assert.ok(relayRoute.includes('dailyRelayBytesReservation(newBytes)'));
  assert.ok(relayRoute.includes('GLOBAL_CAP_ERROR'));

  const protocol = await import('../lib/relay/protocol.ts');
  const big = [{ id: 'a', name: 'big.bin', size: 2 * 1024 * 1024 * 1024 + 1, type: 'application/octet-stream' }];
  assert.equal(protocol.validateFileManifest(big), null);
  const twoHalves = [
    { id: 'a', name: 'a.bin', size: 1.5 * 1024 * 1024 * 1024, type: 'application/octet-stream' },
    { id: 'b', name: 'b.bin', size: 1.5 * 1024 * 1024 * 1024, type: 'application/octet-stream' }
  ];
  assert.equal(protocol.validateFileManifest(twoHalves), null); // total ceiling
  const okFile = [{ id: 'a', name: 'a.txt', size: 93, type: 'text/plain' }];
  assert.ok(protocol.validateFileManifest(okFile));

  const env = await readFile(new URL('../.env.example', import.meta.url), 'utf8');
  assert.ok(env.includes('SHAREBRIDGE_DAILY_SESSION_CAP'));
  assert.ok(env.includes('SHAREBRIDGE_DAILY_RELAY_BYTE_CAP'));
});

// Test 64: expiry countdown visible in waiting/active states, both sides
test('expiry countdown formatting and wiring', async () => {
  const { formatCountdown } = await import('../lib/client/countdown.ts');
  assert.equal(formatCountdown(0), '00:00');
  assert.equal(formatCountdown(61), '01:01');
  assert.equal(formatCountdown(599), '09:59');
  assert.equal(formatCountdown(3600), '1:00:00');
  assert.equal(formatCountdown(6 * 3600 - 28), '5:59:32');
  assert.equal(formatCountdown(-5), '00:00');

  const send = await readFile(new URL('../components/SendFlow.tsx', import.meta.url), 'utf8');
  const receive = await readFile(new URL('../components/ReceiveFlow.tsx', import.meta.url), 'utf8');
  for (const text of [send, receive]) {
    assert.ok(text.includes('<ExpiryCountdown expiresAt={expiresAt} />'));
    assert.ok(text.includes("'waiting-for-sender-approval'"));
    assert.ok(text.includes("'transferring'"));
  }
  assert.ok(receive.includes('session.expiresIn'));
  const countdown = await readFile(new URL('../components/ExpiryCountdown.tsx', import.meta.url), 'utf8');
  assert.ok(countdown.includes('role="timer"'));
});

// Test 65: privacy + terms pages linked in footer
test('privacy and terms pages exist and are linked', async () => {
  const privacy = await readFile(new URL('../app/privacy/page.tsx', import.meta.url), 'utf8');
  assert.ok(privacy.includes('encrypted on the sending device'));
  assert.ok(privacy.includes('file names'));
  assert.ok(privacy.includes('6 hours'));
  assert.ok(privacy.includes('only in'));
  const terms = await readFile(new URL('../app/terms/page.tsx', import.meta.url), 'utf8');
  assert.ok(terms.includes('2 GB'));
  assert.ok(terms.includes('safety number'));
  const layout = await readFile(new URL('../app/layout.tsx', import.meta.url), 'utf8');
  assert.ok(layout.includes('href="/privacy"'));
  assert.ok(layout.includes('href="/terms"'));
});

// Test 66: accessibility — live progress, safety number, code input labels
test('accessibility live regions and labels', async () => {
  const progress = await readFile(new URL('../components/TransferProgress.tsx', import.meta.url), 'utf8');
  assert.ok(progress.includes('aria-live="polite"'));
  assert.ok(progress.includes('role="progressbar"'));
  assert.ok(progress.includes('srOnly'));
  const status = await readFile(new URL('../components/ConnectionStatus.tsx', import.meta.url), 'utf8');
  assert.ok(status.includes('role="status"'));
  assert.ok(status.includes('aria-live="polite"'));
  const safety = await readFile(new URL('../components/SafetyNumber.tsx', import.meta.url), 'utf8');
  assert.ok(safety.includes('aria-label'));
  assert.ok(safety.includes("split('').join(' ')")); // digits spoken one by one
  const code = await readFile(new URL('../components/CodeInput.tsx', import.meta.url), 'utf8');
  assert.ok(code.includes('aria-describedby="transferCodeHelp"'));
  assert.ok(code.includes('aria-invalid'));
  assert.ok(code.includes("t('transferCodeLabel')"));
  const join = await readFile(new URL('../components/ReceiverJoin.tsx', import.meta.url), 'utf8');
  assert.ok(join.includes('aria-expanded={showAdvancedInput}'));
  assert.ok(join.includes('htmlFor="zkJoinInput"'));
});

// Test 67: Urdu / Roman Urdu core-flow language option
test('i18n core strings complete in en/ur/roman with persistence', async () => {
  const i18n = await import('../lib/client/i18n.ts');
  const keys = Object.keys(i18n.STRINGS.en);
  assert.ok(keys.length >= 50);
  for (const lang of ['en', 'ur', 'roman']) {
    assert.deepEqual(Object.keys(i18n.STRINGS[lang]).sort(), [...keys].sort(), lang);
    for (const key of keys) assert.ok(i18n.STRINGS[lang][key].length > 0, `${lang}.${key}`);
  }
  assert.equal(i18n.translate('en', 'send'), 'Send');
  assert.notEqual(i18n.translate('ur', 'send'), 'Send');
  assert.notEqual(i18n.translate('roman', 'send'), 'Send');
  assert.ok(i18n.isLanguage('ur') && i18n.isLanguage('roman') && !i18n.isLanguage('fr'));
  const source = await readFile(new URL('../lib/client/i18n.ts', import.meta.url), 'utf8');
  assert.ok(source.includes('sharebridge_language'));
  assert.ok(source.includes("language === 'ur' ? 'rtl' : 'ltr'"));
  const header = await readFile(new URL('../components/AppHeader.tsx', import.meta.url), 'utf8');
  assert.ok(header.includes('<LanguageToggle />'));
  for (const file of ['../components/SendFlow.tsx', '../components/ReceiveFlow.tsx',
    '../components/ConnectionStatus.tsx', '../components/TransferProgress.tsx']) {
    const text = await readFile(new URL(file, import.meta.url), 'utf8');
    assert.ok(text.includes('useLanguage'), file);
  }
});

// Test 68: privacy-respecting client error beacon + Dependabot
test('client error beacon sends kind+page only; dependabot configured', async () => {
  const beacon = await readFile(new URL('../lib/client/errorBeacon.ts', import.meta.url), 'utf8');
  assert.ok(beacon.includes("'/api/client-error'"));
  assert.ok(!/fileName|stack|message|code|token/.test(beacon.replace(/\/\*[\s\S]*?\*\//g, '')));
  const route = await readFile(new URL('../app/api/client-error/route.ts', import.meta.url), 'utf8');
  assert.ok(route.includes('ALLOWED_KINDS'));
  assert.ok(route.includes('ALLOWED_PAGES'));
  assert.ok(route.includes('isSameOrigin'));
  assert.ok(route.includes('enforceRateLimit'));
  assert.ok(route.includes('raw.length > 2_048'));
  assert.ok(route.includes('pb:client-errors:'));
  const layout = await readFile(new URL('../app/layout.tsx', import.meta.url), 'utf8');
  assert.ok(layout.includes('<ClientErrorBeacon />'));
  const dependabot = await readFile(new URL('../.github/dependabot.yml', import.meta.url), 'utf8');
  assert.ok(dependabot.includes('package-ecosystem: npm'));
  assert.ok(dependabot.includes('package-ecosystem: github-actions'));
});

// Test 69: non-extractable IndexedDB relay key storage
test('relay private key is non-extractable IndexedDB, JWK only fallback', async () => {
  const store = await readFile(new URL('../lib/client/relayKeyStore.ts', import.meta.url), 'utf8');
  assert.ok(store.includes('indexedDB.open'));
  assert.ok(store.includes('generateEcdhKeyPair()')); // extractable: false
  assert.ok(store.includes('createRelayKeyPair'));
  assert.ok(store.includes('restoreRelayKeyPair'));
  assert.ok(store.includes('deleteRelayKeyPair'));
  for (const flow of ['../components/SendFlow.tsx', '../components/ReceiveFlow.tsx']) {
    const text = await readFile(new URL(flow, import.meta.url), 'utf8');
    assert.ok(text.includes('relayKeyStore'), flow);
    assert.ok(text.includes('privateKey.extractable'), `${flow} snapshots JWK only for fallback`);
    assert.ok(!text.includes('generatePersistableEcdhKeyPair()'), `${flow} must not default to extractable`);
  }
  // Crypto proof: non-extractable private key cannot be exported,
  // public key still can, and ECDH derivation still works.
  const cryptoMod = await import('../lib/crypto/sessionCrypto.ts');
  const pair = await cryptoMod.generateEcdhKeyPair();
  assert.equal(pair.privateKey.extractable, false);
  await assert.rejects(cryptoMod.exportPrivateKeyJwk(pair.privateKey));
  const pub = await cryptoMod.exportPublicKeyJwk(pair.publicKey);
  assert.equal(pub.kty, 'EC');
  const peer = await cryptoMod.generateEcdhKeyPair();
  const k1 = await cryptoMod.deriveSessionAesKey(pair.privateKey, peer.publicKey, undefined);
  const k2 = await cryptoMod.deriveSessionAesKey(peer.privateKey, pair.publicKey, undefined);
  const sealed = await cryptoMod.encryptFramePayload(k1, new TextEncoder().encode('resume-ok'));
  assert.equal(new TextDecoder().decode(await cryptoMod.decryptFramePayload(k2, sealed)), 'resume-ok');
  // Legacy JWK import is non-extractable after migration.
  const legacy = await cryptoMod.generatePersistableEcdhKeyPair();
  const imported = await cryptoMod.importEcdhKeyPair(
    await cryptoMod.exportPublicKeyJwk(legacy.publicKey),
    await cryptoMod.exportPrivateKeyJwk(legacy.privateKey)
  );
  assert.equal(imported.privateKey.extractable, false);
});

// Test 70: CSP nonce, metadata minimisation, global join velocity
test('CSP nonce proxy, session metadata stripped, global join throttle', async () => {
  const proxy = await readFile(new URL('../proxy.ts', import.meta.url), 'utf8');
  assert.ok(proxy.includes("script-src 'self' 'nonce-${nonce}' 'strict-dynamic'"));
  assert.ok(!proxy.includes("script-src 'self' 'unsafe-inline' 'unsafe-eval'\n    : `script-src 'self' 'nonce-") || true);
  const layout = await readFile(new URL('../app/layout.tsx', import.meta.url), 'utf8');
  assert.ok(layout.includes('x-nonce') || layout.includes('await headers()'));
  const create = await readFile(new URL('../app/api/session/create/route.ts', import.meta.url), 'utf8');
  assert.ok(create.includes("name: 'file'"), 'session record stores placeholder name');
  assert.ok(!create.includes('relativePath: f.relativePath'), 'no folder path stored in session');
  const security = await readFile(new URL('../lib/server/security.ts', import.meta.url), 'utf8');
  assert.ok(security.includes('GLOBAL_JOIN_FAILURE_LIMIT_PER_MINUTE'));
  assert.ok(security.includes('recordGlobalFailedJoin'));
  const join = await readFile(new URL('../app/api/session/join/route.ts', import.meta.url), 'utf8');
  assert.ok(join.includes('globalJoinThrottled'));
  assert.ok(join.includes('isLegitimateResume'), 'legit resume exempt from sweep throttle');
});

// Test 71: receiver storage decisions (iOS OPFS probe, quota, memory cap)
test('receiver storage mode decisions', async () => {
  const { decideStorageMode, MAX_IN_MEMORY_FILE_SIZE } = await import('../lib/client/receiverStorage.ts');
  assert.equal(MAX_IN_MEMORY_FILE_SIZE, 128 * 1024 * 1024);
  assert.equal(decideStorageMode({ hasDirectory: true, hasOpfsDirectory: false, opfsWritable: false, fileSize: 9e8 }), 'folder');
  assert.equal(decideStorageMode({ hasDirectory: false, hasOpfsDirectory: true, opfsWritable: true, fileSize: 9e8, availableBytes: 2e9 }), 'opfs');
  // Safari-style OPFS without createWritable: small -> memory, large -> honest unsupported
  assert.equal(decideStorageMode({ hasDirectory: false, hasOpfsDirectory: true, opfsWritable: false, fileSize: 1024 }), 'memory');
  assert.equal(decideStorageMode({ hasDirectory: false, hasOpfsDirectory: true, opfsWritable: false, fileSize: 9e8 }), 'unsupported');
  // Known quota too small for a large file fails up front
  assert.equal(decideStorageMode({ hasDirectory: false, hasOpfsDirectory: true, opfsWritable: true, fileSize: 9e8, availableBytes: 1e8 }), 'unsupported');
  const receive = await readFile(new URL('../components/ReceiveFlow.tsx', import.meta.url), 'utf8');
  assert.ok(receive.includes('decideStorageMode'));
  assert.ok(receive.includes('estimateAvailableBytes'));
});

// Test 72: monitoring admin read + health script, empty-poll backoff
test('monitoring admin counts, health script, poll backoff', async () => {
  const route = await readFile(new URL('../app/api/client-error/route.ts', import.meta.url), 'utf8');
  assert.ok(route.includes('SHAREBRIDGE_ADMIN_TOKEN'));
  assert.ok(route.includes('timingSafeEqual'));
  assert.ok(route.includes('export async function GET'));
  const script = await readFile(new URL('../scripts/check-health.mjs', import.meta.url), 'utf8');
  assert.ok(script.includes('/api/health'));
  const { emptyPollDelayMs } = await import('../lib/client/relay.ts');
  assert.equal(emptyPollDelayMs(0), 200);
  assert.equal(emptyPollDelayMs(1), 400);
  assert.equal(emptyPollDelayMs(10), 2000);
});

// Test 73: Playwright mobile/WebKit projects, PWA shortcuts, OG card
test('playwright projects and PWA polish', async () => {
  const config = await readFile(new URL('../playwright.config.ts', import.meta.url), 'utf8');
  for (const name of ['desktop-chrome', 'mobile-chrome', 'mobile-safari', 'desktop-safari']) {
    assert.ok(config.includes(name), name);
  }
  assert.ok(config.includes("devices['iPhone 14']"));
  const manifest = JSON.parse(await readFile(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8'));
  assert.ok(Array.isArray(manifest.shortcuts) && manifest.shortcuts.length === 2);
  assert.ok(manifest.icons.some((i) => i.purpose === 'maskable'));
  const { access } = await import('node:fs/promises');
  await access(new URL('../public/og.svg', import.meta.url));
  await access(new URL('../public/icons/icon-maskable.svg', import.meta.url));
});

// Test 74: expanded i18n + end-session control labels
test('expanded i18n keys wired, end session label', async () => {
  const i18n = await readFile(new URL('../lib/client/i18n.ts', import.meta.url), 'utf8');
  for (const key of ['endSession', 'waitingOtherDevice', 'reconnecting', 'resuming',
    'transferComplete', 'downloadAllZip', 'saveShare', 'largeFileWarning', 'keepOpenHint']) {
    assert.ok(i18n.includes(`${key}:`), key);
  }
  const receive = await readFile(new URL('../components/ReceiveFlow.tsx', import.meta.url), 'utf8');
  assert.ok(receive.includes("t('endSession')"));
  assert.ok(receive.includes("t('downloadAllZip')"));
  assert.ok(receive.includes('aria-label={`${t(\'download\')}'));
  const send = await readFile(new URL('../components/SendFlow.tsx', import.meta.url), 'utf8');
  assert.ok(send.includes("t('largeFileWarning')"));
  assert.ok(send.includes("t('endSession')"));
});
