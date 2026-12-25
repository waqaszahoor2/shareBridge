'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { safeFileName } from '@/lib/client/files';
import { readSettings } from '@/lib/client/settings';
import {
  ackPairedInvite,
  getSessionStatus,
  joinTransferSession,
  pollPairedInvites,
  releaseTransferSession,
  sendSignal,
  startSessionStatusPolling,
  startSignalSubscription
} from '@/lib/client/signaling';
import { ACK_STEP } from '@/lib/webrtc/chunkTransfer';
import { isChunkFrame } from '@/lib/webrtc/frameCodec';
import { TransferWorkerBridge } from '@/lib/webrtc/workerBridge';
import {
  buildCheckpointKey,
  deleteTransferCheckpoint,
  getTransferCheckpoint,
  saveTransferCheckpoint
} from '@/lib/webrtc/checkpointStore';
import {
  createPeerConnection,
  getIceRoute,
  IceCandidateQueue,
  isRelayDisabledErrorReasons,
  prefetchIceServers
} from '@/lib/webrtc/peerConnection';
import { sha256Hex } from '@/lib/crypto/sessionCrypto';
import { sendControl } from '@/lib/webrtc/dataChannel';
import {
  BACKUP_OFFER_WAIT_MS,
  BACKUP_REQUEST_REPEAT_MS,
  DISCONNECT_GRACE_MS,
  HEARTBEAT_MS,
  OFFLINE_WAIT_CAP_MS,
  backupWaitExpired,
  canShowTerminalError,
  nextReconnectDelayMs,
  resumeNextSeq,
  shouldSwitchToBackup
} from '@/lib/client/fallbackPolicy';
import {
  base64ToArrayBuffer,
  emptyPollDelayMs,
  relayAccept,
  relayRequest,
  relayState,
  sleep,
  withRelayRetry,
  type RelayCredentials
} from '@/lib/client/relay';
import {
  RELAY_GET_CONCURRENCY,
  RELAY_GET_ITEMS,
  type RelayEvent,
  type RelayItem,
  type RelayState
} from '@/lib/relay/protocol';
import { triggerFileDownload, validateIncomingManifest } from '@/lib/webrtc/receiver';
import { AutoDownloadQueue, isRiskyDownloadName, shouldAutoDownload } from '@/lib/client/autoDownload';
import { deriveSafetyNumber } from '@/lib/client/safetyNumber';
import { assembleChunkParts } from '@/lib/client/chunkParts';
import { checkBrowserCapabilities } from '@/lib/client/capability';
import { clearSessionSnapshot, readSessionSnapshot, writeSessionSnapshot } from '@/lib/client/sessionStorage';
import { createRelayKeyPair, deleteRelayKeyPair, restoreRelayKeyPair } from '@/lib/client/relayKeyStore';
import {
  MAX_IN_MEMORY_FILE_SIZE,
  decideStorageMode,
  estimateAvailableBytes,
  requestPersistentStorage,
  supportsOpfsDirectory
} from '@/lib/client/receiverStorage';
import { recordTransferHistory } from '@/lib/client/history';
import { useWakeLock } from '@/lib/client/useWakeLock';
import { TransferSpeedTracker, etaSeconds, progressPercent } from '@/lib/client/transferStats';
import { downloadFilesAsZip } from '@/lib/webrtc/zip';
import {
  deriveDiscoveryHash,
  deriveSessionAesKey,
  exportPrivateKeyJwk,
  exportPublicKeyJwk,
  generateEcdhKeyPair,
  importEcdhKeyPair,
  importEcdhPublicKey,
  parseJoinInput
} from '@/lib/crypto/sessionCrypto';
import {
  computePairDiscoveryHash,
  decryptPairInvite,
  getOrCreateDeviceIdentity,
  listPairedDevices,
  savePairedDevice,
  signDeviceChallenge,
  verifyDeviceChallenge,
  type LocalDeviceIdentity,
  type PairedDevice
} from '@/lib/crypto/devicePairing';
import type { FileMeta, IceRouteType, SignalMessage, TransferState } from '@/lib/types';

import ConnectionStatus from './ConnectionStatus';
import ErrorMessage from './ErrorMessage';
import FileMetadata from './FileMetadata';
import FilePreview from './FilePreview';
import { IconArrowLeft, IconCheck, IconCopy, IconDevices, IconDownload, IconFolder } from './Icons';
import ReceiverJoin from './ReceiverJoin';
import SafetyNumber from './SafetyNumber';
import ToastNotification, { ToastMessage } from './ToastNotification';
import TransferProgress from './TransferProgress';
import ExpiryCountdown from './ExpiryCountdown';
import { useLanguage } from '@/lib/client/i18n';
import WorkflowSidebar from './WorkflowSidebar';

type WriterLike = {
  write(data: ArrayBuffer): Promise<void>;
  seek?(position: number): Promise<void>;
  close(): Promise<void>;
};

type FileHandleLike = {
  createWritable(options?: { keepExistingData?: boolean }): Promise<WriterLike>;
  getFile(): Promise<Blob>;
};

type DirectoryHandleLike = {
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileHandleLike>;
  removeEntry?(name: string): Promise<void>;
};

type PreparedStorage = {
  writer: WriterLike;
  getFile: () => Promise<Blob>;
  saveDirectly: boolean;
  opfsTempName?: string;
  existingBytes: number;
  cleanup?: () => Promise<void>;
};

type ActiveFile = {
  meta: FileMeta;
  rawFileSize: number;
  isCompressed: boolean;
  storagePromise: Promise<PreparedStorage | null>;
  chunks: ArrayBuffer[];
  /** In-memory relay pieces by offset; assembled once at finalize. */
  chunkParts?: Array<{ offset: number; data: ArrayBuffer }>;
  receivedDecompressedBytes: number;
  received: number;
  maxWrittenEnd: number;
  nextAck: number;
  lastCheckpointAt: number;
  endReceived: boolean;
  expectedFinalSize: number;
  expectedSha256?: string;
  finalized: boolean;
};

type ReceivedDownload = {
  id: string;
  name: string;
  blob: Blob;
};

type IncomingPairInvite = {
  pairHash: string;
  peerDevice: PairedDevice;
  fromDeviceName: string;
  sessionSecret: string;
  files: { name: string; size: number }[];
};

const STORAGE_KEY = 'peerbridge_receiver_session';
const CHECKPOINT_INTERVAL_BYTES = 256 * 1024;

async function uniqueFileHandle(directory: DirectoryHandleLike, originalName: string) {
  const safe = safeFileName(originalName);
  const dot = safe.lastIndexOf('.');
  const base = dot > 0 ? safe.slice(0, dot) : safe;
  const ext = dot > 0 ? safe.slice(dot) : '';

  for (let index = 0; index < 1000; index += 1) {
    const candidate = index === 0 ? safe : `${base} (${index})${ext}`;
    try {
      await directory.getFileHandle(candidate, { create: false });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') {
        return directory.getFileHandle(candidate, { create: true });
      }
      throw error;
    }
  }
  throw new Error('Could not allocate a safe destination filename.');
}

