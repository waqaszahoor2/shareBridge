import { access, readFile } from 'node:fs/promises';

const required = [
  'package.json', 'next.config.mjs', 'vercel.json', 'app/layout.tsx', 'app/page.tsx',
  'app/send/page.tsx', 'app/receive/page.tsx', 'app/api/session/create/route.ts',
  'app/api/session/join/route.ts', 'app/api/session/release/route.ts',
  'app/api/turn-credentials/route.ts', 'app/api/signal/route.ts', 'app/api/signal/stream/route.ts',
  'app/api/health/route.ts', 'app/api/relay/route.ts', 'lib/relay/protocol.ts',
  'lib/client/relay.ts', 'lib/server/sessionKeys.ts',
  'components/SendFlow.tsx', 'components/ReceiveFlow.tsx', 'components/FileDropzone.tsx',
  'components/FileUploader.tsx', 'components/FilePreview.tsx', 'components/FileMetadata.tsx',
  'components/CreateTransferButton.tsx', 'components/TransferCode.tsx', 'components/ReceiverJoin.tsx',
  'components/CodeInput.tsx', 'components/ConnectionStatus.tsx', 'components/TransferProgress.tsx',
  'components/ErrorMessage.tsx', 'components/ToastNotification.tsx',
  'components/SafetyNumber.tsx', 'lib/client/safetyNumber.ts',
  'app/privacy/page.tsx', 'app/terms/page.tsx', 'app/api/client-error/route.ts',
  'lib/server/globalCaps.ts', 'lib/client/i18n.ts', 'lib/client/errorBeacon.ts',
  'components/ExpiryCountdown.tsx', 'components/LanguageToggle.tsx',
  'lib/client/capability.ts', 'lib/client/relayKeyStore.ts', 'lib/client/receiverStorage.ts',
  'proxy.ts', 'scripts/check-health.mjs', 'public/og.svg', 'public/manifest.webmanifest',
  'public/icons/icon.svg', 'SECURITY.md','lib/utils/code.ts', 'lib/utils/transferCode.ts', 'lib/webrtc/peerConnection.ts',
  'lib/webrtc/signaling.ts', 'lib/webrtc/dataChannel.ts', 'lib/webrtc/sender.ts',
  'lib/webrtc/receiver.ts', 'lib/webrtc/chunkTransfer.ts', 'lib/server/security.ts',
  'lib/server/signalAuth.ts', 'lib/server/signalRealtime.ts',
  'lib/server/store.ts', 'tests/suite.test.mjs'
];

for (const file of required) await access(file);

const pkg = JSON.parse(await readFile('package.json', 'utf8'));
if (!pkg.dependencies?.next || !pkg.dependencies?.react || !pkg.dependencies?.['react-dom']) {
  throw new Error('Next.js/React dependencies are incomplete.');
}

const env = await readFile('.env.example', 'utf8');
if (/UPSTASH_REDIS_REST_TOKEN=\S{12,}/.test(env)) throw new Error('A real Redis token appears to be committed.');

const config = await readFile('next.config.mjs', 'utf8');
for (const header of ['Content-Security-Policy', 'X-Content-Type-Options', 'Referrer-Policy', 'Permissions-Policy']) {
  if (!config.includes(header)) throw new Error(`Missing security header: ${header}`);
}

const signal = await readFile('app/api/signal/route.ts', 'utf8');
for (const check of ['isSameOrigin', 'enforceRateLimit', 'authenticateSignal', '65_536']) {
  if (!signal.includes(check)) throw new Error(`Signaling security check missing: ${check}`);
}

const signalAuth = await readFile('lib/server/signalAuth.ts', 'utf8');
if (!signalAuth.includes('safeSecretEquals')) throw new Error('Signaling token comparison missing.');

console.log('Share Bridge project validation: PASS');
console.log(`Next.js ${pkg.dependencies.next} / React ${pkg.dependencies.react}`);
console.log(`${required.length} required project files verified.`);

const { access: accessPath } = await import('node:fs/promises');
for (const gone of ['app/offline/page.tsx', 'components/OfflineTransferFlow.tsx', 'lib/webrtc/offlinePairing.ts', 'lib/codeUtils.ts', 'components/ConnectionPathBadge.tsx']) {
  let exists = true;
  try { await accessPath(gone); } catch { exists = false; }
  if (exists) throw new Error(`Removed hotspot file still present: ${gone}`);
}
const relayRoute = await readFile('app/api/relay/route.ts', 'utf8');
for (const check of ['authenticateSignal', 'relaySeqWithinWindow', 'validateFileManifest']) {
  if (!relayRoute.includes(check)) throw new Error(`Relay security check missing: ${check}`);
}
console.log('Relay fallback + hotspot removal checks: PASS');