export default function ReceiveFlow() {
  const { t } = useLanguage();
  const [code, setCode] = useState('');
  const [state, setState] = useState<TransferState>('idle');
  const [peerStatus, setPeerStatus] = useState('Not connected');
  const [error, setError] = useState('');
  const [errorReasons, setErrorReasons] = useState<string[]>([]);
  const [incoming, setIncoming] = useState<FileMeta[]>([]);
  const [totalReceived, setTotalReceived] = useState(0);
  const [speed, setSpeed] = useState(0);
  const [eta, setEta] = useState(0);
  const [activeFileName, setActiveFileName] = useState('');
  const [supportsDirectory, setSupportsDirectory] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [receivedTexts, setReceivedTexts] = useState<Record<string, string>>({});
  const [receivedDownloads, setReceivedDownloads] = useState<ReceivedDownload[]>([]);
  const [isZipping, setIsZipping] = useState(false);
  const [copiedFile, setCopiedFile] = useState<string | null>(null);
  const [iceRoute, setIceRoute] = useState<IceRouteType>('unknown');
  const [rttMs, setRttMs] = useState<number | undefined>(undefined);
  const [activeStreams, setActiveStreams] = useState(1);
  const [pairedInvites, setPairedInvites] = useState<IncomingPairInvite[]>([]);
  const [remotePeerDevice, setRemotePeerDevice] = useState<PairedDevice | null>(null);
  const [pairSaved, setPairSaved] = useState(false);
  const [safetyNumber, setSafetyNumber] = useState('');
  const [supportsShare, setSupportsShare] = useState(false);
  const [expiresAt, setExpiresAt] = useState(0);

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const parallelPcsRef = useRef<Record<number, { pc: RTCPeerConnection; channel: RTCDataChannel; pendingIce: RTCIceCandidateInit[] }>>({});
  const channelRef = useRef<RTCDataChannel | null>(null);
  const controlChannelRef = useRef<RTCDataChannel | null>(null);
  const workerBridgeRef = useRef<TransferWorkerBridge | null>(null);
  const localIdentityRef = useRef<LocalDeviceIdentity | null>(null);
  const stopPollRef = useRef<null | (() => void)>(null);
  const stopStatusPollRef = useRef<null | (() => void)>(null);
  const iceQueueRef = useRef<IceCandidateQueue>(new IceCandidateQueue());
  const parallelIceQueuesRef = useRef<Record<number, IceCandidateQueue>>({});
  const iceRestartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const directoryRef = useRef<DirectoryHandleLike | null>(null);
  const activeFilesMapRef = useRef<Record<string, ActiveFile>>({});
  const writeChainRef = useRef<Promise<void>>(Promise.resolve());
  const totalReceivedRef = useRef(0);
  const speedTrackerRef = useRef(new TransferSpeedTracker());
  const startedAtRef = useRef(0);
  const lastUiRef = useRef(0);
  const cancelledRef = useRef(false);
  const stateRef = useRef<TransferState>('idle');
  const incomingRef = useRef<FileMeta[]>([]);
  const totalBytesRef = useRef(0);
  const codeRef = useRef<string>('');
  const sessionIdRef = useRef<string>('');
  const sessionSecretRef = useRef<string>('');
  const receiverIdRef = useRef<string>('');
  const resumeTokenRef = useRef<string>('');
  const connectionTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const statsIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const rtcInitiatedRef = useRef(false);
  const resumeOffsetsRef = useRef<Record<string, number>>({});
  const relayStartedRef = useRef(false);
  const userCancelledRef = useRef(false);
  const relayWatcherActiveRef = useRef(false);
  const relayDeadlineRef = useRef(0);
  const completedFileIdsRef = useRef<Set<string>>(new Set());
  const directConnectedRef = useRef(false);
  // Last demonstrable progress (control message, bytes, saved file).
  // Channels opening / "Transferring" at 0 bytes is NOT progress.
  const lastProgressRef = useRef(0);
  const progressWatchdogRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const disconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastBackupRequestRef = useRef(0);
  const backupSessionRef = useRef<{ code: string; token: string } | null>(null);
  // Reused across backup re-accepts: the server rejects a different key
  // once accepted, so generating a fresh pair per attempt broke retries.
  const relayKeyPairRef = useRef<CryptoKeyPair | null>(null);
  const completedRef = useRef(false);
  const backupStartedAtRef = useRef(0);
  // Separate crypto worker for backup pieces so direct key/cleanup cannot
  // break backup decryption while both paths race.
  const relayWorkerBridgeRef = useRef<TransferWorkerBridge | null>(null);
  // Verified files auto-download one at a time (no manual click needed);
  // the manual Download button remains as fallback/re-download.
  const autoDownloadQueueRef = useRef<AutoDownloadQueue | null>(null);
  if (!autoDownloadQueueRef.current) {
    autoDownloadQueueRef.current = new AutoDownloadQueue(triggerFileDownload);
  }

  function markProgress() {
    lastProgressRef.current = Date.now();
  }

  function stopProgressWatchdog() {
    if (progressWatchdogRef.current) clearInterval(progressWatchdogRef.current);
    progressWatchdogRef.current = null;
    if (disconnectTimerRef.current) clearTimeout(disconnectTimerRef.current);
    disconnectTimerRef.current = null;
  }

  /**
   * Ask the sender to switch to the backup connection and keep the watcher
   * alive until it is accepted. Safe to call repeatedly; re-asks are
   * throttled. Never terminal by itself.
   */
  function requestBackup(session?: { code: string; token: string }) {
    const target = session || backupSessionRef.current;
    if (!target || relayStartedRef.current || userCancelledRef.current) return;
    if (!readSettings().allowRelayFallback) return;
    backupSessionRef.current = target;
    if (!backupStartedAtRef.current) backupStartedAtRef.current = Date.now();
    if (!relayDeadlineRef.current) {
      relayDeadlineRef.current = Date.now() + BACKUP_OFFER_WAIT_MS;
    }
    setPeerStatus('Reconnecting...');
    startRelayWatcher(target);
    const now = Date.now();
    if (now - lastBackupRequestRef.current >= BACKUP_REQUEST_REPEAT_MS) {
      lastBackupRequestRef.current = now;
      void sendSignal({
        code: target.code,
        role: 'receiver',
        token: target.token,
        type: 'relay-request',
        payload: { at: now }
      }).catch(() => undefined);
    }
  }

  function startProgressWatchdog(session: { code: string; token: string }) {
    stopProgressWatchdog();
    backupSessionRef.current = session;
    markProgress();
    progressWatchdogRef.current = setInterval(() => {
      if (relayStartedRef.current || userCancelledRef.current) return;
      if (stateRef.current === 'completed' || stateRef.current === 'failed') return;
      if (
        shouldSwitchToBackup({
          state: stateRef.current,
          backupAllowed: readSettings().allowRelayFallback,
          backupStarted: relayStartedRef.current,
          userCancelled: userCancelledRef.current,
          lastProgressAt: lastProgressRef.current,
          now: Date.now()
        })
      ) {
        requestBackup(session);
      }
    }, 2_000);
  }

  function scheduleBackupAfterDisconnect(session: { code: string; token: string }) {
    if (disconnectTimerRef.current || relayStartedRef.current) return;
    disconnectTimerRef.current = setTimeout(() => {
      disconnectTimerRef.current = null;
      if (!relayStartedRef.current && !userCancelledRef.current && stateRef.current !== 'completed') {
        requestBackup(session);
      }
    }, DISCONNECT_GRACE_MS);
  }

  const totalBytes = useMemo(() => incoming.reduce((sum, file) => sum + file.size, 0), [incoming]);
  const totalProgress =
    state === 'completed' ? 100 : progressPercent(totalReceived, totalBytes);
  useWakeLock(state === 'transferring');

  // Keep speed/ETA live even when no bytes are arriving: speed decays
  // to 0 while waiting for the other device instead of freezing.
  useEffect(() => {
    if (
      state !== 'joining' &&
      state !== 'waiting-for-sender-approval' &&
      state !== 'connecting' &&
      state !== 'preparing-storage' &&
      state !== 'transferring'
    ) {
      return;
    }
    const tick = () => {
      const currentSpeed = speedTrackerRef.current.current(performance.now());
      setSpeed(currentSpeed);
      setEta(
        etaSeconds(Math.max(0, totalBytesRef.current - totalReceivedRef.current), currentSpeed)
      );
    };
    tick();
    const timer = setInterval(tick, 500);
    return () => clearInterval(timer);
  }, [state]);

  function updateState(nextState: TransferState) {
    stateRef.current = nextState;
    setState(nextState);
  }

  async function handleCopyText(text: string, filename: string) {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
      } else {
        const textArea = document.createElement('textarea');
        textArea.value = text;
        textArea.style.position = 'fixed';
        textArea.style.opacity = '0';
        document.body.appendChild(textArea);
        textArea.focus();
        textArea.select();
        document.execCommand('copy');
        document.body.removeChild(textArea);
      }

      setCopiedFile(filename);
      setToast({ id: Date.now().toString(), type: 'success', text: `Copied "${filename}" to clipboard.` });
      setTimeout(() => setCopiedFile(null), 3000);
    } catch {
      setToast({ id: Date.now().toString(), type: 'error', text: 'Failed to copy text. Please select text manually.' });
    }
  }

  async function downloadReceivedZip() {
    setIsZipping(true);
    try {
      const created = await downloadFilesAsZip(receivedDownloads);
      if (created) setToast({ id: Date.now().toString(), type: 'success', text: 'ZIP archive created.' });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Could not create ZIP archive.';
      setError(message);
      setErrorReasons(['Choose a writable save location or retry with enough device storage.']);
    } finally {
      setIsZipping(false);
    }
  }

  useEffect(() => {
    prefetchIceServers();
    const settings = readSettings();
    void getOrCreateDeviceIdentity(settings.deviceName || undefined)
      .then((id) => {
        localIdentityRef.current = id;
      })
      .catch(() => undefined);
  }, []);

  // Poll paired devices inbox while idle
  useEffect(() => {
    if (state !== 'idle') return;
    let active = true;

    const checkPairedInbox = async () => {
      try {
        const identity = localIdentityRef.current || (await getOrCreateDeviceIdentity());
        localIdentityRef.current = identity;
        const peers = await listPairedDevices();
        if (!peers.length || !active) return;

        const pairMap = new Map<string, PairedDevice>();
        const hashes: string[] = [];
        for (const peer of peers) {
          const h = await computePairDiscoveryHash(identity.fingerprint, peer.fingerprint);
          pairMap.set(h, peer);
          hashes.push(h);
        }
        const res = await pollPairedInvites(hashes);
        if (!active || !res.invites?.length) return;

        const decryptedList: IncomingPairInvite[] = [];
        for (const item of res.invites) {
          const peer = pairMap.get(item.pairHash);
          if (!peer) continue;
          try {
            const payload = await decryptPairInvite(identity, peer, item.encryptedInvite);
            decryptedList.push({
              pairHash: item.pairHash,
              peerDevice: peer,
              fromDeviceName: payload.fromDeviceName || peer.deviceName,
              sessionSecret: payload.sessionSecret,
              files: payload.files || []
            });
          } catch {}
        }
        if (active) setPairedInvites(decryptedList);
      } catch {}
    };

    void checkPairedInbox();
    const timer = setInterval(() => void checkPairedInbox(), 3_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [state]);

  useEffect(() => {
    stateRef.current = state;
    codeRef.current = code;
  }, [state, code]);

  // Heartbeat + reconnect: keep session alive while waiting for the other
  // device, and resume immediately on online/visible.
  useEffect(() => {
    if (!code) return;
    const heartbeat = async () => {
      const sessionKey = sessionIdRef.current || codeRef.current;
      if (!sessionKey || !resumeTokenRef.current || completedRef.current || userCancelledRef.current) return;
      try {
        const statusResult = await getSessionStatus({ code: sessionKey, role: 'receiver', token: resumeTokenRef.current });
        // Heartbeat keeps an approved session alive for the offline wait;
        // before approval the join expiry stands.
        if (['approved', 'signaling', 'connected', 'transferring'].includes(statusResult.status || '')) {
          setExpiresAt(Date.now() + OFFLINE_WAIT_CAP_MS);
        }
      } catch {
        if (!completedRef.current && stateRef.current === 'transferring') {
          setPeerStatus('Waiting for other device...');
        }
      }
    };
    const onOnline = () => {
      void heartbeat();
      const session = backupSessionRef.current;
      if (session && !completedRef.current && !userCancelledRef.current) {
        setPeerStatus('Resuming...');
        startRelayWatcher(session);
        if (!relayStartedRef.current) requestBackup(session);
      }
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') onOnline();
    };
    const timer = setInterval(() => void heartbeat(), HEARTBEAT_MS);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);

  useEffect(() => {
    setSupportsDirectory(
      typeof window !== 'undefined' &&
        typeof (window as Window & { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function'
    );

    // The backup connection needs no WebRTC, so only a browser missing the
    // basics (secure connection support / file handling) is turned away.
    const caps = checkBrowserCapabilities();
    if (!caps.supported) {
      setError('This browser is not supported.');
      setErrorReasons([
        'This browser cannot connect safely. Please open the link in a newer browser.',
        'Please open Share Bridge in Google Chrome, Mozilla Firefox, Microsoft Edge, Safari, or Samsung Internet'
      ]);
    }
    setSupportsShare(
      typeof navigator !== 'undefined' &&
        typeof navigator.share === 'function' &&
        typeof navigator.canShare === 'function'
    );

    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        const sessionKey = sessionIdRef.current || codeRef.current;
        if (stateRef.current === 'waiting-for-sender-approval' && sessionKey && resumeTokenRef.current) {
          getSessionStatus({ code: sessionKey, role: 'receiver', token: resumeTokenRef.current })
            .then((st) => {
              if (st.status === 'approved' || st.status === 'signaling' || st.status === 'connected') {
                void initWebRTCConnection({ code: sessionKey, token: resumeTokenRef.current });
              }
            })
            .catch(() => undefined);
        }
      }
    };
    window.addEventListener('visibilitychange', handleVisibilityChange);

    // No claim release on unload: snapshot + resume token let the receiver
    // survive reload/network change; claim TTL frees the code otherwise.

    if (typeof window !== 'undefined' && caps.supported) {
      const parsed = parseJoinInput(window.location.href);
      if (parsed.kind === 'secret') {
        void connectWithCode(parsed.secret);
      } else if (parsed.kind === 'short-code') {
        void connectWithCode(parsed.shortCode);
      } else {
        try {
          const stored = readSessionSnapshot(STORAGE_KEY);
          if (stored) {
            const parsedStored = JSON.parse(stored) as {
              code: string;
              sessionId?: string;
              sessionSecret?: string;
              receiverId: string;
              resumeToken: string;
            };
            if (parsedStored.code && parsedStored.resumeToken) {
              receiverIdRef.current = parsedStored.receiverId || '';
              resumeTokenRef.current = parsedStored.resumeToken || '';
              sessionIdRef.current = parsedStored.sessionId || '';
              sessionSecretRef.current = parsedStored.sessionSecret || '';
              void connectWithCode(
                parsedStored.sessionSecret || parsedStored.code,
                parsedStored.receiverId,
                parsedStored.resumeToken
              );
            }
          }
        } catch {}
      }
    }

    return () => {
      window.removeEventListener('visibilitychange', handleVisibilityChange);
      cleanupConnection();
    };
  }, []);

  function cleanupConnection(releaseClaim = false) {
    cancelledRef.current = true;
    stopProgressWatchdog();
    if (releaseClaim) relayWatcherActiveRef.current = false;
    if (connectionTimeoutRef.current) clearTimeout(connectionTimeoutRef.current);
    connectionTimeoutRef.current = null;
    if (statsIntervalRef.current) clearInterval(statsIntervalRef.current);
    statsIntervalRef.current = null;

    stopStatusPollRef.current?.();
    stopStatusPollRef.current = null;

    const sessionKey = sessionIdRef.current || code;
    if (releaseClaim && sessionKey && resumeTokenRef.current) {
      void releaseTransferSession({
        code: sessionKey,
        receiverId: receiverIdRef.current,
        resumeToken: resumeTokenRef.current
      });
      if (typeof window !== 'undefined') {
        clearSessionSnapshot(STORAGE_KEY);
      }
    }

    stopPollRef.current?.();
    stopPollRef.current = null;
    if (iceRestartTimerRef.current) clearTimeout(iceRestartTimerRef.current);
    iceRestartTimerRef.current = null;
    iceQueueRef.current.clear();
    parallelIceQueuesRef.current = {};

    for (const entry of Object.values(parallelPcsRef.current)) {
      try { entry.channel.close(); } catch {}
      try { entry.pc.close(); } catch {}
    }
    parallelPcsRef.current = {};

    try { channelRef.current?.close(); } catch {}
    try { controlChannelRef.current?.close(); } catch {}
    try { pcRef.current?.close(); } catch {}
    if (!relayStartedRef.current) {
      workerBridgeRef.current?.dispose();
      workerBridgeRef.current = null;
    }
    channelRef.current = null;
    controlChannelRef.current = null;
    pcRef.current = null;
  }

  async function handleSignal(message: SignalMessage, session: { code: string; token: string }) {
    if (message.type === 'offer') {
      const pc = pcRef.current;
      if (!pc || pc.signalingState === 'closed') return;
      const incomingOffer = message.payload as RTCSessionDescriptionInit;
      if (pc.remoteDescription && pc.remoteDescription.sdp === incomingOffer.sdp) return;
      await pc.setRemoteDescription(incomingOffer);
      await iceQueueRef.current.flush(pc);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await new Promise((resolve) => setTimeout(resolve, 150));
      const initialAnswer = pc.localDescription;
      if (!initialAnswer) throw new Error('Could not connect. Please try again.');
      await sendSignal({
        code: session.code,
        role: 'receiver',
        token: session.token,
        type: 'answer',
        payload: initialAnswer
      });
      return;
    }

    if (message.type === 'ice') {
      const pc = pcRef.current;
      if (!pc) return;
      const candidate = message.payload as RTCIceCandidateInit;
      await iceQueueRef.current.addOrQueue(pc, candidate);
      return;
    }

    if (message.type === 'parallel-offer') {
      const payload = message.payload as { index: number; offer: RTCSessionDescriptionInit };
      const idx = payload.index;
      if (parallelPcsRef.current[idx]) return;

      const pPc = await createPeerConnection({ auth: { code: session.code, role: 'receiver', token: session.token } });
      const pChan = pPc.createDataChannel(`peerbridge-parallel-${idx}`, {
        negotiated: true,
        id: 10 + idx,
        ordered: true
      });
      pChan.binaryType = 'arraybuffer';
      parallelPcsRef.current[idx] = { pc: pPc, channel: pChan, pendingIce: [] };

      pChan.onmessage = (event) => {
        if (event.data instanceof ArrayBuffer && controlChannelRef.current) {
          void enqueueBinary(controlChannelRef.current, pChan, event.data).catch(() => undefined);
        }
      };

      pPc.onicecandidate = (event) => {
        if (!event.candidate) return;
        void sendSignal({
          code: session.code,
          role: 'receiver',
          token: session.token,
          type: 'parallel-ice',
          payload: { index: idx, candidate: event.candidate.toJSON() }
        }).catch(() => undefined);
      };

      await pPc.setRemoteDescription(payload.offer);
      for (const cand of parallelPcsRef.current[idx].pendingIce.splice(0)) {
        await pPc.addIceCandidate(cand).catch(() => undefined);
      }
      const pAnswer = await pPc.createAnswer();
      await pPc.setLocalDescription(pAnswer);
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (pPc.localDescription) {
        await sendSignal({
          code: session.code,
          role: 'receiver',
          token: session.token,
          type: 'parallel-answer',
          payload: { index: idx, answer: pPc.localDescription }
        });
      }
      setActiveStreams(1 + Object.keys(parallelPcsRef.current).length);
      return;
    }

    if (message.type === 'parallel-ice') {
      const payload = message.payload as { index: number; candidate: RTCIceCandidateInit };
      const entry = parallelPcsRef.current[payload.index];
      if (!entry) return;
      if (entry.pc.remoteDescription) await entry.pc.addIceCandidate(payload.candidate).catch(() => undefined);
      else entry.pendingIce.push(payload.candidate);
    }
  }

  async function pickCustomDirectory() {
    if (
      typeof window !== 'undefined' &&
      typeof (window as unknown as { showDirectoryPicker?: () => Promise<DirectoryHandleLike> }).showDirectoryPicker === 'function'
    ) {
      try {
        directoryRef.current = await (window as unknown as { showDirectoryPicker: () => Promise<DirectoryHandleLike> }).showDirectoryPicker();
        setToast({ id: Date.now().toString(), type: 'success', text: 'Save folder selected.' });
      } catch {}
    }
  }

  async function initWebRTCConnection(session: { code: string; token: string }) {
    if (rtcInitiatedRef.current) return;
    rtcInitiatedRef.current = true;
    userCancelledRef.current = false;
    setState('connecting');
    setPeerStatus('Connecting...');
    backupSessionRef.current = session;
    if (!backupStartedAtRef.current) backupStartedAtRef.current = Date.now();
    startRelayWatcher(session);
    startProgressWatchdog(session);
    // Backup-only by default (see sender): parallel direct/backup races
    // delivered manifest with zero bytes. Direct only if backup is off.
    if (readSettings().allowRelayFallback) {
      setPeerStatus('Waiting for other device...');
      return;
    }
    if (!checkBrowserCapabilities().directSupported) {
      // Backup connection is off and this browser cannot connect directly.
      setPeerStatus('Not connected');
      setError('This browser cannot connect directly.');
      setErrorReasons([
        'Turn on the backup connection in Settings, or open Share Bridge in a newer browser.'
      ]);
      return;
    }

    try {
      if (!workerBridgeRef.current) workerBridgeRef.current = new TransferWorkerBridge();
      const pc = await createPeerConnection({ auth: { code: session.code, role: 'receiver', token: session.token } });
      pcRef.current = pc;

      const relayAllowed = readSettings().allowRelayFallback;
      connectionTimeoutRef.current = setTimeout(() => {
        if (relayStartedRef.current || userCancelledRef.current) return;
        if (stateRef.current !== 'connecting' && stateRef.current !== 'joining' && stateRef.current !== 'transferring') return;
        if (relayAllowed) {
          // Ask the sender to switch; watcher picks the offer up. Even if
          // channels opened, silence by now means the direct path is dead.
          requestBackup(session);
        } else {
          setPeerStatus('Waiting for other device...');
        }
      }, relayAllowed ? 15_000 : 90_000);

      pc.onicecandidate = (event) => {
        if (!event.candidate) return;
        void sendSignal({
          code: session.code,
          role: 'receiver',
          token: session.token,
          type: 'ice',
          payload: event.candidate.toJSON()
        }).catch(() => {
          if (!cancelledRef.current && !completedRef.current) setPeerStatus('Connecting...');
        });
      };

      pc.oniceconnectionstatechange = () => {
        if (iceRestartTimerRef.current) {
          clearTimeout(iceRestartTimerRef.current);
          iceRestartTimerRef.current = null;
        }
        if (pc.iceConnectionState === 'disconnected') {
          setPeerStatus('Reconnecting...');
          scheduleBackupAfterDisconnect(session);
          iceRestartTimerRef.current = setTimeout(() => {
            if (pcRef.current === pc && (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed')) {
              pc.restartIce();
            }
          }, 2_000);
        } else if (pc.iceConnectionState === 'failed') {
          scheduleBackupAfterDisconnect(session);
          pc.restartIce();
        } else if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
          if (disconnectTimerRef.current) clearTimeout(disconnectTimerRef.current);
          disconnectTimerRef.current = null;
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'connected') {
          void getIceRoute(pc)
            .then((route) => {
              if (pcRef.current !== pc) return;
              setIceRoute(route);
              setPeerStatus('Connected — receiving...');
            })
            .catch(() => {
              if (pcRef.current === pc) setPeerStatus('Connected — receiving...');
            });

          statsIntervalRef.current = setInterval(() => {
            if (!pcRef.current) return;
            void pcRef.current.getStats().then((stats) => {
              for (const report of stats.values()) {
                const pair = report as RTCIceCandidatePairStats & { selected?: boolean };
                if (report.type === 'candidate-pair' && (pair.selected || pair.nominated) && typeof pair.currentRoundTripTime === 'number') {
                  setRttMs(pair.currentRoundTripTime * 1000);
                  break;
                }
              }
            }).catch(() => undefined);
          }, 2_000);
        }
        if (pc.connectionState === 'disconnected') {
          setPeerStatus('Reconnecting...');
          scheduleBackupAfterDisconnect(session);
        }
        if (pc.connectionState === 'closed') {
          requestBackup(session);
        }
        if (pc.connectionState === 'failed') {
          if (relayStartedRef.current || userCancelledRef.current || stateRef.current === 'completed') return;
          if (readSettings().allowRelayFallback) {
            requestBackup(session);
          } else {
            setPeerStatus('Waiting for other device...');
            pc.restartIce();
          }
        }
      };

      const controlChannel = pc.createDataChannel('peerbridge-control', { negotiated: true, id: 0, ordered: true });
      const dataChannel = pc.createDataChannel('peerbridge-data', { negotiated: true, id: 1, ordered: true });
      dataChannel.binaryType = 'arraybuffer';
      controlChannelRef.current = controlChannel;
      channelRef.current = dataChannel;
      configureChannel(controlChannel, dataChannel);

      stopPollRef.current = startSignalSubscription(
        { code: session.code, role: 'receiver', token: session.token },
        (message) => handleSignal(message, session),
        (pollError) => {
          if (!cancelledRef.current && !relayStartedRef.current) {
            setPeerStatus('Reconnecting...');
          }
        }
      );
    } catch (cause) {
      if (readSettings().allowRelayFallback && !completedRef.current) {
        setPeerStatus('Connecting...');
        requestBackup(session);
        return;
      }
      setPeerStatus('Waiting for other device...');
      rtcInitiatedRef.current = false;
      setTimeout(() => {
        if (!userCancelledRef.current && !completedRef.current) void initWebRTCConnection(session);
      }, 5_000);
    }
  }

  async function connectWithCode(rawJoinInput: string, existingReceiverId?: string, existingResumeToken?: string) {
    const parsed = parseJoinInput(rawJoinInput);
    if (parsed.kind === 'invalid') return;

    cleanupConnection(false);
    setError('');
    setErrorReasons([]);
    setState('joining');
    setPeerStatus('Connecting...');
    cancelledRef.current = false;
    userCancelledRef.current = false;
    relayStartedRef.current = false;
    completedRef.current = false;
    backupStartedAtRef.current = 0;
    directConnectedRef.current = false;
    relayDeadlineRef.current = 0;
    relayWatcherActiveRef.current = false;
    lastBackupRequestRef.current = 0;
    backupSessionRef.current = null;
    completedFileIdsRef.current = new Set();
    rtcInitiatedRef.current = false;
    setPairSaved(false);
    setRemotePeerDevice(null);

    try {
      let joinPayload: {
        code?: string;
        discoveryHash?: string;
        receiverId?: string;
        resumeToken?: string;
      };

      if (parsed.kind === 'secret') {
        sessionSecretRef.current = parsed.secret;
        const discoveryHash = await deriveDiscoveryHash(parsed.secret);
        joinPayload = {
          discoveryHash,
          receiverId: existingReceiverId || receiverIdRef.current,
          resumeToken: existingResumeToken || resumeTokenRef.current
        };
      } else {
        sessionSecretRef.current = '';
        setCode(parsed.shortCode);
        joinPayload = {
          code: parsed.shortCode,
          receiverId: existingReceiverId || receiverIdRef.current,
          resumeToken: existingResumeToken || resumeTokenRef.current
        };
      }

      const session = await joinTransferSession(joinPayload);
      if (session.expiresIn) setExpiresAt(Date.now() + session.expiresIn * 1000);
      const sessionKey = session.discoveryHash || session.sessionId || session.code;
      sessionIdRef.current = sessionKey;
      setCode(session.code);
      receiverIdRef.current = session.receiverId || '';
      resumeTokenRef.current = session.resumeToken || session.token || '';

      writeSessionSnapshot(
        STORAGE_KEY,
        JSON.stringify({
          code: session.code,
          sessionId: sessionKey,
          sessionSecret: sessionSecretRef.current || undefined,
          receiverId: receiverIdRef.current,
          resumeToken: resumeTokenRef.current
        })
      );

      setState('waiting-for-sender-approval');
      setPeerStatus('Waiting for sender approval');

      stopStatusPollRef.current = startSessionStatusPolling(
        { code: sessionKey, role: 'receiver', token: resumeTokenRef.current },
        (status) => {
          if ((status === 'approved' || status === 'signaling' || status === 'connected') && !rtcInitiatedRef.current) {
            stopStatusPollRef.current?.();
            stopStatusPollRef.current = null;
            void initWebRTCConnection({ code: sessionKey, token: resumeTokenRef.current });
          } else if (status === 'declined' && stateRef.current !== 'declined') {
            cleanupConnection(true);
            setState('declined');
            setPeerStatus('Sender declined transfer request');
          }
        },
        800
      );
    } catch (cause) {
      const err = cause instanceof Error ? cause : new Error('Could not connect to transfer.');
      const retryable =
        Boolean(existingResumeToken || resumeTokenRef.current) ||
        /network|timed out|server|unable to connect|fetch/i.test(err.message);
      if (retryable && !userCancelledRef.current) {
        // Sender/device may be offline: wait and rejoin the same session,
        // resuming from checkpoints/acknowledged pieces.
        if (!backupStartedAtRef.current) backupStartedAtRef.current = Date.now();
        setState('joining');
        setPeerStatus('Waiting for other device...');
        setTimeout(() => {
          if (!userCancelledRef.current && !completedRef.current) {
            void connectWithCode(rawJoinInput, existingReceiverId, existingResumeToken);
          }
        }, 5_000);
        return;
      }
      cleanupConnection(false);
      setState('failed');
      setPeerStatus('Not connected');
      setError('Could not join. Check the code and try again.');
      setErrorReasons([
        'The code may be wrong or expired (10-minute limit)',
        'Another device may have already used this code'
      ]);
    }
  }

  function relayCredentials(session: { code: string; token: string }): RelayCredentials {
    return { code: session.code, role: 'receiver', token: session.token };
  }

  /**
   * Watches for the sender's encrypted relay offer while direct WebRTC is
   * connecting and while it transfers, so a cross-network block or a
   * mid-transfer network change switches to relay instead of failing.
   */
  function startRelayWatcher(session: { code: string; token: string }) {
    if (relayWatcherActiveRef.current) return;
    if (!readSettings().allowRelayFallback) return;
    relayWatcherActiveRef.current = true;
    void (async () => {
      while (relayWatcherActiveRef.current && !userCancelledRef.current) {
        if (stateRef.current === 'completed') break;
        try {
          const result = await relayState(relayCredentials(session));
          const relay = result.relay;
          if (relay?.status === 'cancelled' && !completedRef.current) {
            // Sender may re-offer after reconnecting; keep waiting.
            setPeerStatus('Waiting for other device...');
            requestBackup(session);
          }
          if (relay && relay.status !== 'cancelled' && !relayStartedRef.current) {
            await acceptRelay(session, relay);
            break;
          }
          if (!relay && relayDeadlineRef.current && !relayStartedRef.current) {
            // Keep asking: the first request may have raced sender startup.
            requestBackup(session);
          }
          if (
            !relay &&
            backupWaitExpired(relayDeadlineRef.current, lastProgressRef.current, Date.now()) &&
            canShowTerminalError({
              backupAllowed: true,
              backupStartedAt: backupStartedAtRef.current || relayDeadlineRef.current - BACKUP_OFFER_WAIT_MS,
              now: Date.now()
            })
          ) {
            cleanupConnection(true);
            updateState('failed');
            setPeerStatus('Not connected');
            setError('The other device did not come back. Please ask for a new code.');
            setErrorReasons(['Check both devices are online, then re-enter the code']);
            break;
          }
        } catch {
          // Network change / transient server error: keep watching.
          if (!directConnectedRef.current && !relayStartedRef.current) {
            setPeerStatus('Reconnecting...');
          }
        }
        await sleep(1000);
      }
      relayWatcherActiveRef.current = false;
    })();
  }

  async function computeRelayResumeOffsets(files: FileMeta[]): Promise<Record<string, number>> {
    const offsets: Record<string, number> = {};
    const parallelUsed = Object.keys(parallelPcsRef.current).length > 0;
    for (const file of files) {
      if (completedFileIdsRef.current.has(file.id)) {
        offsets[file.id] = file.size;
        continue;
      }
      if (file.isStreamedZip || parallelUsed) {
        // Parallel streams can leave holes; restarting the file through the
        // ordered relay is the only safe resume point.
        offsets[file.id] = 0;
        continue;
      }
      const active = activeFilesMapRef.current[file.id];
      if (active) {
        offsets[file.id] = Math.min(file.size, active.maxWrittenEnd);
        continue;
      }
      offsets[file.id] = resumeOffsetsRef.current[file.id] ?? 0;
      if (supportsOriginPrivateFileSystem() && file.size > 0) {
        try {
          const checkpoint = await getTransferCheckpoint(file.name, file.size);
          if (checkpoint && checkpoint.flushedByteOffset > offsets[file.id]) {
            const storage = navigator.storage as StorageManager & {
              getDirectory: () => Promise<DirectoryHandleLike>;
            };
            const root = await storage.getDirectory();
            const handle = await root.getFileHandle(checkpoint.opfsTempName, { create: false });
            const existing = await handle.getFile();
            offsets[file.id] = Math.min(file.size, checkpoint.flushedByteOffset, existing.size);
          }
        } catch {}
      }
    }
    return offsets;
  }

  async function acceptRelay(session: { code: string; token: string }, relay: RelayState) {
    if (relayStartedRef.current || userCancelledRef.current) return;
    relayStartedRef.current = true;
    cancelledRef.current = false;
    try {
      const files = validateIncomingManifest(relay.manifest);
      incomingRef.current = files;
      totalBytesRef.current = files.reduce((sum, file) => sum + file.size, 0);
      setIncoming(files);
      if (
        !directoryRef.current &&
        files.some((file) => file.size > MAX_IN_MEMORY_FILE_SIZE) &&
        !supportsOriginPrivateFileSystem()
      ) {
        throw new Error(
          'This browser cannot save large files. Choose a save folder before joining, or use Chrome or Safari.'
        );
      }

      const resumeOffsets = await computeRelayResumeOffsets(files);
      resumeOffsetsRef.current = resumeOffsets;
      const alreadyReceived = files.reduce(
        (sum, file) => sum + Math.min(file.size, resumeOffsets[file.id] ?? 0),
        0
      );
      totalReceivedRef.current = alreadyReceived;
      setTotalReceived(alreadyReceived);
      startedAtRef.current = performance.now();
      lastUiRef.current = performance.now();
      // Baseline at resume offset: old bytes must not count as speed.
      speedTrackerRef.current.reset(alreadyReceived, performance.now());
      setSpeed(0);
      setEta(0);

      if (!relayWorkerBridgeRef.current) relayWorkerBridgeRef.current = new TransferWorkerBridge();
      if (!backupStartedAtRef.current) backupStartedAtRef.current = Date.now();
      if (!relayKeyPairRef.current) {
        // Restore the persisted backup key after reload (server rejects a
        // different key once accepted): non-extractable IndexedDB pair
        // first, legacy sessionStorage JWK migrated, else a fresh pair.
        let legacyPair: CryptoKeyPair | null = null;
        try {
          const stored = readSessionSnapshot(STORAGE_KEY);
          const parsed = stored ? JSON.parse(stored) : null;
          if (parsed?.relayPublicKey && parsed?.relayPrivateKey) {
            legacyPair = await importEcdhKeyPair(parsed.relayPublicKey, parsed.relayPrivateKey);
          }
        } catch {}
        relayKeyPairRef.current =
          (await restoreRelayKeyPair('receiver', legacyPair)) ||
          (await createRelayKeyPair('receiver'));
        try {
          const stored = readSessionSnapshot(STORAGE_KEY);
          const base = stored ? JSON.parse(stored) : {};
          writeSessionSnapshot(STORAGE_KEY, JSON.stringify({
            ...base,
            relayPublicKey: await exportPublicKeyJwk(relayKeyPairRef.current.publicKey),
            // Private bytes only for the extractable fallback pair.
            relayPrivateKey: relayKeyPairRef.current.privateKey.extractable
              ? await exportPrivateKeyJwk(relayKeyPairRef.current.privateKey)
              : undefined
          }));
        } catch {}
      }
      const receiverPair = relayKeyPairRef.current;
      const senderPub = await importEcdhPublicKey(relay.senderPublicKey);
      const aesKey = await deriveSessionAesKey(
        receiverPair.privateKey,
        senderPub,
        sessionSecretRef.current || undefined
      );
      await relayWorkerBridgeRef.current.setKey(aesKey);

      if (relay.senderIdentity?.deviceId && relay.senderIdentity.ecdsaPublicKey && relay.senderIdentity.signature) {
        const valid = await verifyDeviceChallenge(
          relay.senderIdentity.ecdsaPublicKey,
          relay.senderIdentity.signature,
          JSON.stringify(relay.senderPublicKey)
        ).catch(() => false);
        if (valid) {
          setRemotePeerDevice({
            deviceId: relay.senderIdentity.deviceId,
            deviceName: relay.senderIdentity.deviceName || 'Sender Browser',
            fingerprint: relay.senderIdentity.deviceId.slice(0, 16).toUpperCase(),
            ecdhPublicKeyJwk: relay.senderPublicKey,
            ecdsaPublicKeyJwk: relay.senderIdentity.ecdsaPublicKey,
            pairedAt: Date.now(),
            lastSeenAt: Date.now()
          });
        }
      }

      const pubJwk = await exportPublicKeyJwk(receiverPair.publicKey);
      const identity = localIdentityRef.current;
      const signature = identity
        ? await signDeviceChallenge(identity.ecdsaPrivateKey, JSON.stringify(pubJwk)).catch(() => undefined)
        : undefined;
      void deriveSafetyNumber(pubJwk, relay.senderPublicKey)
        .then(setSafetyNumber)
        .catch(() => undefined);
      const credentials = relayCredentials(session);
      await withRelayRetry(
        () =>
          relayAccept(
            credentials,
            pubJwk,
            resumeOffsets,
            {
              deviceId: identity?.deviceId,
              deviceName: identity?.deviceName,
              ecdsaPublicKey: identity?.ecdsaPublicKeyJwk,
              signature
            },
            // Code-only join has no link secret; sender must derive
            // without it or every chunk fails decryption (796-737).
            Boolean(sessionSecretRef.current)
          ),
        {
          isCancelled: () => userCancelledRef.current,
          onRetry: () => setPeerStatus('Reconnecting...')
        }
      );

      // Parallel race: backup accepted even if direct channels opened and
      // stalled. Direct keeps racing with its own worker; writes are
      // serialised by offset and duplicate coverage is not double-counted.
      // First verified completion wins and cancels the loser.
      setIceRoute('server-relay');
      if (!completedRef.current) {
        updateState('transferring');
        setPeerStatus('Connected — receiving...');
      }
      await runRelayReceive(session, resumeNextSeq(relay.ackedSeq));
    } catch (cause) {
      if (userCancelledRef.current || stateRef.current === 'completed') return;
      // Console-only diagnostic (simple UI text unchanged): a silent
      // retry loop here hid the 796-737 decrypt failure for 5 minutes.
      relayStartedRef.current = false;
      // Offline wait: restart the watcher and re-accept the same offer
      // (same key, resume from acknowledged sequence) until the cap.
      // A disconnect/offline device is never terminal before then.
      if (!relayDeadlineRef.current) {
        relayDeadlineRef.current = Date.now() + BACKUP_OFFER_WAIT_MS;
      }
      if (!canShowTerminalError({
        backupAllowed: true,
        backupStartedAt: backupStartedAtRef.current,
        now: Date.now()
      })) {
        setPeerStatus('Waiting for other device...');
        relayWatcherActiveRef.current = false;
        await sleep(nextReconnectDelayMs(2));
        if (!userCancelledRef.current && (stateRef.current as string) !== 'completed') {
          setPeerStatus('Resuming...');
          startRelayWatcher(session);
          startProgressWatchdog(session);
        }
        return;
      }
      failIncomingTransfer(
        null,
        null,
        cause instanceof Error ? cause : new Error('Relay transfer failed.')
      );
    }
  }

  async function processRelayEvent(event: RelayEvent) {
    if (event.kind === 'file-start') {
      const meta = incomingRef.current.find((file) => file.id === event.file.id);
      if (!meta) throw new Error('Sender started a file that was not in the approved transfer list.');
      setActiveFileName(meta.name);
      if (completedFileIdsRef.current.has(meta.id)) return;
      const existing = activeFilesMapRef.current[meta.id];
      if (existing && event.startOffset <= existing.maxWrittenEnd) {
        existing.endReceived = false;
        existing.finalized = false;
        return;
      }
      const storagePromise = prepareStorage(meta, event.startOffset > 0);
      activeFilesMapRef.current[meta.id] = {
        meta,
        rawFileSize: event.rawFileSize,
        isCompressed: event.isCompressed,
        storagePromise,
        chunks: [],
        receivedDecompressedBytes: event.startOffset,
        received: event.startOffset,
        maxWrittenEnd: event.startOffset,
        nextAck: event.startOffset + ACK_STEP,
        lastCheckpointAt: event.startOffset,
        endReceived: false,
        expectedFinalSize: event.rawFileSize,
        finalized: false
      };
      return;
    }
    if (event.kind === 'file-end') {
      if (completedFileIdsRef.current.has(event.fileId)) return;
      const context = activeFilesMapRef.current[event.fileId];
      if (!context) {
        // Zero-byte file may end without chunks; create its context now.
        const meta = incomingRef.current.find((file) => file.id === event.fileId);
        if (!meta) throw new Error('Sender finished a file that was not in the approved transfer list.');
        activeFilesMapRef.current[meta.id] = {
          meta,
          rawFileSize: event.finalBytes,
          isCompressed: meta.isCompressed,
          storagePromise: prepareStorage(meta, false),
          chunks: [],
          receivedDecompressedBytes: 0,
          received: 0,
          maxWrittenEnd: 0,
          nextAck: ACK_STEP,
          lastCheckpointAt: 0,
          endReceived: true,
          expectedFinalSize: event.finalBytes,
          expectedSha256: event.sha256,
          finalized: false
        };
        await writeChainRef.current;
        await maybeFinalizeFile(null, activeFilesMapRef.current[meta.id]);
        return;
      }
      context.endReceived = true;
      context.expectedFinalSize = event.finalBytes;
      if (event.sha256) context.expectedSha256 = event.sha256;
      await writeChainRef.current;
      await maybeFinalizeFile(null, context);
      if (!completedFileIdsRef.current.has(event.fileId)) {
        throw new Error(`File "${context.meta.name}" ended before all bytes arrived.`);
      }
      return;
    }
    if (event.kind === 'cancel') {
      throw new Error('Sender cancelled the transfer.');
    }
  }

  async function runRelayReceive(session: { code: string; token: string }, startSeq = 0) {
    const credentials = relayCredentials(session);
    const isCancelled = () => userCancelledRef.current;
    // Resume after the last acknowledged piece; restarting at 0 would
    // stall forever on already-deleted pieces.
    let nextSeq = startSeq;
    // Highest seq actually written; acknowledged to the server only after
    // the bytes are safely stored, never before.
    let writtenSeq = startSeq - 1;

    // Acknowledgements run on their own single-flight chain, separate from
    // downloads: parallel gets stay pure reads, meta is written by one
    // serialized stream (parallel meta writes from stale reads could
    // regress ackedSeq and stall the sender's window), and a slow ack
    // never blocks receiving. Coalesced: only the newest seq is sent.
    let lastAckSent = writtenSeq;
    let queuedAckSeq = writtenSeq;
    let ackChain: Promise<void> = Promise.resolve();
    const queueAck = (seq: number, complete = false) => {
      if (seq <= queuedAckSeq && !complete) return ackChain;
      queuedAckSeq = Math.max(queuedAckSeq, seq);
      ackChain = ackChain.then(async () => {
        if (seq <= lastAckSent && !complete) return;
        await withRelayRetry(
          () =>
            relayRequest(
              credentials,
              'ack',
              { ackedSeq: Math.max(seq, lastAckSent), ...(complete ? { complete: true } : {}) },
              30_000
            ),
          {
            isCancelled,
            onRetry: () => setPeerStatus('Network interrupted — reconnecting...')
          }
        );
        lastAckSent = Math.max(lastAckSent, seq);
      });
      // Awaited explicitly at completion; this branch only prevents an
      // unhandled rejection while downloads continue.
      ackChain.catch(() => undefined);
      return ackChain;
    };

    // Parallel ordered downloads. One get in flight was the speed ceiling:
    // each batch waited a full relay round trip (several hundred ms from
    // Pakistan to the relay) before the next could start, capping
    // receiving near 400KB/s on multi-MB/s links. Now up to
    // RELAY_GET_CONCURRENCY ranges download at once into a buffer and are
    // written strictly in sequence order; a gap (sender has not stored
    // that seq yet) simply waits and refetches its range, while later
    // ranges already buffered are kept.
    const buffered = new Map<number, RelayItem>();
    type FetchResult = { rangeStart: number; items: RelayItem[]; relay: RelayState | null };
    const inFlight = new Map<number, Promise<FetchResult>>();
    let nextFetchSeq = startSeq;
    let emptyStreak = 0;

    const startFetch = (rangeStart: number) => {
      const promise = (async (): Promise<FetchResult> => {
        const result = await withRelayRetry(
          () => relayRequest(credentials, 'get', { afterSeq: rangeStart - 1 }, 30_000),
          {
            isCancelled,
            onRetry: () => setPeerStatus('Network interrupted — reconnecting...')
          }
        );
        return {
          rangeStart,
          items: (result.items || []) as RelayItem[],
          relay: result.relay as RelayState | null
        };
      })();
      promise.catch(() => undefined);
      inFlight.set(rangeStart, promise);
    };

    for (;;) {
      if (isCancelled()) return;
      // Top up parallel downloads, at most one window of ranges ahead of
      // the write position so empty polling stays bounded.
      while (
        inFlight.size < RELAY_GET_CONCURRENCY &&
        nextFetchSeq < nextSeq + RELAY_GET_CONCURRENCY * RELAY_GET_ITEMS
      ) {
        if (!inFlight.has(nextFetchSeq)) startFetch(nextFetchSeq);
        nextFetchSeq += RELAY_GET_ITEMS;
      }

      // Write everything contiguous that has arrived, in order.
      let completed = false;
      while (buffered.has(nextSeq)) {
        if (isCancelled()) return;
        const entry = buffered.get(nextSeq) as RelayItem;
        buffered.delete(nextSeq);
        if (entry.kind === 'chunk') {
          await enqueueBinary(null, null, base64ToArrayBuffer(entry.data), true);
        } else if (entry.event.kind === 'all-complete') {
          await writeChainRef.current;
          const missing = incomingRef.current.filter(
            (file) => !completedFileIdsRef.current.has(file.id)
          );
          if (missing.length > 0) {
            throw new Error(`Transfer ended before "${missing[0].name}" was fully received.`);
          }
          completed = true;
        } else {
          await processRelayEvent(entry.event);
        }
        writtenSeq = nextSeq;
        nextSeq += 1;
        if (completed) break;
      }
      if (writtenSeq - lastAckSent >= 3) queueAck(writtenSeq);

      if (completed) {
        // Final acknowledgement is explicit and awaited so the sender can
        // complete even if no further get would carry it.
        await queueAck(writtenSeq, true);
        if (completedRef.current) return;
        completedRef.current = true;
        relayWatcherActiveRef.current = false;
        try { channelRef.current?.close(); } catch {}
        try { controlChannelRef.current?.close(); } catch {}
        try { pcRef.current?.close(); } catch {}
        recordTransferHistory('received', incomingRef.current, performance.now() - startedAtRef.current);
        setTotalReceived(totalBytesRef.current);
        setEta(0);
        setSpeed(0);
        updateState('completed');
        setPeerStatus('Transfer complete');
        clearSessionSnapshot(STORAGE_KEY);
        void deleteRelayKeyPair('receiver');
        setToast({ id: Date.now().toString(), type: 'success', text: 'All files received.' });
        // Confirm to sender via signal as well as the ack above, and give
        // it time to observe completion before purging (it may be offline
        // right now; session-gone after all pieces also confirms).
        const sessionKey = sessionIdRef.current || code;
        void sendSignal({
          code: sessionKey,
          role: 'receiver',
          token: resumeTokenRef.current,
          type: 'transfer-complete',
          payload: { at: Date.now() }
        }).catch(() => undefined);
        setTimeout(() => {
          void releaseTransferSession({
            code: sessionKey,
            receiverId: receiverIdRef.current,
            resumeToken: resumeTokenRef.current,
            purge: true
          });
        }, 60_000);
        return;
      }

      if (buffered.has(nextSeq)) continue;
      if (inFlight.size === 0) {
        // Every fetched range came back with a gap at the write position:
        // the sender is offline or between pieces. Wait, then refetch the
        // gap range; resume continues exactly where it stopped. Polling
        // backs off while waiting so hours offline stay cheap, but stays
        // snappy while progress is recent.
        if (Date.now() - lastProgressRef.current > 10_000) {
          setPeerStatus('Waiting for other device...');
        }
        await sleep(
          Date.now() - lastProgressRef.current > 10_000
            ? emptyPollDelayMs(emptyStreak)
            : 100
        );
        emptyStreak += 1;
        nextFetchSeq = nextSeq;
        continue;
      }

      const result = await Promise.race(inFlight.values());
      inFlight.delete(result.rangeStart);
      if (!result.relay) throw new Error('This transfer code has expired. Please create a new transfer.');
      if (result.relay.status === 'cancelled') {
        throw new Error('Backup was cancelled; waiting for sender to resume.');
      }
      if (result.items.length > 0) {
        markProgress();
        emptyStreak = 0;
        setPeerStatus('Connected — receiving...');
      }
      for (const item of result.items) {
        if (item.seq >= nextSeq && !buffered.has(item.seq)) buffered.set(item.seq, item);
      }
      if (result.items.length < RELAY_GET_ITEMS) {
        // Gap inside this range: the sender has not stored the rest yet.
        // Refetch this range next (later buffered ranges are kept), after
        // a short pause so a slow sender is not polled in a busy loop.
        nextFetchSeq = Math.min(nextFetchSeq, result.rangeStart);
        if (!buffered.has(nextSeq)) {
          if (Date.now() - lastProgressRef.current > 10_000) {
            setPeerStatus('Waiting for other device...');
          }
          await sleep(
            Date.now() - lastProgressRef.current > 10_000
              ? emptyPollDelayMs(emptyStreak)
              : 100
          );
          emptyStreak += 1;
        }
      }
    }
  }

  function configureChannel(controlChannel: RTCDataChannel, dataChannel: RTCDataChannel) {
    let readySent = false;
    const sendReady = () => {
      if (
        readySent ||
        controlChannel.readyState !== 'open' ||
        dataChannel.readyState !== 'open'
      ) return;
      if (relayStartedRef.current) return;
      readySent = true;
      directConnectedRef.current = true;
      // Do not clear the deadline, mark progress, stop signaling, or
      // clobber a transferring state: open-but-silent channels at 0 bytes
      // must still fall through to the parallel backup path, and relay
      // pieces must not be dropped by a state reset.
      if (!relayStartedRef.current && stateRef.current !== 'transferring' && !completedRef.current) {
        setState('waiting-for-sender-approval');
        setPeerStatus('Connected');
      }

      if (!sendControl(controlChannel, { kind: 'receiver-ready', receiverId: receiverIdRef.current })) {
        failIncomingTransfer(controlChannel, dataChannel, new Error('Connection interrupted. Please try again.'));
      }
    };
    controlChannel.onopen = sendReady;
    dataChannel.onopen = sendReady;

    const handleClose = () => {
      if (stateRef.current === 'completed' || userCancelledRef.current || relayStartedRef.current) return;
      if (readSettings().allowRelayFallback && stateRef.current !== 'failed') {
        requestBackup();
        return;
      }
      if (!cancelledRef.current) {
        failIncomingTransfer(controlChannel, dataChannel, new Error('Transfer connection closed before all files were saved.'));
      }
    };
    controlChannel.onclose = handleClose;
    dataChannel.onclose = handleClose;

    const handleError = () => {
      if (stateRef.current === 'completed' || userCancelledRef.current || relayStartedRef.current) return;
      if (readSettings().allowRelayFallback && stateRef.current !== 'failed') {
        requestBackup();
        return;
      }
      if (!cancelledRef.current) {
        failIncomingTransfer(controlChannel, dataChannel, new Error('Connection interrupted. Please try again.'));
      }
    };
    controlChannel.onerror = handleError;
    dataChannel.onerror = handleError;

    controlChannel.onmessage = (event) => {
      if (typeof event.data === 'string') {
        void handleControlMessage(controlChannel, dataChannel, event.data);
      }
    };
    dataChannel.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) void enqueueBinary(controlChannel, dataChannel, event.data).catch(() => undefined);
    };
  }

  async function handleControlMessage(controlChannel: RTCDataChannel, dataChannel: RTCDataChannel, raw: string) {
    if (raw.length > 100_000) return;
    markProgress();
    try {
      const message = JSON.parse(raw) as {
        kind?: string;
        files?: unknown;
        file?: FileMeta;
        fileId?: string;
        chunkSize?: number;
        rawFileSize?: number;
        isCompressed?: boolean;
        sha256?: string;
        startOffset?: number;
        finalBytes?: number;
        publicKey?: JsonWebKey;
        deviceId?: string;
        deviceName?: string;
        ecdsaPublicKey?: JsonWebKey;
        signature?: string;
      };

      if (completedRef.current) return;

      if (message.kind === 'ecdh-init' && message.publicKey) {
        const senderPub = await importEcdhPublicKey(message.publicKey);
        const receiverPair = await generateEcdhKeyPair();
        const aesKey = await deriveSessionAesKey(
          receiverPair.privateKey,
          senderPub,
          sessionSecretRef.current || undefined
        );
        await workerBridgeRef.current?.setKey(aesKey);

        if (message.deviceId && message.ecdsaPublicKey && message.signature) {
          const valid = await verifyDeviceChallenge(
            message.ecdsaPublicKey,
            message.signature,
            JSON.stringify(message.publicKey)
          );
          if (valid) {
            setRemotePeerDevice({
              deviceId: message.deviceId,
              deviceName: message.deviceName || 'Sender Browser',
              fingerprint: message.deviceId.slice(0, 16).toUpperCase(),
              ecdhPublicKeyJwk: message.publicKey,
              ecdsaPublicKeyJwk: message.ecdsaPublicKey,
              pairedAt: Date.now(),
              lastSeenAt: Date.now()
            });
          }
        }

        const pubJwk = await exportPublicKeyJwk(receiverPair.publicKey);
        void deriveSafetyNumber(pubJwk, message.publicKey)
          .then(setSafetyNumber)
          .catch(() => undefined);
        const identity = localIdentityRef.current;
        const sig = identity
          ? await signDeviceChallenge(identity.ecdsaPrivateKey, JSON.stringify(pubJwk)).catch(() => undefined)
          : undefined;

        sendControl(controlChannel, {
          kind: 'ecdh-ack',
          publicKey: pubJwk,
          secretKnown: Boolean(sessionSecretRef.current),
          deviceId: identity?.deviceId,
          deviceName: identity?.deviceName,
          ecdsaPublicKey: identity?.ecdsaPublicKeyJwk,
          signature: sig
        });
        return;
      }

      if (message.kind === 'transfer-approved' || message.kind === 'manifest') {
        const files = validateIncomingManifest(message.files);
        incomingRef.current = files;
        const total = files.reduce((sum, file) => sum + file.size, 0);
        totalBytesRef.current = total;
        setIncoming(files);

        if (
          !directoryRef.current &&
          files.some((file) => file.size > MAX_IN_MEMORY_FILE_SIZE) &&
          !supportsOriginPrivateFileSystem()
        ) {
          throw new Error(
            'This browser cannot save large files. Choose a save folder before joining, or use Chrome or Safari.'
          );
        }

        updateState('preparing-storage');
        setPeerStatus('Preparing...');

        const resumeOffsets: Record<string, number> = {};
        let alreadyReceivedTotal = 0;

        if (supportsOriginPrivateFileSystem()) {
          for (const file of files) {
            if (file.isStreamedZip) continue;
            const checkpoint = await getTransferCheckpoint(file.name, file.size);
            if (checkpoint && checkpoint.flushedByteOffset > 0 && checkpoint.flushedByteOffset < file.size) {
              try {
                const storage = navigator.storage as StorageManager & {
                  getDirectory: () => Promise<DirectoryHandleLike>;
                };
                const root = await storage.getDirectory();
                const handle = await root.getFileHandle(checkpoint.opfsTempName, { create: false });
                const existingBlob = await handle.getFile();
                const usableOffset = Math.min(checkpoint.flushedByteOffset, existingBlob.size);
                if (usableOffset > 0) {
                  resumeOffsets[file.id] = usableOffset;
                  alreadyReceivedTotal += usableOffset;
                  sendControl(controlChannel, {
                    kind: 'resume-from',
                    fileId: file.id,
                    byteOffset: usableOffset,
                    command: `RESUME_FROM:${usableOffset}`
                  });
                }
              } catch {}
            }
          }
        }

        if (!relayStartedRef.current) {
          resumeOffsetsRef.current = resumeOffsets;
          startedAtRef.current = performance.now();
          lastUiRef.current = performance.now();
          totalReceivedRef.current = alreadyReceivedTotal;
          setTotalReceived(alreadyReceivedTotal);
          speedTrackerRef.current.reset(alreadyReceivedTotal, performance.now());
          setSpeed(0);
          setEta(0);
        }

        if (!sendControl(controlChannel, { kind: 'manifest-ready', resumeOffsets })) {
          throw new Error('Connection interrupted. Please try again.');
        }
        updateState('transferring');
        setPeerStatus(alreadyReceivedTotal > 0 ? 'Resuming...' : 'Receiving files...');
        return;
      }

      if (message.kind === 'file-start' && message.file) {
        if (!completedRef.current) updateState('transferring');
        const meta = incomingRef.current.find((file) => file.id === message.file?.id);
        if (meta && activeFilesMapRef.current[meta.id]) return;
        if (!meta) throw new Error('Sender started a file that was not in the approved transfer list.');
        setActiveFileName(meta.name);
        const rawFileSize = message.rawFileSize ?? meta.rawFileSize ?? meta.size;
        const isCompressed = typeof message.isCompressed === 'boolean' ? message.isCompressed : meta.isCompressed;
        const startOffset = Math.max(0, message.startOffset ?? resumeOffsetsRef.current[meta.id] ?? 0);
        const storagePromise = prepareStorage(meta, startOffset > 0);
        activeFilesMapRef.current[meta.id] = {
          meta,
          rawFileSize,
          isCompressed,
          storagePromise,
          chunks: [],
          receivedDecompressedBytes: startOffset,
          received: startOffset,
          maxWrittenEnd: startOffset,
          nextAck: startOffset + ACK_STEP,
          lastCheckpointAt: startOffset,
          endReceived: false,
          expectedFinalSize: rawFileSize,
          finalized: false
        };
        return;
      }

      if (message.kind === 'file-end' && message.fileId) {
        const context = activeFilesMapRef.current[message.fileId];
        if (!context) return;
        const expectedSize = context.meta.isStreamedZip && typeof message.finalBytes === 'number'
          ? message.finalBytes
          : context.rawFileSize;

        context.endReceived = true;
        context.expectedFinalSize = expectedSize;
        if (typeof (message as { sha256?: string }).sha256 === 'string') {
          context.expectedSha256 = (message as { sha256?: string }).sha256;
        }

        writeChainRef.current = writeChainRef.current.then(async () => {
          await maybeFinalizeFile(controlChannel, context);
        }).catch((cause) => {
          failIncomingTransfer(controlChannel, dataChannel, cause instanceof Error ? cause : new Error('Could not finish saving the received file.'));
        });
        return;
      }

      if (message.kind === 'all-complete') {
        writeChainRef.current = writeChainRef.current.then(async () => {
          const missing = incomingRef.current.filter((f) => !completedFileIdsRef.current.has(f.id));
          if (missing.length > 0 || completedRef.current) return; // backup still racing
          completedRef.current = true;
          relayWatcherActiveRef.current = false;
          if (sessionIdRef.current && resumeTokenRef.current) {
            // Confirm completion; never cancel the backup the sender may
            // still be confirming through.
            void relayRequest(
              { code: sessionIdRef.current, role: 'receiver', token: resumeTokenRef.current },
              'ack',
              { ackedSeq: -1, complete: true }
            ).catch(() => undefined);
            void sendSignal({
              code: sessionIdRef.current,
              role: 'receiver',
              token: resumeTokenRef.current,
              type: 'transfer-complete',
              payload: { at: Date.now() }
            }).catch(() => undefined);
          }
          recordTransferHistory(
            'received',
            incomingRef.current,
            performance.now() - startedAtRef.current
          );
          setTotalReceived(totalBytesRef.current);
          setEta(0);
          setSpeed(0);
          updateState('completed');
          setPeerStatus('Transfer complete');
          clearSessionSnapshot(STORAGE_KEY);
          const sessionKey = sessionIdRef.current || code;
          setTimeout(() => {
            void releaseTransferSession({
              code: sessionKey,
              receiverId: receiverIdRef.current,
              resumeToken: resumeTokenRef.current,
              purge: true
            });
          }, 60_000);
          setToast({ id: Date.now().toString(), type: 'success', text: 'All files received.' });
        });
        return;
      }

      if (message.kind === 'decline' || message.kind === 'cancel') {
        cancelledRef.current = true;
        cleanupConnection(true);
        setState('cancelled');
        setError('Sender cancelled or declined the transfer.');
      }
    } catch (cause) {
      failIncomingTransfer(
        controlChannel,
        dataChannel,
        cause instanceof Error ? cause : new Error('Invalid transfer message received.')
      );
    }
  }

  function supportsOriginPrivateFileSystem() {
    return supportsOpfsDirectory();
  }

  async function prepareStorage(meta: FileMeta, resumeExisting = false): Promise<PreparedStorage | null> {
    const dir = directoryRef.current;
    if (dir) {
      const handle = await uniqueFileHandle(dir, meta.name);
      return {
        writer: await handle.createWritable({ keepExistingData: resumeExisting }),
        getFile: () => handle.getFile(),
        saveDirectly: true,
        existingBytes: 0
      };
    }

    if (supportsOriginPrivateFileSystem()) {
      try {
        const storage = navigator.storage as StorageManager & {
          getDirectory: () => Promise<DirectoryHandleLike>;
        };
        const root = await storage.getDirectory();
        const checkpoint = resumeExisting ? await getTransferCheckpoint(meta.name, meta.size) : null;
        const temporaryName = checkpoint?.opfsTempName || `peerbridge-${crypto.randomUUID()}`;
        const handle = await root.getFileHandle(temporaryName, { create: true });
        // iOS Safari OPFS may lack createWritable on the main thread;
        // probe it instead of assuming getDirectory means writable.
        const mode = decideStorageMode({
          hasDirectory: false,
          hasOpfsDirectory: true,
          opfsWritable: typeof handle.createWritable === 'function',
          fileSize: meta.size,
          availableBytes: await estimateAvailableBytes()
        });
        if (mode === 'opfs') {
          void requestPersistentStorage();
          return {
            writer: await handle.createWritable({ keepExistingData: Boolean(checkpoint) }),
            getFile: () => handle.getFile(),
            saveDirectly: false,
            opfsTempName: temporaryName,
            existingBytes: checkpoint?.flushedByteOffset ?? 0,
            cleanup: () => root.removeEntry?.(temporaryName) ?? Promise.resolve()
          };
        }
        if (mode === 'unsupported') {
          throw new Error(
            'Not enough free space on this device for this file. Free up space, choose a save folder, or use a smaller file.'
          );
        }
        // mode 'memory': OPFS not writable here, small file fits in RAM.
      } catch (cause) {
        if (meta.size > MAX_IN_MEMORY_FILE_SIZE) throw cause;
        // Small file: fall through to in-memory instead of failing.
      }
    }

    if (meta.size > MAX_IN_MEMORY_FILE_SIZE) {
      throw new Error(
        `Cannot receive "${meta.name}" without disk streaming support. Choose a save folder or use a browser that supports private file storage.`
      );
    }

    return null;
  }

  async function maybeFinalizeFile(controlChannel: RTCDataChannel | null, context: ActiveFile) {
    if (context.finalized || !context.endReceived) return;
    if (context.receivedDecompressedBytes < context.expectedFinalSize) return;

    context.finalized = true;
    completedFileIdsRef.current.add(context.meta.id);
    delete activeFilesMapRef.current[context.meta.id];

    const storage = await context.storagePromise;
    if (storage) await storage.writer.close();
    const blob = storage
      ? await storage.getFile()
      : new Blob(assembleChunkParts(context.chunkParts, context.chunks), { type: context.meta.type });

    if (context.receivedDecompressedBytes !== context.expectedFinalSize || blob.size !== context.expectedFinalSize) {
      throw new Error(
        `Received file size mismatch (${context.receivedDecompressedBytes} / ${blob.size} vs ${context.expectedFinalSize}).`
      );
    }

    if (context.expectedSha256 && blob.size <= 32 * 1024 * 1024) {
      const actualHash = await sha256Hex(new Uint8Array(await blob.arrayBuffer()));
      if (actualHash !== context.expectedSha256) {
        throw new Error('A file did not arrive correctly. Please try again.');
      }
    }

    await deleteTransferCheckpoint(buildCheckpointKey(context.meta.name, context.rawFileSize));

    if (!context.meta.isStreamedZip && context.meta.size <= 500_000) {
      try {
        const text = await blob.text();
        if (text && !/[\x00-\x08\x0E-\x1F]/.test(text.slice(0, 200))) {
          setReceivedTexts((prev) => ({ ...prev, [context.meta.name]: text }));
        }
      } catch {}
    }

    if (!storage?.saveDirectly) {
      const downloadableBlob =
        storage && blob.size <= 32 * 1024 * 1024
          ? new Blob([await blob.arrayBuffer()], { type: context.meta.type })
          : blob;
      setReceivedDownloads((files) => [
        ...files.filter((file) => file.id !== context.meta.id),
        { id: context.meta.id, name: context.meta.name, blob: downloadableBlob }
      ]);
      if (!shouldAutoDownload(context.meta.name)) {
        // Programs and scripts are never saved automatically; the manual
        // Download button below is the only way, after this warning.
        setToast({
          id: Date.now().toString(),
          type: 'error',
          text: 'This file can run on your device, so it was not downloaded automatically. Tap Download below only if you trust it.'
        });
      } else {
        setToast({ id: Date.now().toString(), type: 'success', text: 'Downloading to your device...' });
        void autoDownloadQueueRef.current
          ?.enqueue(context.meta.id, downloadableBlob, context.meta.name)
          .then((triggered) => {
            if (triggered) {
              // Browsers give no confirmation and may block downloads
              // without a tap, so never claim "saved" — point at the
              // manual button if nothing appears.
              setToast({
                id: Date.now().toString(),
                type: 'success',
                text: 'Downloading to your device... If it does not appear, tap Download below.'
              });
            }
          })
          .catch(() => {
            setToast({
              id: Date.now().toString(),
              type: 'error',
              text: 'Tap Download below to save your file.'
            });
          });
      }
      if (storage && blob.size <= 32 * 1024 * 1024) {
        await storage.cleanup?.();
      } else if (storage?.cleanup) {
        const cleanupFn = storage.cleanup;
        setTimeout(() => void cleanupFn().catch(() => undefined), 600_000);
      }
    }

    if (controlChannel && controlChannel.readyState === 'open') {
      if (
        !sendControl(controlChannel, { kind: 'chunk-ack', fileId: context.meta.id, receivedBytes: context.received }) ||
        !sendControl(controlChannel, { kind: 'file-saved', fileId: context.meta.id })
      ) {
        throw new Error('The connection closed before the saved file could be acknowledged.');
      }
    }
  }

  function enqueueBinary(
    controlChannel: RTCDataChannel | null,
    dataChannel: RTCDataChannel | null,
    buffer: ArrayBuffer,
    viaRelay = false
  ): Promise<void> {
    if (completedRef.current || userCancelledRef.current) return Promise.resolve();
    // Never silently drop a piece the caller will then acknowledge:
    // a state race (preparing/connecting) must not lose bytes.
    if (stateRef.current !== 'transferring') updateState('transferring');

    const task = writeChainRef.current.then(async () => {
      markProgress();
      let fileIndex = 0;
      let rawOffset: number | undefined;
      let rawBuffer = buffer;

      const bridge = viaRelay ? relayWorkerBridgeRef.current : workerBridgeRef.current;
      if (!isChunkFrame(buffer) || !bridge) {
        throw new Error('Received invalid data. Please try again.');
      }
      {
        const unpacked = await bridge.unpackChunk(buffer);
        fileIndex = unpacked.fileIndex;
        rawOffset = unpacked.rawOffset;
        rawBuffer = unpacked.data;
      }

      const meta = incomingRef.current[fileIndex] || Object.values(activeFilesMapRef.current)[0]?.meta;
      if (!meta) return;
      const context = activeFilesMapRef.current[meta.id];
      if (!context) return;

      const writePos = rawOffset ?? context.receivedDecompressedBytes;
      const writeEnd = writePos + rawBuffer.byteLength;
      if (viaRelay || relayStartedRef.current) {
        // Relay pieces are ordered and may overlap already-written bytes
        // after a resume; count only newly covered bytes.
        const previousEnd = context.maxWrittenEnd;
        context.maxWrittenEnd = Math.max(context.maxWrittenEnd, writeEnd);
        const newlyCovered = Math.max(0, context.maxWrittenEnd - previousEnd);
        context.received = context.maxWrittenEnd;
        context.receivedDecompressedBytes = context.maxWrittenEnd;
        totalReceivedRef.current += newlyCovered;
      } else {
        context.received += rawBuffer.byteLength;
        context.receivedDecompressedBytes += rawBuffer.byteLength;
        context.maxWrittenEnd = Math.max(context.maxWrittenEnd, writeEnd);
        totalReceivedRef.current += rawBuffer.byteLength;
      }

      if (!context.meta.isStreamedZip && context.maxWrittenEnd > context.rawFileSize) {
        throw new Error(`Received more data than expected for "${context.meta.name}".`);
      }

      const storage = await context.storagePromise;
      if (storage) {
        if (typeof storage.writer.seek === 'function') {
          await storage.writer.seek(writePos);
        }
        await storage.writer.write(rawBuffer);

        if (
          storage.opfsTempName &&
          !context.meta.isStreamedZip &&
          context.receivedDecompressedBytes - context.lastCheckpointAt >= CHECKPOINT_INTERVAL_BYTES
        ) {
          context.lastCheckpointAt = context.receivedDecompressedBytes;
          await saveTransferCheckpoint({
            key: buildCheckpointKey(context.meta.name, context.rawFileSize),
            fileId: context.meta.id,
            fileName: context.meta.name,
            rawFileSize: context.rawFileSize,
            totalBytes: context.rawFileSize,
            flushedByteOffset: context.receivedDecompressedBytes,
            opfsTempName: storage.opfsTempName,
            updatedAt: Date.now()
          });
        }
      } else if (viaRelay) {
        // In-memory fallback (no disk streaming): keep pieces by offset
        // and assemble once at finalize. Merging into one buffer per
        // piece copied the whole file every time (O(n^2) on large files).
        (context.chunkParts ??= []).push({ offset: writePos, data: rawBuffer });
      } else {
        context.chunks.push(rawBuffer);
      }

      if (
        controlChannel &&
        (context.received >= context.nextAck || context.received === context.meta.size)
      ) {
        context.nextAck = context.received + ACK_STEP;
        if (!sendControl(controlChannel, { kind: 'chunk-ack', fileId: context.meta.id, receivedBytes: context.received })) {
          throw new Error('The connection closed before received data could be acknowledged.');
        }
      }

      await maybeFinalizeFile(controlChannel, context);

      const now = performance.now();
      // Sample every chunk (cheap) so speed reflects bytes actually
      // arriving; throttle only the React state updates.
      const currentSpeed = speedTrackerRef.current.sample(totalReceivedRef.current, now);
      if (now - lastUiRef.current > 100 || totalReceivedRef.current === totalBytesRef.current) {
        const remainingBytes = Math.max(0, totalBytesRef.current - totalReceivedRef.current);
        setTotalReceived(Math.min(totalReceivedRef.current, totalBytesRef.current || totalReceivedRef.current));
        setSpeed(currentSpeed);
        setEta(etaSeconds(remainingBytes, currentSpeed));
        lastUiRef.current = now;
      }
    });
    // A failed write must not poison the chain for every later piece.
    writeChainRef.current = task.catch(() => undefined);
    return task;
  }

  function failIncomingTransfer(controlChannel: RTCDataChannel | null, dataChannel: RTCDataChannel | null, cause: Error) {
    void controlChannel;
    void dataChannel;
    void cause;
    if (userCancelledRef.current || stateRef.current === 'failed' || stateRef.current === 'completed') return;
    // Offline wait: a disconnect/stall/write hiccup is never terminal
    // before the cap. Keep the watcher alive, ask sender to resume, and
    // continue from the last acknowledged piece when it returns. Never
    // send error/cancel that poisons the sender.
    if (!backupStartedAtRef.current) backupStartedAtRef.current = Date.now();
    if (!canShowTerminalError({
      backupAllowed: true,
      backupStartedAt: backupStartedAtRef.current,
      now: Date.now()
    })) {
      setPeerStatus('Waiting for other device...');
      if (backupSessionRef.current) {
        if (!relayStartedRef.current) requestBackup();
        else startRelayWatcher(backupSessionRef.current);
      }
      return;
    }
    relayWatcherActiveRef.current = false;
    cleanupConnection(false);
    setState('failed');
    setError('The other device did not come back. Please ask for a new code.');
    setErrorReasons(['Check both devices are online, then re-enter the code']);
  }

  function cancelTransfer() {
    userCancelledRef.current = true;
    relayWatcherActiveRef.current = false;
    if (relayStartedRef.current) {
      const sessionKey = sessionIdRef.current || code;
      if (sessionKey && resumeTokenRef.current) {
        void relayRequest(
          { code: sessionKey, role: 'receiver', token: resumeTokenRef.current },
          'cancel'
        ).catch(() => undefined);
      }
      relayStartedRef.current = false;
    }
    try {
      if (controlChannelRef.current?.readyState === 'open') {
        sendControl(controlChannelRef.current, { kind: 'cancel' });
      }
    } catch {}
    cleanupConnection(true);
    void deleteRelayKeyPair('receiver');
    setState('cancelled');
    setPeerStatus('Transfer cancelled by receiver');
  }

  async function acceptPairInvite(invite: IncomingPairInvite) {
    await ackPairedInvite(invite.pairHash).catch(() => undefined);
    setPairedInvites((curr) => curr.filter((i) => i.pairHash !== invite.pairHash));
    void connectWithCode(invite.sessionSecret);
  }

  async function trustRemoteDevice() {
    if (!remotePeerDevice) return;
    await savePairedDevice(remotePeerDevice);
    setPairSaved(true);
    setToast({ id: Date.now().toString(), type: 'success', text: `Paired with ${remotePeerDevice.deviceName}` });
  }

  async function shareReceivedFile(file: ReceivedDownload) {
    // iPhone/iPad Safari may block automatic downloads and has no save
    // folder picker; the share sheet is its way to save a file.
    try {
      const shareFile = new File([file.blob], file.name, {
        type: file.blob.type || 'application/octet-stream'
      });
      if (navigator.canShare?.({ files: [shareFile] })) {
        await navigator.share({ files: [shareFile] });
      } else {
        setToast({ id: Date.now().toString(), type: 'error', text: 'Tap Download below to save your file.' });
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setToast({ id: Date.now().toString(), type: 'error', text: 'Tap Download below to save your file.' });
    }
  }

  function resetToStart() {
    userCancelledRef.current = true;
    relayWatcherActiveRef.current = false;
    relayStartedRef.current = false;
    cleanupConnection(true);
    setCode('');
    sessionIdRef.current = '';
    sessionSecretRef.current = '';
    setState('idle');
    setIncoming([]);
    setReceivedTexts({});
    setReceivedDownloads([]);
    setSafetyNumber('');
    setExpiresAt(0);
    autoDownloadQueueRef.current?.reset();
    setTotalReceived(0);
    speedTrackerRef.current.reset(0, performance.now());
    setSpeed(0);
    setEta(0);
    setError('');
    setErrorReasons([]);
    setPeerStatus('Not connected');
  }

  // Percentage + speed + transferred/total + time remaining, shown
  // while connecting/waiting, transferring/resuming, and at 100%.
  const receiverProgress = (
    <TransferProgress
      direction="receiving"
      progressPercentage={totalProgress}
      currentBytes={totalReceived}
      totalBytes={totalBytes}
      speed={speed}
      eta={eta}
      currentFileName={activeFileName}
      iceRoute={iceRoute}
      rttMs={rttMs}
      activeStreams={activeStreams}
    />
  );

  return (
    <main className="shell receiveLayout">
      <ToastNotification toast={toast} onClose={() => setToast(null)} />

      <WorkflowSidebar active="receive" />
      <div className="workflowContent">
        <div className="flowHeader">
          <Link href="/" className="backLink">
            <IconArrowLeft />
            <span>{t('back')}</span>
          </Link>
          <h1>{t('receiveTitle')}</h1>
          <p className="subtitle">{t('receiveSubtitle')}</p>
          <Link href="/send" className="button buttonGhost buttonSmall transferModeSwitch">
            {t('sendInstead')}
          </Link>
        </div>

        <ConnectionStatus state={state} peerStatus={peerStatus} />

        {safetyNumber && state !== 'idle' && <SafetyNumber value={safetyNumber} />}

        {(state === 'joining' ||
          state === 'waiting-for-sender-approval' ||
          state === 'connecting' ||
          state === 'preparing-storage' ||
          state === 'transferring') && <ExpiryCountdown expiresAt={expiresAt} />}

        {error && (
          <ErrorMessage
            title="Connection Alert"
            message={error}
            reasons={errorReasons}
            onRetry={code ? () => void connectWithCode(sessionSecretRef.current || code) : resetToStart}
            onDismiss={() => {
              setError('');
              setErrorReasons([]);
            }}
          />
        )}

        {state === 'idle' && (
          <div className="receiverStepBox">
            {pairedInvites.length > 0 && (
              <div className="pairedInboxCard">
                <div className="pairedQuickHeader">
                  <IconDevices />
                  <strong>Incoming Transfers</strong>
                </div>
                {pairedInvites.map((invite) => (
                  <div key={invite.pairHash} className="pairedInviteRow">
                    <div>
                      <strong>From {invite.fromDeviceName}</strong>
                      <span className="mutedText">{invite.files.length} file(s) ready</span>
                    </div>
                    <button
                      type="button"
                      className="button buttonPrimary buttonSmall"
                      onClick={() => void acceptPairInvite(invite)}
                    >
                      Accept &amp; Connect
                    </button>
                  </div>
                ))}
              </div>
            )}

            <ReceiverJoin onJoin={(val) => void connectWithCode(val)} />

            {supportsDirectory && (
              <div className="directoryOptionBox">
                <button type="button" className="button buttonGhost buttonSmall" onClick={() => void pickCustomDirectory()}>
                  <IconFolder />
                  <span>Choose Save Folder (Optional)</span>
                </button>
              </div>
            )}
          </div>
        )}

        {(state === 'joining' || state === 'waiting-for-sender-approval' || state === 'connecting' || state === 'preparing-storage') && (
          <div className="receiverStepBox connectingCard">
            <div className="spinner" aria-hidden="true" />
            <h3>{peerStatus}</h3>
            <p className="mono">Code {code}</p>
            {receiverProgress}
            {incoming.length > 0 && <FileMetadata files={incoming} totalBytes={totalBytes} />}
            <div className="actionRow" style={{ justifyContent: 'center' }}>
              <button type="button" className="button buttonGhost" onClick={cancelTransfer}>
                {t('cancel')}
              </button>
            </div>
          </div>
        )}

        {state === 'transferring' && (
          <div className="receiverStepBox">
            {receiverProgress}
            <FileMetadata files={incoming} totalBytes={totalBytes} />
            <div className="actionRow">
              <button type="button" className="button buttonGhost" onClick={cancelTransfer}>
                {t('endSession')}
              </button>
            </div>
          </div>
        )}

        {state === 'completed' && (
          <div className="receiverStepBox successCard">
            <div className="successIcon" aria-hidden="true">
              <IconCheck width={28} height={28} />
            </div>
            <h3>Files Received</h3>
            <p>{t('allFilesArrived')}</p>
            {receiverProgress}

            {remotePeerDevice && !pairSaved && (
              <div className="pairPromptRow">
                <span>Pair with <strong>{remotePeerDevice.deviceName}</strong> to skip join codes next time?</span>
                <button type="button" className="button buttonSecondary buttonSmall" onClick={() => void trustRemoteDevice()}>
                  <IconDevices />
                  <span>Trust Device</span>
                </button>
              </div>
            )}

            {Object.keys(receivedTexts).length > 0 && (
              <div className="receivedTextSection">
                <h4 className="textSectionTitle">Received Text Snippets</h4>
                {Object.entries(receivedTexts).map(([filename, text]) => (
                  <div key={filename} className="receivedTextCard">
                    <div className="receivedTextHeader">
                      <strong className="mono">{filename}</strong>
                      <button
                        type="button"
                        className="button buttonSecondary buttonSmall"
                        onClick={() => void handleCopyText(text, filename)}
                      >
                        {copiedFile === filename ? <IconCheck /> : <IconCopy />}
                        <span>{copiedFile === filename ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>
                    <pre className="receivedTextPre mono">{text}</pre>
                  </div>
                ))}
              </div>
            )}

            {receivedDownloads.length > 0 && (
              <div className="receivedDownloadsBox">
                {receivedDownloads.length > 1 && (
                  <button
                    type="button"
                    className="button buttonSecondary buttonSmall"
                    disabled={isZipping}
                    onClick={() => void downloadReceivedZip()}
                  >
                    <IconDownload />
                    <span>{isZipping ? 'Creating ZIP...' : t('downloadAllZip')}</span>
                  </button>
                )}
                <div className="downloadList">
                  {receivedDownloads.map((file) => (
                    <div key={file.id} className="downloadItemRow">
                      <span>
                        {file.name}
                        {isRiskyDownloadName(file.name) && (
                          <small className="riskyFileWarning">
                            This file can run on your device. Only download it if you trust it.
                          </small>
                        )}
                      </span>
                      {supportsShare && (
                        <button
                          type="button"
                          className="button buttonGhost buttonSmall"
                          aria-label={`${t('saveShare')} ${file.name}`}
                          onClick={() => void shareReceivedFile(file)}
                        >
                          <span>{t('saveShare')}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="button buttonGhost buttonSmall"
                        aria-label={`${t('download')} ${file.name}`}
                        onClick={() => triggerFileDownload(file.blob, file.name)}
                      >
                        <IconDownload />
                        <span>{t('download')}</span>
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="actionRow" style={{ justifyContent: 'center' }}>
              <button type="button" className="button buttonPrimary" onClick={resetToStart}>
                Receive Another Transfer
              </button>
              <button
                type="button"
                className="button buttonGhost"
                onClick={() => { window.location.href = '/history'; }}
              >
                View History
              </button>
            </div>
          </div>
        )}

        {(state === 'declined' || state === 'cancelled') && (
          <div className="senderStepBox declined">
            <h3>{state === 'declined' ? 'Transfer Declined' : 'Transfer Cancelled'}</h3>
            <p>{peerStatus}</p>
            <button type="button" className="button buttonPrimary" onClick={resetToStart}>
              Back to Receive
            </button>
          </div>
        )}
      </div>
    </main>
  );
}
