'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { fileMeta } from '@/lib/client/files';
import { consumePendingTransferFiles } from '@/lib/client/pendingFiles';
import { readSettings } from '@/lib/client/settings';
import {
  approveSession,
  getSessionStatus,
  createTransferSession,
  declineSession,
  notifyPairedDevice,
  sendSignal,
  startSessionStatusPolling,
  startSignalSubscription
} from '@/lib/client/signaling';
import {
  createPeerConnection,
  getIceRoute,
  IceCandidateQueue,
  isRelayDisabledErrorReasons,
  prefetchIceServers
} from '@/lib/webrtc/peerConnection';
import { sendControl } from '@/lib/webrtc/dataChannel';
import {
  canShowTerminalError,
  completionConfirmed,
  DISCONNECT_GRACE_MS,
  HEARTBEAT_MS,
  nextReconnectDelayMs,
  OFFLINE_WAIT_CAP_MS,
  shouldStartBackupImmediately,
  shouldSwitchToBackup
} from '@/lib/client/fallbackPolicy';
import { isCompressibleFile, MULTI_PC_THRESHOLD_BYTES } from '@/lib/webrtc/chunkTransfer';
import {
  arrayBufferToBase64,
  relayOffer,
  relayRequest,
  relayState,
  sleep,
  withRelayRetry,
  RelayRequestError,
  type RelayCredentials
} from '@/lib/client/relay';
import {
  adaptRelayChunkForAggregate,
  RELAY_BATCH_ITEMS,
  RELAY_INITIAL_CHUNK_BYTES,
  RELAY_PUT_CONCURRENCY,
  RELAY_WINDOW,
  type RelayEvent
} from '@/lib/relay/protocol';
import { sha256Hex } from '@/lib/crypto/sessionCrypto';
import { TransferSpeedTracker, etaSeconds } from '@/lib/client/transferStats';
import { streamFilesAsZip } from '@/lib/webrtc/zip';
import { sendSelectedFiles, type ParallelStreamHandle } from '@/lib/webrtc/sender';
import { TransferWorkerBridge } from '@/lib/webrtc/workerBridge';
import {
  agreedSessionSecret,
  deriveDiscoveryHash,
  deriveSessionAesKey,
  exportPrivateKeyJwk,
  exportPublicKeyJwk,
  generateEcdhKeyPair,
  generateSessionSecret,
  importEcdhKeyPair,
  importEcdhPublicKey
} from '@/lib/crypto/sessionCrypto';
import {
  computePairDiscoveryHash,
  encryptPairInvite,
  getOrCreateDeviceIdentity,
  listPairedDevices,
  savePairedDevice,
  signDeviceChallenge,
  verifyDeviceChallenge,
  type LocalDeviceIdentity,
  type PairedDevice
} from '@/lib/crypto/devicePairing';
import { clearSessionSnapshot, readSessionSnapshot, writeSessionSnapshot } from '@/lib/client/sessionStorage';
import { createRelayKeyPair, deleteRelayKeyPair, restoreRelayKeyPair } from '@/lib/client/relayKeyStore';
import { recordTransferHistory } from '@/lib/client/history';
import { useWakeLock } from '@/lib/client/useWakeLock';
import { deriveSafetyNumber } from '@/lib/client/safetyNumber';
import type { FileMeta, IceRouteType, SignalMessage, TransferState } from '@/lib/types';

import ConnectionStatus from './ConnectionStatus';
import SafetyNumber from './SafetyNumber';
import CreateTransferButton from './CreateTransferButton';
import ErrorMessage from './ErrorMessage';
import FileDropzone from './FileDropzone';
import FileMetadata from './FileMetadata';
import FilePreview from './FilePreview';
import FileUploader from './FileUploader';
import { IconArrowLeft, IconCheck, IconClose, IconDevices, IconFileText, IconFolder, IconUpload } from './Icons';
import ToastNotification, { ToastMessage } from './ToastNotification';
import TransferCode from './TransferCode';
import TransferProgress from './TransferProgress';
import ExpiryCountdown from './ExpiryCountdown';
import { useLanguage } from '@/lib/client/i18n';
import WorkflowSidebar from './WorkflowSidebar';

type Selected = { file: File; meta: FileMeta };

const MAX_FILES = 200;
const SENDER_STORAGE_KEY = 'peerbridge_sender_session';

export default function SendFlow() {
  const { t } = useLanguage();
  const [selected, setSelected] = useState<Selected[]>([]);
  const [state, setState] = useState<TransferState>('idle');
  const [code, setCode] = useState('');
  const [sessionSecret, setSessionSecret] = useState('');
  const [expiresAt, setExpiresAt] = useState(0);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [error, setError] = useState('');
  const [errorReasons, setErrorReasons] = useState<string[]>([]);
  const [peerStatus, setPeerStatus] = useState('Not connected');
  const [sentBytes, setSentBytes] = useState(0);
  const [speed, setSpeed] = useState(0);
  const [eta, setEta] = useState<number>(0);
  const [activeFileName, setActiveFileName] = useState<string>('');
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [isApproving, setIsApproving] = useState(false);
  const [prepProgress, setPrepProgress] = useState(0);
  const [streamAsZip, setStreamAsZip] = useState(false);
  const [iceRoute, setIceRoute] = useState<IceRouteType>('unknown');
  const [rttMs, setRttMs] = useState<number | undefined>(undefined);
  const [activeStreams, setActiveStreams] = useState(1);
  const [pairedDevices, setPairedDevices] = useState<PairedDevice[]>([]);
  const [remotePeerDevice, setRemotePeerDevice] = useState<PairedDevice | null>(null);
  const [pairSaved, setPairSaved] = useState(false);
  const [filesMissing, setFilesMissing] = useState(false);
  const [safetyNumber, setSafetyNumber] = useState('');

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const parallelStreamsRef = useRef<ParallelStreamHandle[]>([]);
  const channelRef = useRef<RTCDataChannel | null>(null);
  const controlChannelRef = useRef<RTCDataChannel | null>(null);
  const workerBridgeRef = useRef<TransferWorkerBridge | null>(null);
  const ecdhPairRef = useRef<CryptoKeyPair | null>(null);
  const localIdentityRef = useRef<LocalDeviceIdentity | null>(null);
  const stopPollRef = useRef<null | (() => void)>(null);
  const stopStatusPollRef = useRef<null | (() => void)>(null);
  const sessionTokenRef = useRef<string>('');
  const sessionIdRef = useRef<string>('');
  const sessionSecretRef = useRef<string>('');
  const codeRef = useRef<string>('');
  const iceQueueRef = useRef<IceCandidateQueue>(new IceCandidateQueue());
  const parallelIceQueuesRef = useRef<Record<number, IceCandidateQueue>>({});
  const iceRestartCountRef = useRef(0);
  const iceRestartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ackedRef = useRef<Record<string, number>>({});
  const savedRef = useRef<Record<string, boolean>>({});
  const resumeOffsetsRef = useRef<Record<string, number>>({});
  const stateRef = useRef<TransferState>('idle');
  const cancelledRef = useRef(false);
  const sendingRef = useRef(false);
  const manifestSentRef = useRef(false);
  const ecdhInitiatedRef = useRef(false);
  const connectionTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const apiTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const transferStartedAtRef = useRef(0);
  const relayStartedRef = useRef(false);
  const relayAckPollGenRef = useRef(0);
  const userCancelledRef = useRef(false);
  const directConnectedRef = useRef(false);
  // Last time the direct path demonstrably progressed (handshake message,
  // bytes sent, or receiver acknowledgement). Channels merely opening does
  // not count: an open-but-silent channel must still trigger the backup.
  const lastProgressRef = useRef(0);
  const progressWatchdogRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const disconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const relayAcceptedRef = useRef(false);
  // Backup-first parallel race: first verified completion wins.
  const completedRef = useRef(false);
  const backupStartedAtRef = useRef(0);
  // Separate crypto worker for the backup path: sharing one worker meant
  // direct-path cleanup/key changes killed the backup mid-transfer.
  const relayWorkerBridgeRef = useRef<TransferWorkerBridge | null>(null);
  // Backup key pair is separate from the direct pair: sharing one ref let
  // the direct handshake overwrite it after the backup offer, so backup
  // pieces were encrypted with a key the receiver could not derive and
  // zero bytes arrived. Persisted so reload resumes with the same key.
  const relayEcdhPairRef = useRef<CryptoKeyPair | null>(null);
  const lastHeartbeatRef = useRef(0);

  function markProgress() {
    lastProgressRef.current = Date.now();
  }

  function stopProgressWatchdog() {
    if (progressWatchdogRef.current) clearInterval(progressWatchdogRef.current);
    progressWatchdogRef.current = null;
    if (disconnectTimerRef.current) clearTimeout(disconnectTimerRef.current);
    disconnectTimerRef.current = null;
  }

  function startProgressWatchdog() {
    stopProgressWatchdog();
    markProgress();
    progressWatchdogRef.current = setInterval(() => {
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
        void startRelayFallback('Direct transfer stalled');
      }
    }, 2_000);
  }

  /** Idempotent completion from any confirmation: backup ack, receiver
   * 'transfer-complete' signal, or direct saved-all. Never purges the
   * session immediately: the other path may still be confirming. */
  function completeSenderTransfer() {
    if (completedRef.current || userCancelledRef.current) return;
    completedRef.current = true;
    try { channelRef.current?.close(); } catch {}
    try { controlChannelRef.current?.close(); } catch {}
    try { pcRef.current?.close(); } catch {}
    recordTransferHistory(
      'sent',
      getActiveManifestFiles(),
      transferStartedAtRef.current ? Date.now() - transferStartedAtRef.current : 0
    );
    updateState('completed');
    setPeerStatus('Transfer complete');
    setEta(0);
    clearSessionSnapshot(SENDER_STORAGE_KEY);
    void deleteRelayKeyPair('sender');
    setToast({ id: Date.now().toString(), type: 'success', text: 'All files sent successfully.' });
    setIsApproving(false);
    const sessionKey = sessionIdRef.current || codeRef.current;
    if (sessionKey && sessionTokenRef.current) {
      setTimeout(() => {
        void fetch('/api/session/release', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: sessionKey, token: sessionTokenRef.current, purge: true })
        }).catch(() => undefined);
      }, 30_000);
    }
  }

  /** Persist session + backup key so a reload resumes where it stopped. */
  async function persistSenderSnapshot() {
    try {
      const stored = readSessionSnapshot(SENDER_STORAGE_KEY);
      const base = stored ? JSON.parse(stored) : {};
      const pair = relayEcdhPairRef.current;
      writeSessionSnapshot(
        SENDER_STORAGE_KEY,
        JSON.stringify({
          ...base,
          code: codeRef.current,
          sessionId: sessionIdRef.current,
          sessionSecret: sessionSecretRef.current,
          token: sessionTokenRef.current,
          files: getActiveManifestFiles(),
          expiresAt: Date.now() + OFFLINE_WAIT_CAP_MS,
          relayPublicKey: pair ? await exportPublicKeyJwk(pair.publicKey) : base.relayPublicKey,
          // Private key bytes are snapshotted ONLY for the extractable
          // fallback pair; the normal pair is non-extractable in
          // IndexedDB and exportKey would reject.
          relayPrivateKey:
            pair && pair.privateKey.extractable
              ? await exportPrivateKeyJwk(pair.privateKey)
              : undefined
        })
      );
    } catch {}
  }

  function scheduleBackupAfterDisconnect() {
    if (disconnectTimerRef.current || relayStartedRef.current) return;
    disconnectTimerRef.current = setTimeout(() => {
      disconnectTimerRef.current = null;
      if (
        !relayStartedRef.current &&
        !userCancelledRef.current &&
        stateRef.current !== 'completed' &&
        readSettings().allowRelayFallback
      ) {
        void startRelayFallback('Connection disconnected');
      }
    }, DISCONNECT_GRACE_MS);
  }
  const sessionAlreadyApprovedRef = useRef(false);

  const totalBytes = useMemo(() => selected.reduce((sum, item) => sum + item.file.size, 0), [selected]);
  // Receivers without disk streaming hold a file in memory (128MB cap), so
  // warn honestly about very large files instead of promising any size.
  const hasLargeFile = selected.some((item) => item.file.size > 128 * 1024 * 1024);
  const largeFileWarning = hasLargeFile ? (
    <div className="relayWarningBanner" role="note">
{t('largeFileWarning')}
    </div>
  ) : null;
  const totalProgress = totalBytes ? Math.min(100, (sentBytes / totalBytes) * 100) : 0;
  useWakeLock(state === 'transferring');

  function updateState(nextState: TransferState) {
    stateRef.current = nextState;
    setState(nextState);
  }

  useEffect(() => {
    stateRef.current = state;
    codeRef.current = code;
  }, [state, code]);

  useEffect(() => {
    if (!expiresAt) return;
    const update = () => {
      const remaining = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
      setSecondsLeft(remaining);
      if (remaining === 0 && Date.now() - lastHeartbeatRef.current > HEARTBEAT_MS * 3 && !relayStartedRef.current && !sessionAlreadyApprovedRef.current && (stateRef.current === 'waiting-for-receiver' || stateRef.current === 'connecting' || stateRef.current === 'waiting-for-sender-approval')) {
        cleanupConnection();
        setState('expired');
        setPeerStatus('Transfer code expired');
        setError('Transfer code expired before receiver connected.');
        setErrorReasons(['Codes are valid for 10 minutes', 'Please create a new code']);
        clearSessionSnapshot(SENDER_STORAGE_KEY);
      }
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);

  // Heartbeat + reconnect: while waiting/transferring, keep the session
  // alive server-side and resume immediately when this device comes back
  // online or the tab becomes visible. The other device may be offline:
  // we wait, we do not fail.
  useEffect(() => {
    if (!code) return;
    let active = true;
    const heartbeat = async () => {
      const sessionKey = sessionIdRef.current || codeRef.current;
      if (!sessionKey || !sessionTokenRef.current || completedRef.current || userCancelledRef.current) return;
      try {
        const result = await getSessionStatus({ code: sessionKey, role: 'sender', token: sessionTokenRef.current });
        lastHeartbeatRef.current = Date.now();
        setExpiresAt(Date.now() + OFFLINE_WAIT_CAP_MS);
        if (result.status === 'completed') completeSenderTransfer();
      } catch {
        if (!completedRef.current && stateRef.current === 'transferring') {
          setPeerStatus('Waiting for other device...');
        }
      }
    };
    const onOnline = () => {
      void heartbeat();
      if (
        sessionAlreadyApprovedRef.current &&
        !relayStartedRef.current &&
        !completedRef.current &&
        readSettings().allowRelayFallback
      ) {
        setPeerStatus('Resuming...');
        void startRelayFallback('Back online', { parallel: true });
      }
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') onOnline();
    };
    const timer = setInterval(() => { if (active) void heartbeat(); }, HEARTBEAT_MS);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);

  useEffect(() => {
    prefetchIceServers();
    const settings = readSettings();
    void getOrCreateDeviceIdentity(settings.deviceName || undefined)
      .then((id) => {
        localIdentityRef.current = id;
      })
      .catch(() => undefined);
    void listPairedDevices().then(setPairedDevices);

    const droppedFromLanding = consumePendingTransferFiles();
    if (droppedFromLanding.length > 0) {
      addFiles(droppedFromLanding);
    }

    if (typeof window !== 'undefined') {
      const modeParam = new URL(window.location.href).searchParams.get('mode');
      if (modeParam === 'text') setSendMode('text');
    }

    // No purge on unload: the snapshot below is how a sender survives an
    // accidental reload / network change. The session TTL bounds how long
    // an abandoned code stays valid, and restore revalidates with the
    // server before showing the code as live (previously the tab purged
    // the session on unload, then restored the snapshot and showed a dead
    // code as "Waiting for receiver").
    if (typeof window !== 'undefined') {
      try {
        const stored = readSessionSnapshot(SENDER_STORAGE_KEY);
        if (stored) {
          const parsed = JSON.parse(stored) as {
            code: string;
            sessionId?: string;
            sessionSecret?: string;
            token: string;
            files: FileMeta[];
            expiresAt: number;
            relayPublicKey?: JsonWebKey;
            relayPrivateKey?: JsonWebKey;
          };
          if (parsed.code && parsed.token && parsed.expiresAt > Date.now()) {
            void restoreSenderSession(parsed);
          } else {
            clearSessionSnapshot(SENDER_STORAGE_KEY);
          }
        }
      } catch {
        clearSessionSnapshot(SENDER_STORAGE_KEY);
      }
    }

    return () => {
      cleanupConnection();
    };
  }, []);


  async function restoreSenderSession(parsed: {
    code: string;
    sessionId?: string;
    sessionSecret?: string;
    token: string;
    files: FileMeta[];
    expiresAt: number;
    relayPublicKey?: JsonWebKey;
    relayPrivateKey?: JsonWebKey;
  }) {
    const legacyPair =
      parsed.relayPublicKey && parsed.relayPrivateKey
        ? await importEcdhKeyPair(parsed.relayPublicKey, parsed.relayPrivateKey).catch(() => null)
        : null;
    relayEcdhPairRef.current = await restoreRelayKeyPair('sender', legacyPair);
    const sessionKey = parsed.sessionId || parsed.code;
    let status = '';
    try {
      const result = await getSessionStatus({ code: sessionKey, role: 'sender', token: parsed.token });
      status = result.status;
    } catch {
      // Session is gone (expired/purged): never show the dead code as live.
      clearSessionSnapshot(SENDER_STORAGE_KEY);
      setState('expired');
      setPeerStatus('Previous transfer code is no longer valid');
      setError('Your previous transfer code expired or was cancelled. Please create a new transfer.');
      setErrorReasons(['Codes stay valid for 10 minutes while this page is open']);
      return;
    }
    if (status === 'completed' || status === 'declined') {
      clearSessionSnapshot(SENDER_STORAGE_KEY);
      return;
    }
    if (!Array.isArray(parsed.files) || parsed.files.length === 0 || parsed.files.some((f) => f.isStreamedZip)) {
      // Streamed-ZIP originals cannot be reconstructed from metadata.
      clearSessionSnapshot(SENDER_STORAGE_KEY);
      setError('Your previous session could not be restored. Please select the files again and create a new code.');
      return;
    }
    setCode(parsed.code);
    codeRef.current = parsed.code;
    sessionIdRef.current = sessionKey;
    if (parsed.sessionSecret) {
      sessionSecretRef.current = parsed.sessionSecret;
      setSessionSecret(parsed.sessionSecret);
    }
    sessionTokenRef.current = parsed.token;
    setExpiresAt(Date.now() + OFFLINE_WAIT_CAP_MS);
    // File objects do not survive a reload; placeholders carry the metadata
    // until the user re-selects the same files (matched by name + size).
    setSelected(parsed.files.map((meta) => ({ file: new File([], meta.name, { type: meta.type }), meta })));
    setFilesMissing(true);
    sessionAlreadyApprovedRef.current = ['approved', 'signaling', 'connected', 'transferring'].includes(status);
    if (status === 'pending_approval' || sessionAlreadyApprovedRef.current) {
      setState('waiting-for-sender-approval');
      setPeerStatus('Re-select the same files, then approve');
    } else {
      setState('waiting-for-receiver');
      setPeerStatus('Re-select the same files to continue');
    }
    resumeSenderStatusPolling(sessionKey, parsed.token);
  }

  function resumeSenderStatusPolling(sessionKey: string, token: string) {
    stopStatusPollRef.current?.();
    stopStatusPollRef.current = startSessionStatusPolling(
      { code: sessionKey, role: 'sender', token },
      (status) => {
        if (status === 'pending_approval' && stateRef.current === 'waiting-for-receiver') {
          setState('waiting-for-sender-approval');
          setPeerStatus('Receiver connected — ready for approval');
          setToast({ id: Date.now().toString(), type: 'info', text: 'Receiver connected. Review files and approve.' });
        } else if (status === 'declined' && stateRef.current !== 'declined') {
          cleanupConnection();
          setState('declined');
          setPeerStatus('Receiver declined transfer');
          clearSessionSnapshot(SENDER_STORAGE_KEY);
        }
      },
      800
    );
  }

  function cleanupConnection() {
    cancelledRef.current = true;
    stopProgressWatchdog();
    if (connectionTimeoutRef.current) clearTimeout(connectionTimeoutRef.current);
    if (apiTimeoutRef.current) clearTimeout(apiTimeoutRef.current);
    connectionTimeoutRef.current = null;
    apiTimeoutRef.current = null;

    stopStatusPollRef.current?.();
    stopStatusPollRef.current = null;
    stopPollRef.current?.();
    stopPollRef.current = null;
    if (iceRestartTimerRef.current) clearTimeout(iceRestartTimerRef.current);
    iceRestartTimerRef.current = null;
    iceRestartCountRef.current = 0;
    iceQueueRef.current.clear();
    parallelIceQueuesRef.current = {};

    for (const stream of parallelStreamsRef.current) {
      try { stream.channel.close(); } catch {}
      try { stream.pc.close(); } catch {}
    }
    parallelStreamsRef.current = [];

    try { channelRef.current?.close(); } catch {}
    try { controlChannelRef.current?.close(); } catch {}
    try { pcRef.current?.close(); } catch {}
    workerBridgeRef.current?.dispose();
    workerBridgeRef.current = null;
    if (!relayStartedRef.current || completedRef.current) {
      relayWorkerBridgeRef.current?.dispose();
      relayWorkerBridgeRef.current = null;
    }
    channelRef.current = null;
    controlChannelRef.current = null;
    pcRef.current = null;
  }

  function addFiles(files: File[], fromFolder = false) {
    setError('');
    setErrorReasons([]);
    const usable = files;
    if (!usable.length) return;

    if (filesMissing) {
      // Restored session: match re-selected files to the original manifest
      // by name + size so the existing code/session can continue.
      let matched = 0;
      setSelected((current) => {
        const pool = [...usable];
        const next = current.map((item) => {
          if (item.file.size === item.meta.size && item.meta.size > 0) return item;
          const index = pool.findIndex(
            (file) => file.name === item.meta.name && file.size === item.meta.size
          );
          if (index === -1) return item;
          matched += 1;
          const [file] = pool.splice(index, 1);
          return { file, meta: item.meta };
        });
        const stillMissing = next.some(
          (item) => item.file.size !== item.meta.size || (item.meta.size === 0 && item.file.name !== item.meta.name)
        );
        setFilesMissing(stillMissing);
        if (!stillMissing) {
          setToast({ id: Date.now().toString(), type: 'success', text: 'Files restored. You can approve the transfer now.' });
        } else if (matched > 0) {
          setToast({ id: Date.now().toString(), type: 'info', text: 'Some files are still missing. Re-select the remaining original files.' });
        }
        return next;
      });
      return;
    }

    if (fromFolder) setStreamAsZip(true);

    setSelected((current) => {
      const remaining = Math.max(0, MAX_FILES - current.length);
      const next = usable.slice(0, remaining).map((file) => {
        const meta = fileMeta(file);
        const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
        if (rel) meta.relativePath = rel.slice(0, 512);
        return { file, meta };
      });
      if (usable.length > remaining) {
        setError(`A maximum of ${MAX_FILES} files can be sent in one transfer.`);
      }
      return [...current, ...next];
    });
    if (state === 'idle') setState('selecting');
  }

  function removeFile(id: string) {
    if (state !== 'idle' && state !== 'selecting') return;
    setSelected((items) => {
      const next = items.filter((item) => item.meta.id !== id);
      if (next.length === 0) {
        setState('idle');
        setStreamAsZip(false);
      }
      return next;
    });
  }

  async function handleSignal(message: SignalMessage) {
    if (message.type === 'transfer-complete') {
      completeSenderTransfer();
      return;
    }
    if (message.type === 'relay-request') {
      // Receiver sees a stalled/broken direct path: switch to backup.
      if (readSettings().allowRelayFallback) {
        void startRelayFallback('Receiver requested backup connection');
      }
      return;
    }

    if (message.type === 'answer') {
      const pc = pcRef.current;
      if (!pc) return;
      if (pc.signalingState === 'have-local-offer' || !pc.remoteDescription) {
        await pc.setRemoteDescription(message.payload as RTCSessionDescriptionInit);
        await iceQueueRef.current.flush(pc);
      }
      return;
    }

    if (message.type === 'ice') {
      const pc = pcRef.current;
      if (!pc) return;
      const candidate = message.payload as RTCIceCandidateInit;
      await iceQueueRef.current.addOrQueue(pc, candidate);
      return;
    }

    if (message.type === 'parallel-answer') {
      const payload = message.payload as { index: number; answer: RTCSessionDescriptionInit };
      const handle = parallelStreamsRef.current[payload.index];
      if (!handle || handle.pc.remoteDescription) return;
      await handle.pc.setRemoteDescription(payload.answer);
      const queue = parallelIceQueuesRef.current[payload.index];
      if (queue) await queue.flush(handle.pc);
      return;
    }

    if (message.type === 'parallel-ice') {
      const payload = message.payload as { index: number; candidate: RTCIceCandidateInit };
      const handle = parallelStreamsRef.current[payload.index];
      if (!handle) return;
      const queue = (parallelIceQueuesRef.current[payload.index] ??= new IceCandidateQueue());
      await queue.addOrQueue(handle.pc, payload.candidate);
    }
  }

  function getActiveManifestFiles(): FileMeta[] {
    if (streamAsZip && selected.length > 0) {
      return [
        {
          id: 'streamed-zip-bundle',
          name: 'sharebridge-bundle.zip',
          size: Math.max(1, totalBytes),
          rawFileSize: Math.max(1, totalBytes),
          isCompressed: false,
          type: 'application/zip',
          extension: 'zip',
          isStreamedZip: true
        }
      ];
    }
    return selected.map((item) => item.meta);
  }

  async function createRoom(targetPairedDevice?: PairedDevice) {
    if (!selected.length || (state !== 'idle' && state !== 'selecting' && state !== 'failed')) return;
    setError('');
    setErrorReasons([]);
    setState('creating-session');
    cancelledRef.current = false;
    userCancelledRef.current = false;
    relayStartedRef.current = false;
    relayEcdhPairRef.current = null;
    completedRef.current = false;
    backupStartedAtRef.current = 0;
    relayAcceptedRef.current = false;
    directConnectedRef.current = false;
    sessionAlreadyApprovedRef.current = false;
    manifestSentRef.current = false;
    ecdhInitiatedRef.current = false;
    resumeOffsetsRef.current = {};
    setPairSaved(false);
    setSafetyNumber('');
    setRemotePeerDevice(null);

    try {
      const fileMetas = getActiveManifestFiles();
      const secret = generateSessionSecret();
      const discoveryHash = await deriveDiscoveryHash(secret);

      const apiPromise = createTransferSession(fileMetas, discoveryHash);
      const timeoutPromise = new Promise<never>((_, reject) => {
        apiTimeoutRef.current = setTimeout(() => reject(new Error('Session creation request timed out (15s).')), 15_000);
      });

      const session = await Promise.race([apiPromise, timeoutPromise]);
      if (apiTimeoutRef.current) clearTimeout(apiTimeoutRef.current);

      const resolvedId = session.discoveryHash || session.sessionId || session.code;
      setCode(session.code);
      setSessionSecret(secret);
      sessionSecretRef.current = secret;
      sessionTokenRef.current = session.token;
      sessionIdRef.current = resolvedId;
      codeRef.current = session.code;

      const expiry = Date.now() + session.expiresIn * 1000;
      setExpiresAt(expiry);
      setState('waiting-for-receiver');
      setPeerStatus('Waiting for receiver');

      if (targetPairedDevice && localIdentityRef.current) {
        const pairHash = await computePairDiscoveryHash(localIdentityRef.current.fingerprint, targetPairedDevice.fingerprint);
        const encryptedInvite = await encryptPairInvite(localIdentityRef.current, targetPairedDevice, {
          sessionSecret: secret,
          files: fileMetas.map((f) => ({ name: f.name, size: f.size }))
        });
        await notifyPairedDevice(pairHash, encryptedInvite);
        setPeerStatus(`Invite sent to ${targetPairedDevice.deviceName}`);
        setToast({
          id: Date.now().toString(),
          type: 'success',
          text: `Sent 1-click invite to ${targetPairedDevice.deviceName}`
        });
      }

      writeSessionSnapshot(
        SENDER_STORAGE_KEY,
        JSON.stringify({
          code: session.code,
          sessionId: resolvedId,
          sessionSecret: secret,
          token: session.token,
          files: fileMetas,
          expiresAt: expiry
        })
      );

      resumeSenderStatusPolling(resolvedId, session.token);
    } catch (cause) {
      cleanupConnection();
      setState('failed');
      const err = cause instanceof Error ? cause : new Error('Unable to create transfer session.');
      setError('Could not create the transfer. Please try again.');
      setErrorReasons(['Check your internet connection and try again.']);
    }
  }

  async function spawnParallelConnections(sessionKey: string, count: number) {
    const handles: ParallelStreamHandle[] = [];
    for (let index = 0; index < count; index += 1) {
      try {
        const pPc = await createPeerConnection({ auth: { code: sessionKey, role: 'sender', token: sessionTokenRef.current } });
        const pChan = pPc.createDataChannel(`peerbridge-parallel-${index}`, {
          negotiated: true,
          id: 10 + index,
          ordered: true
        });
        pChan.binaryType = 'arraybuffer';
        handles.push({ pc: pPc, channel: pChan });

        pPc.onicecandidate = (event) => {
          if (!event.candidate) return;
          void sendSignal({
            code: sessionKey,
            role: 'sender',
            token: sessionTokenRef.current,
            type: 'parallel-ice',
            payload: { index, candidate: event.candidate.toJSON() }
          }).catch(() => undefined);
        };

        const offer = await pPc.createOffer();
        await pPc.setLocalDescription(offer);
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (pPc.localDescription) {
          void sendSignal({
            code: sessionKey,
            role: 'sender',
            token: sessionTokenRef.current,
            type: 'parallel-offer',
            payload: { index, offer: pPc.localDescription }
          }).catch(() => undefined);
        }
      } catch {
        break;
      }
    }
    parallelStreamsRef.current = handles;
  }

  async function approveReceiver() {
    if (manifestSentRef.current || isApproving || filesMissing) return;
    userCancelledRef.current = false;
    cancelledRef.current = false;
    const sessionKey = sessionIdRef.current || code;

    stopStatusPollRef.current?.();
    stopStatusPollRef.current = null;
    setIsApproving(true);
    manifestSentRef.current = true;
    ecdhInitiatedRef.current = false;
    setPrepProgress(10);
    setPeerStatus('Connecting...');

    try {
      if (!sessionAlreadyApprovedRef.current) {
        await approveSession({ code: sessionKey, token: sessionTokenRef.current });
      }
      setPrepProgress(30);

      setState('connecting');
      setPeerStatus('Connecting...');

      // Backup-only by default: parallel direct/backup races repeatedly
      // broke delivery (shared key overwrite, completion purge races,
      // receiver manifest with zero bytes). Reliability over speed: the
      // encrypted backup is the path; direct runs only if the user turned
      // the backup setting off.
      if (shouldStartBackupImmediately({
        backupAllowed: readSettings().allowRelayFallback,
        approved: true,
        backupStarted: relayStartedRef.current,
        userCancelled: userCancelledRef.current,
        completed: completedRef.current
      })) {
        sessionAlreadyApprovedRef.current = true;
        // Still listen for receiver signals (transfer-complete, relay-request).
        stopPollRef.current = startSignalSubscription(
          { code: sessionKey, role: 'sender', token: sessionTokenRef.current },
          handleSignal,
          () => { if (!completedRef.current) setPeerStatus('Waiting for other device...'); }
        );
        void persistSenderSnapshot();
        void startRelayFallback('Backup started', { parallel: true });
        setIsApproving(false);
        return;
      }

      const workerBridge = new TransferWorkerBridge();
      workerBridgeRef.current = workerBridge;

      const pc = await createPeerConnection({ auth: { code: sessionKey, role: 'sender', token: sessionTokenRef.current } });
      pcRef.current = pc;
      const controlChannel = pc.createDataChannel('peerbridge-control', { negotiated: true, id: 0, ordered: true });
      const dataChannel = pc.createDataChannel('peerbridge-data', { negotiated: true, id: 1, ordered: true });
      dataChannel.binaryType = 'arraybuffer';
      controlChannelRef.current = controlChannel;
      channelRef.current = dataChannel;

      const relayAllowed = readSettings().allowRelayFallback;
      relayAcceptedRef.current = false;
      startProgressWatchdog();
      connectionTimeoutRef.current = setTimeout(() => {
        if (stateRef.current !== 'connecting' && stateRef.current !== 'transferring') return;
        if (relayStartedRef.current || userCancelledRef.current) return;
        if (relayAllowed) {
          // Direct path is blocked (different networks / no TURN): switch
          // to the encrypted relay instead of failing after 90 seconds.
          void startRelayFallback('Connection timed out');
        } else {
          // Backup off: still wait for the other device, never terminal.
          setPeerStatus('Waiting for other device...');
        }
      }, relayAllowed ? 15_000 : 90_000);

      pc.onicecandidate = (event) => {
        if (!event.candidate) return;
        void sendSignal({
          code: sessionKey,
          role: 'sender',
          token: sessionTokenRef.current,
          type: 'ice',
          payload: event.candidate.toJSON()
        }).catch(() => {
          // Transient: backup path is already running in parallel.
          if (!cancelledRef.current && !completedRef.current) setPeerStatus('Connecting...');
        });
      };

      const triggerIceRestart = async () => {
        if (
          cancelledRef.current ||
          pcRef.current !== pc ||
          pc.signalingState !== 'stable' ||
          iceRestartCountRef.current >= 2
        ) {
          return;
        }
        iceRestartCountRef.current += 1;
        setPeerStatus('Network changed — reconnecting...');
        try {
          pc.restartIce();
          const restartOffer = await pc.createOffer({ iceRestart: true });
          await pc.setLocalDescription(restartOffer);
          await new Promise((resolve) => setTimeout(resolve, 150));
          if (pc.localDescription) {
            await sendSignal({
              code: sessionKey,
              role: 'sender',
              token: sessionTokenRef.current,
              type: 'offer',
              payload: pc.localDescription
            });
          }
        } catch (err) {
        }
      };

      pc.oniceconnectionstatechange = () => {
        if (iceRestartTimerRef.current) {
          clearTimeout(iceRestartTimerRef.current);
          iceRestartTimerRef.current = null;
        }
        if (pc.iceConnectionState === 'disconnected') {
          scheduleBackupAfterDisconnect();
          iceRestartTimerRef.current = setTimeout(() => {
            if (pcRef.current === pc && (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed')) {
              void triggerIceRestart();
            }
          }, 2_000);
        } else if (pc.iceConnectionState === 'failed') {
          scheduleBackupAfterDisconnect();
          void triggerIceRestart();
        } else if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
          if (disconnectTimerRef.current) clearTimeout(disconnectTimerRef.current);
          disconnectTimerRef.current = null;
        }
      };

      pc.onconnectionstatechange = () => {
        const status = pc.connectionState;
        if (status === 'connected') {
          void getIceRoute(pc)
            .then((route) => {
              if (pcRef.current !== pc) return;
              setIceRoute(route);
              setPeerStatus('Connected');
            })
            .catch(() => {
              if (pcRef.current === pc) setPeerStatus('Connected');
            });
        }
        if (status === 'disconnected') {
          setPeerStatus('Reconnecting...');
          scheduleBackupAfterDisconnect();
        }
        if (status === 'closed') {
          if (
            !relayStartedRef.current &&
            !userCancelledRef.current &&
            stateRef.current !== 'completed' &&
            readSettings().allowRelayFallback
          ) {
            void startRelayFallback('Connection closed');
          }
        }
        if (status === 'failed') {
          if (relayStartedRef.current || userCancelledRef.current) return;
          if (stateRef.current === 'transferring' || stateRef.current === 'connecting') {
            if (readSettings().allowRelayFallback) {
              setPeerStatus('Network changed — reconnecting...');
              void startRelayFallback('Connection failed');
            } else {
              setPeerStatus('Waiting for other device...');
              void triggerIceRestart();
            }
          }
        }
      };

      const startEcdhHandshake = async () => {
        if (
          ecdhInitiatedRef.current ||
          controlChannel.readyState !== 'open' ||
          dataChannel.readyState !== 'open'
        ) return;
        ecdhInitiatedRef.current = true;
        directConnectedRef.current = true;
        // NOTE: do not clear the deadline or mark progress here. Open
        // channels with no following handshake/bytes are the exact stall
        // that must fall through to the backup connection.
        setPrepProgress(55);

        const pair = await generateEcdhKeyPair();
        ecdhPairRef.current = pair;
        const pubJwk = await exportPublicKeyJwk(pair.publicKey);
        const identity = localIdentityRef.current;
        const sig = identity
          ? await signDeviceChallenge(identity.ecdsaPrivateKey, JSON.stringify(pubJwk)).catch(() => undefined)
          : undefined;

        sendControl(controlChannel, {
          kind: 'ecdh-init',
          publicKey: pubJwk,
          deviceId: identity?.deviceId,
          deviceName: identity?.deviceName,
          ecdsaPublicKey: identity?.ecdsaPublicKeyJwk,
          signature: sig
        });
      };

      controlChannel.onopen = () => void startEcdhHandshake();
      dataChannel.onopen = () => void startEcdhHandshake();

      controlChannel.onmessage = (event) => {
        if (typeof event.data !== 'string') return;
        void handleSenderControlMessage(controlChannel, event.data);
      };

      const handleChannelClose = () => {
        if (stateRef.current === 'completed' || userCancelledRef.current || relayStartedRef.current) return;
        if (
          (stateRef.current === 'transferring' || stateRef.current === 'connecting') &&
          readSettings().allowRelayFallback
        ) {
          void startRelayFallback('Transfer channel closed');
          return;
        }
        setPeerStatus('Waiting for other device...');
      };
      controlChannel.onclose = handleChannelClose;
      dataChannel.onclose = handleChannelClose;

      const handleChannelError = () => {
        if (stateRef.current === 'completed' || userCancelledRef.current || relayStartedRef.current) return;
        if (
          (stateRef.current === 'transferring' || stateRef.current === 'connecting') &&
          readSettings().allowRelayFallback
        ) {
          void startRelayFallback('Transfer channel error');
          return;
        }
        setPeerStatus('Waiting for other device...');
      };
      controlChannel.onerror = handleChannelError;
      dataChannel.onerror = handleChannelError;

      stopPollRef.current = startSignalSubscription(
        { code: sessionKey, role: 'sender', token: sessionTokenRef.current },
        handleSignal,
        (pollError) => {
          // Transient: subscription retries internally and the progress
          // watchdog switches to the backup path if nothing moves.
          if (!cancelledRef.current && !relayStartedRef.current) {
            setPeerStatus('Reconnecting...');
          }
        }
      );

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await new Promise((resolve) => setTimeout(resolve, 150));
      const initialOffer = pc.localDescription;
      if (!initialOffer) throw new Error('Could not connect. Please try again.');
      await sendSignal(
        { code: sessionKey, role: 'sender', token: sessionTokenRef.current, type: 'offer', payload: initialOffer },
        30_000
      );

      // Spawn up to 3 parallel PeerConnections (4 total SCTP windows) for files > 10 MB
      if (!streamAsZip && totalBytes > MULTI_PC_THRESHOLD_BYTES) {
        void spawnParallelConnections(sessionKey, 3);
      }
    } catch (cause) {
      setIsApproving(false);
      if (completedRef.current || userCancelledRef.current) return;
      if (readSettings().allowRelayFallback) {
        // Direct setup failed, but the parallel backup must keep going.
        setPeerStatus('Connecting...');
        if (!relayStartedRef.current) void startRelayFallback('Direct setup failed', { parallel: true });
        return;
      }
      // Offline during setup: wait and retry approval automatically.
      manifestSentRef.current = false;
      setPeerStatus('Waiting for other device...');
      setTimeout(() => {
        if (!userCancelledRef.current && !completedRef.current) void approveReceiver();
      }, 5_000);
    }
  }

  /**
   * Encrypted relay fallback: used when direct WebRTC cannot connect
   * (different networks, no TURN) or fails mid-transfer (network change).
   * File pieces stay AES-256-GCM encrypted end to end; the server stores
   * only ciphertext, deleted as the receiver acknowledges each piece.
   */
  async function startRelayFallback(reason: string, options?: { parallel?: boolean }) {
    if (relayStartedRef.current || userCancelledRef.current || completedRef.current) return;
    if (stateRef.current === 'completed') return;
    relayStartedRef.current = true;
    if (!backupStartedAtRef.current) backupStartedAtRef.current = Date.now();
    cancelledRef.current = false;
    if (!options?.parallel) {
      // Sequential switch (direct already dead): tear direct down. In
      // parallel mode direct keeps racing; first completion wins and the
      // loser is cancelled by the completion handler, never by an error.
      stopProgressWatchdog();
      if (connectionTimeoutRef.current) clearTimeout(connectionTimeoutRef.current);
      stopStatusPollRef.current?.();
      stopStatusPollRef.current = null;
      stopPollRef.current?.();
      stopPollRef.current = null;
      for (const stream of parallelStreamsRef.current) {
        try { stream.channel.close(); } catch {}
        try { stream.pc.close(); } catch {}
      }
      parallelStreamsRef.current = [];
      try { channelRef.current?.close(); } catch {}
      try { controlChannelRef.current?.close(); } catch {}
      try { pcRef.current?.close(); } catch {}
      channelRef.current = null;
      controlChannelRef.current = null;
      pcRef.current = null;
      setActiveStreams(1);
      updateState('connecting');
    }
    setIceRoute('server-relay');
    if (!completedRef.current) setPeerStatus('Connecting...');
    // Offline wait: retry until the generous cap. If the other device is
    // offline we wait for it to return and resume from the last
    // acknowledged piece; a disconnect is never terminal before the cap.
    let attempt = 0;
    for (;;) {
      try {
        await runRelaySend();
        return;
      } catch (cause) {
        if (userCancelledRef.current || completedRef.current) return;
        if (canShowTerminalError({
          backupAllowed: true,
          backupStartedAt: backupStartedAtRef.current,
          now: Date.now()
        })) {
          relayStartedRef.current = false;
          cleanupConnection();
          updateState('failed');
          setPeerStatus('Connection interrupted');
          setError('The other device did not come back. Please create a new transfer.');
          setErrorReasons(['Keep both devices online and try again']);
          return;
        }
        // Re-offer with the same key is idempotent; if the receiver had
        // accepted, its watcher re-accepts and resumes by acked sequence.
        relayAcceptedRef.current = false;
        setPeerStatus(attempt > 2 ? 'Waiting for other device...' : 'Reconnecting...');
        attempt += 1;
        await sleep(nextReconnectDelayMs(attempt));
        if (userCancelledRef.current || completedRef.current) return;
        setPeerStatus('Resuming...');
      }
    }
  }

  async function runRelaySend() {
    const sessionKey = sessionIdRef.current || code;
    const credentials: RelayCredentials = {
      code: sessionKey,
      role: 'sender',
      token: sessionTokenRef.current
    };
    const isCancelled = () => userCancelledRef.current || completedRef.current;
    if (!relayWorkerBridgeRef.current) relayWorkerBridgeRef.current = new TransferWorkerBridge();
    const workerBridge = relayWorkerBridgeRef.current;

    if (!relayEcdhPairRef.current) {
      relayEcdhPairRef.current =
        (await restoreRelayKeyPair('sender', null)) || (await createRelayKeyPair('sender'));
      void persistSenderSnapshot();
    }
    const pubJwk = await exportPublicKeyJwk(relayEcdhPairRef.current.publicKey);
    const identity = localIdentityRef.current;
    const signature = identity
      ? await signDeviceChallenge(identity.ecdsaPrivateKey, JSON.stringify(pubJwk)).catch(() => undefined)
      : undefined;
    const manifestFiles = getActiveManifestFiles();

    const offered = await withRelayRetry(
      () =>
        relayOffer(credentials, pubJwk, manifestFiles, {
          deviceId: identity?.deviceId,
          deviceName: identity?.deviceName,
          ecdsaPublicKey: identity?.ecdsaPublicKeyJwk,
          signature
        }),
      {
        isCancelled,
        onRetry: () => setPeerStatus('Reconnecting...')
      }
    );

    let relay = offered.relay;
    const acceptDeadline = (backupStartedAtRef.current || Date.now()) + OFFLINE_WAIT_CAP_MS;
    let acceptWaits = 0;
    while (!relay?.receiverPublicKey) {
      if (isCancelled()) throw new Error('Transfer cancelled.');
      if (relay?.status === 'cancelled') throw new Error('Backup was cancelled; re-offering.');
      if (Date.now() > acceptDeadline) {
        throw new Error('The other device did not come back.');
      }
      acceptWaits += 1;
      if (acceptWaits > 20) setPeerStatus('Waiting for other device...');
      await sleep(400);
      const result = await withRelayRetry(() => relayState(credentials), {
        isCancelled,
        onRetry: () => setPeerStatus('Reconnecting...')
      });
      relay = result.relay;
      if (!relay) throw new Error('This transfer code has expired. Please create a new transfer.');
    }

    relayAcceptedRef.current = true;
    void deriveSafetyNumber(pubJwk, relay.receiverPublicKey)
      .then(setSafetyNumber)
      .catch(() => undefined);
    const remotePub = await importEcdhPublicKey(relay.receiverPublicKey);
    // Code-only receivers do not hold the link secret; deriving with it
    // here and without it there breaks every chunk (796-737). Agree first.
    const aesKey = await deriveSessionAesKey(
      relayEcdhPairRef.current.privateKey,
      remotePub,
      agreedSessionSecret(sessionSecretRef.current || undefined, relay.receiverSecretKnown)
    );
    await workerBridge.setKey(aesKey);

    if (relay.receiverIdentity?.deviceId && relay.receiverIdentity.ecdsaPublicKey && relay.receiverIdentity.signature) {
      const valid = await verifyDeviceChallenge(
        relay.receiverIdentity.ecdsaPublicKey,
        relay.receiverIdentity.signature,
        JSON.stringify(relay.receiverPublicKey)
      ).catch(() => false);
      if (valid) {
        setRemotePeerDevice({
          deviceId: relay.receiverIdentity.deviceId,
          deviceName: relay.receiverIdentity.deviceName || 'Other device',
          fingerprint: relay.receiverIdentity.deviceId.slice(0, 16).toUpperCase(),
          ecdhPublicKeyJwk: relay.receiverPublicKey,
          ecdsaPublicKeyJwk: relay.receiverIdentity.ecdsaPublicKey,
          pairedAt: Date.now(),
          lastSeenAt: Date.now()
        });
      }
    }

    const resumeOffsets = relay.resumeOffsets || {};
    updateState('transferring');
    setPeerStatus('Connected — sending...');
    transferStartedAtRef.current = Date.now();

    let ackedSeq = relay.ackedSeq ?? -1;
    // Resume after acknowledged pieces on a re-offer instead of replaying
    // sequence 0 over already-deleted items.
    let seq = ackedSeq + 1;
    let chunkSize = RELAY_INITIAL_CHUNK_BYTES;
    const filesToSend = streamAsZip
      ? [{ file: new File([], manifestFiles[0].name, { type: 'application/zip' }), meta: manifestFiles[0] }]
      : selected;
    const relayTotal = filesToSend.reduce((sum, item) => sum + item.meta.rawFileSize, 0);
    let relaySent = filesToSend.reduce(
      (sum, item) => sum + Math.min(item.meta.rawFileSize, resumeOffsets[item.meta.id] ?? 0),
      0
    );
    setSentBytes(relaySent);
    // Same sliding-window speed as the receiver (not a since-start
    // average, which included waiting time and resume bytes), baselined
    // at the resume offset so both screens agree.
    const speedTracker = new TransferSpeedTracker();
    speedTracker.reset(relaySent, performance.now());
    const reportRelayProgress = () => {
      const currentSpeed = speedTracker.sample(relaySent, performance.now());
      setSentBytes(Math.min(relaySent, relayTotal));
      setSpeed(currentSpeed);
      setEta(etaSeconds(Math.max(0, relayTotal - relaySent), currentSpeed));
    };

    // Background ack polling: put responses carry ackedSeq from when the
    // request started, so without this the sender only learns the window
    // opened after stalling and polling — visible as burst-then-wait
    // speed. A light state poll keeps ackedSeq fresh while transferring.
    let ackPollStopped = false;
    const ackPollGen = ++relayAckPollGenRef.current;
    const ackPoll = (async () => {
      while (!ackPollStopped && ackPollGen === relayAckPollGenRef.current && !isCancelled()) {
        await sleep(400);
        if (ackPollStopped || ackPollGen !== relayAckPollGenRef.current || isCancelled()) break;
        try {
          const result = await relayState(credentials);
          if (result.relay) ackedSeq = Math.max(ackedSeq, result.relay.ackedSeq);
        } catch {
          // Transient: the put path's own retry/window handling covers it.
        }
      }
    })();
    void ackPoll;
    const refreshAcked = async () => {
      const result = await withRelayRetry(() => relayState(credentials), {
        isCancelled,
        onRetry: () => setPeerStatus('Network interrupted — reconnecting...')
      });
      if (!result.relay) throw new Error('This transfer code has expired. Please create a new transfer.');
      if (result.relay.status === 'cancelled') throw new Error('Backup was cancelled; re-offering.');
      ackedSeq = Math.max(ackedSeq, result.relay.ackedSeq);
      return result.relay;
    };

    // Batched, parallel uploads: pieces are encrypted into a batch of
    // RELAY_BATCH_ITEMS and up to RELAY_PUT_CONCURRENCY batches are in
    // flight at once, so the network link (mobile data or Wi-Fi) is the
    // limit instead of one HTTP round trip per small piece. Items are
    // stored server-side by sequence number and retries re-send the same
    // batch unchanged, so ordering, resume and offline-wait are preserved.
    type QueuedRelayItem = {
      seq: number;
      item: { kind: 'chunk'; data: string } | { kind: 'event'; event: RelayEvent };
      bytes: number;
    };
    // Aggregate throughput samples (all parallel batches together) for
    // chunk sizing. One batch's duration includes the fixed relay
    // round-trip latency and bandwidth shared with the other batches, so
    // sizing from a single batch kept chunks small and latency-bound on
    // fast links far from the relay server.
    const completionSamples: Array<{ at: number; sent: number }> = [
      { at: performance.now(), sent: relaySent }
    ];
    const adaptChunkFromAggregate = () => {
      const now = performance.now();
      if (completionSamples.length === 1) {
        // First completion: re-baseline here so connection/startup latency
        // before any bytes moved does not drag the estimate (and chunk
        // size) down.
        completionSamples[0] = { at: now, sent: relaySent };
        return;
      }
      completionSamples.push({ at: now, sent: relaySent });
      while (completionSamples.length > 2 && now - completionSamples[0].at > 3_000) {
        completionSamples.shift();
      }
      const first = completionSamples[0];
      const spanMs = now - first.at;
      if (spanMs < 800 || relaySent <= first.sent) return;
      const aggregateBytesPerSecond = ((relaySent - first.sent) / spanMs) * 1000;
      chunkSize = adaptRelayChunkForAggregate(
        chunkSize,
        aggregateBytesPerSecond,
        RELAY_PUT_CONCURRENCY
      );
    };
    let pendingBatch: QueuedRelayItem[] = [];
    const inFlightBatches: Array<Promise<void>> = [];
    let batchError: Error | null = null;

    const sendBatch = async (batch: QueuedRelayItem[]) => {
      const lastSeq = batch[batch.length - 1].seq;
      const batchBytes = batch.reduce((sum, entry) => sum + entry.bytes, 0);
      for (;;) {
        if (isCancelled()) throw new Error('Transfer cancelled.');
        while (lastSeq - ackedSeq > RELAY_WINDOW) {
          await sleep(100);
          await refreshAcked();
          if (isCancelled()) throw new Error('Transfer cancelled.');
        }
        try {
          const result = await withRelayRetry(
            () =>
              relayRequest(
                credentials,
                'put-batch',
                { items: batch.map((entry) => ({ seq: entry.seq, item: entry.item })) },
                120_000
              ),
            {
              isCancelled,
              onRetry: () => setPeerStatus('Network interrupted — reconnecting...')
            }
          );
          if (typeof result.ackedSeq === 'number') {
            ackedSeq = Math.max(ackedSeq, result.ackedSeq);
          }
          if (batchBytes > 0) {
            relaySent += batchBytes;
            adaptChunkFromAggregate();
            reportRelayProgress();
            setPeerStatus('Connected — sending...');
          }
          return;
        } catch (err) {
          if (err instanceof RelayRequestError && err.code === 'RELAY_WINDOW') {
            if (err.relay) ackedSeq = Math.max(ackedSeq, err.relay.ackedSeq);
            await sleep(250);
            await refreshAcked();
            continue;
          }
          throw err;
        }
      }
    };

    const flushBatch = async (force = false) => {
      if (!pendingBatch.length) return;
      if (!force && pendingBatch.length < RELAY_BATCH_ITEMS) return;
      const batch = pendingBatch;
      pendingBatch = [];
      const promise = sendBatch(batch).catch((err: unknown) => {
        if (!batchError) batchError = err instanceof Error ? err : new Error(String(err));
      });
      inFlightBatches.push(promise);
      if (inFlightBatches.length >= RELAY_PUT_CONCURRENCY) {
        await inFlightBatches.shift();
        if (batchError) throw batchError;
      }
    };

    const putItem = async (
      item: { kind: 'chunk'; data: string } | { kind: 'event'; event: RelayEvent },
      bytes = 0
    ) => {
      pendingBatch.push({ seq, item, bytes });
      seq += 1;
      await flushBatch();
    };

    const finishRelayQueue = async () => {
      await flushBatch(true);
      await Promise.all(inFlightBatches.splice(0));
      if (batchError) throw batchError;
    };

    for (let fileIndex = 0; fileIndex < filesToSend.length; fileIndex += 1) {
      const item = filesToSend[fileIndex];
      if (isCancelled()) throw new Error('Transfer cancelled.');
      setActiveFileName(item.meta.name);
      const startOffset = item.meta.isStreamedZip
        ? 0
        : Math.max(0, Math.min(item.meta.rawFileSize, resumeOffsets[item.meta.id] ?? 0));
      await putItem({
        kind: 'event',
        event: {
          kind: 'file-start',
          file: item.meta,
          rawFileSize: item.meta.rawFileSize,
          isCompressed: isCompressibleFile(item.meta.name),
          startOffset
        }
      });

      let finalBytes = item.meta.rawFileSize;
      if (item.meta.isStreamedZip) {
        let zipOffset = 0;
        let zipSeq = 0;
        finalBytes = await streamFilesAsZip({
          files: selected.map((entry) => entry.file),
          isCancelled,
          onChunk: async (chunk) => {
            const copy = new ArrayBuffer(chunk.byteLength);
            new Uint8Array(copy).set(chunk);
            const packed = await workerBridge.packRawBuffer({
              buffer: copy,
              fileIndex,
              offset: zipOffset,
              streamId: 0,
              chunkSeq: zipSeq++,
              compress: false
            });
            await putItem(
              { kind: 'chunk', data: arrayBufferToBase64(packed.frame) },
              chunk.byteLength
            );
            zipOffset += chunk.byteLength;
          }
        });
      } else {
        let offset = startOffset;
        let chunkSeq = 0;
        const compressible = isCompressibleFile(item.meta.name);
        while (offset < item.file.size) {
          if (isCancelled()) throw new Error('Transfer cancelled.');
          const end = Math.min(offset + chunkSize, item.file.size);
          const packed = await workerBridge.packFileSlice({
            file: item.file,
            fileIndex,
            offset,
            end,
            streamId: 0,
            chunkSeq: chunkSeq++,
            compress: compressible
          });
          await putItem(
            { kind: 'chunk', data: arrayBufferToBase64(packed.frame) },
            end - offset
          );
          offset = end;
        }
      }

      let fileSha256: string | undefined;
      // Whole-file hash only up to 32MB: above that it would load the
      // entire file into memory; large files rely on per-piece checks
      // plus exact size verification on the receiver.
      if (!item.meta.isStreamedZip && item.file.size <= 32 * 1024 * 1024) {
        fileSha256 = await sha256Hex(new Uint8Array(await item.file.arrayBuffer())).catch(() => undefined);
      }
      await putItem({
        kind: 'event',
        event: { kind: 'file-end', fileId: item.meta.id, finalBytes, sha256: fileSha256 }
      });
    }

    await putItem({ kind: 'event', event: { kind: 'all-complete' } });
    await finishRelayQueue();
    const finalSeq = seq - 1;
    setPeerStatus('Almost done...');
    // Wait for the receiver to confirm verified receipt. 100% sent is not
    // a failure: if the receiver goes offline here we keep waiting and
    // re-check; session-gone after all pieces were put means it acked and
    // purged. Only the offline-wait cap ends this.
    const ackDeadline = (backupStartedAtRef.current || Date.now()) + OFFLINE_WAIT_CAP_MS;
    while (!completionConfirmed({ ackedSeq, finalSeq })) {
      if (isCancelled()) throw new Error('Transfer cancelled.');
      if (Date.now() > ackDeadline) {
        throw new Error('The other device did not come back.');
      }
      await sleep(400);
      setSpeed(speedTracker.current(performance.now()));
      try {
        const current = await refreshAcked();
        if (completionConfirmed({ ackedSeq, finalSeq, relayStatus: current.status })) break;
        setPeerStatus('Waiting for other device...');
      } catch (err) {
        const gone =
          err instanceof RelayRequestError &&
          (err.code === 'SESSION_NOT_FOUND' || err.status === 401 || err.status === 404);
        if (completionConfirmed({ ackedSeq, finalSeq, sessionGone: gone })) break;
        if (err instanceof Error && err.message.includes('expired')) break;
        throw err;
      }
    }
    ackPollStopped = true;
    setSentBytes(relayTotal);
    completeSenderTransfer();
  }

  async function handleSenderControlMessage(controlChannel: RTCDataChannel, raw: string) {
    markProgress();
    try {
      const message = JSON.parse(raw) as {
        kind?: string;
        fileId?: string;
        receivedBytes?: number;
        byteOffset?: number;
        resumeOffsets?: Record<string, number>;
        publicKey?: JsonWebKey;
        secretKnown?: boolean;
        deviceId?: string;
        deviceName?: string;
        ecdsaPublicKey?: JsonWebKey;
        signature?: string;
        message?: string;
      };

      if (message.kind === 'receiver-ready') {
        if (!ecdhInitiatedRef.current && controlChannel.readyState === 'open' && channelRef.current?.readyState === 'open') {
          ecdhInitiatedRef.current = true;
          const pair = await generateEcdhKeyPair();
          ecdhPairRef.current = pair;
          const pubJwk = await exportPublicKeyJwk(pair.publicKey);
          const identity = localIdentityRef.current;
          const sig = identity
            ? await signDeviceChallenge(identity.ecdsaPrivateKey, JSON.stringify(pubJwk)).catch(() => undefined)
            : undefined;
          sendControl(controlChannel, {
            kind: 'ecdh-init',
            publicKey: pubJwk,
            deviceId: identity?.deviceId,
            deviceName: identity?.deviceName,
            ecdsaPublicKey: identity?.ecdsaPublicKeyJwk,
            signature: sig
          });
        }
        return;
      }

      if (message.kind === 'ecdh-ack' && message.publicKey && ecdhPairRef.current) {
        void exportPublicKeyJwk(ecdhPairRef.current.publicKey)
          .then((ownPubJwk) => deriveSafetyNumber(ownPubJwk, message.publicKey as JsonWebKey))
          .then(setSafetyNumber)
          .catch(() => undefined);
        const remotePub = await importEcdhPublicKey(message.publicKey);
        const aesKey = await deriveSessionAesKey(
          ecdhPairRef.current.privateKey,
          remotePub,
          agreedSessionSecret(sessionSecretRef.current || undefined, message.secretKnown)
        );
        await workerBridgeRef.current?.setKey(aesKey);
        setPrepProgress(80);

        if (message.deviceId && message.ecdsaPublicKey && message.signature) {
          const valid = await verifyDeviceChallenge(
            message.ecdsaPublicKey,
            message.signature,
            JSON.stringify(message.publicKey)
          );
          if (valid) {
            const fp = message.deviceId.slice(0, 16).toUpperCase();
            setRemotePeerDevice({
              deviceId: message.deviceId,
              deviceName: message.deviceName || 'Other device',
              fingerprint: fp,
              ecdhPublicKeyJwk: message.publicKey,
              ecdsaPublicKeyJwk: message.ecdsaPublicKey,
              pairedAt: Date.now(),
              lastSeenAt: Date.now()
            });
          }
        }

        const manifestFiles = getActiveManifestFiles();
        if (!sendControl(controlChannel, {
          kind: 'transfer-approved',
          sessionId: sessionIdRef.current || code,
          files: manifestFiles
        })) {
          if (readSettings().allowRelayFallback && !completedRef.current) {
            setPeerStatus('Connecting...');
            if (!relayStartedRef.current) void startRelayFallback('Direct manifest failed', { parallel: true });
          } else {
            setPeerStatus('Waiting for other device...');
          }
        }
        return;
      }

      if (message.kind === 'resume-from' && message.fileId && typeof message.byteOffset === 'number') {
        resumeOffsetsRef.current[message.fileId] = Math.max(0, message.byteOffset);
        return;
      }

      if (message.kind === 'manifest-ready') {
        if (completedRef.current) return;
        if (message.resumeOffsets) {
          Object.assign(resumeOffsetsRef.current, message.resumeOffsets);
        }
        void startFileTransmission();
        return;
      }

      if (message.kind === 'error') {
        // A receiver-side hiccup must not poison the sender into a terminal
        // state: resume through the backup connection instead.
        if (readSettings().allowRelayFallback && !completedRef.current) {
          setPeerStatus('Connecting...');
          if (!relayStartedRef.current) void startRelayFallback('Receiver reported a problem', { parallel: true });
          return;
        }
        setPeerStatus('Waiting for other device...');
        return;
      }

      if (message.kind === 'decline' || message.kind === 'cancel') {
        cancelledRef.current = true;
        cleanupConnection();
        setState(message.kind === 'decline' ? 'declined' : 'cancelled');
        setPeerStatus(message.kind === 'decline' ? 'Receiver declined transfer' : 'Receiver cancelled transfer');
        return;
      }

      if (message.kind === 'chunk-ack' && message.fileId && Number.isFinite(message.receivedBytes)) {
        ackedRef.current[message.fileId] = Math.max(0, Number(message.receivedBytes));
        return;
      }

      if (message.kind === 'file-saved' && message.fileId) {
        savedRef.current[message.fileId] = true;
      }
    } catch {}
  }

  function declineReceiver() {
    const sessionKey = sessionIdRef.current || code;
    if (sessionKey && sessionTokenRef.current) {
      void declineSession({ code: sessionKey, role: 'sender', token: sessionTokenRef.current });
    }
    try {
      if (controlChannelRef.current?.readyState === 'open') {
        sendControl(controlChannelRef.current, { kind: 'decline' });
      }
    } catch {}
    cleanupConnection();
    setState('declined');
    setPeerStatus('Receiver declined');
  }

  async function startFileTransmission() {
    if (sendingRef.current) return;
    sendingRef.current = true;
    const channel = channelRef.current;
    const controlChannel = controlChannelRef.current;
    const pc = pcRef.current;

    if (!channel || !controlChannel || !pc || channel.readyState !== 'open' || controlChannel.readyState !== 'open') {
      sendingRef.current = false;
      if (!relayStartedRef.current && readSettings().allowRelayFallback) {
        void startRelayFallback('Direct channel not open at send time');
        return;
      }
      setIsApproving(false);
      setError('Not connected. Please try again.');
      return;
    }

    stateRef.current = 'transferring';
    setState('transferring');
    setSentBytes(0);
    transferStartedAtRef.current = Date.now();

    const manifestFiles = getActiveManifestFiles();
    const filesToSend = streamAsZip
      ? [{ file: new File([], manifestFiles[0].name, { type: 'application/zip' }), meta: manifestFiles[0] }]
      : selected;

    try {
      await sendSelectedFiles({
        files: filesToSend,
        channel,
        controlChannel,
        pc,
        ackedRef,
        savedRef,
        workerBridge: (workerBridgeRef.current ??= new TransferWorkerBridge()),
        resumeOffsets: resumeOffsetsRef.current,
        parallelStreams: parallelStreamsRef.current,
        zipSourceFiles: streamAsZip ? selected.map((s) => s.file) : undefined,
        isCancelled: () => cancelledRef.current,
        onFileStart: (fileId) => {
          const item = filesToSend.find((s) => s.meta.id === fileId);
          if (item) setActiveFileName(item.meta.name);
        },
        onProgress: (_id, _offset, totalSent, currentSpeed, currentEta) => {
          markProgress();
          setSentBytes(totalSent);
          setSpeed(currentSpeed);
          setEta(currentEta);
        },
        onStatsUpdate: ({ route, rttMs: measuredRtt, activeStreams: streams }) => {
          setIceRoute(route);
          setRttMs(measuredRtt);
          setActiveStreams(streams);
        }
      });

      completeSenderTransfer();
    } catch (cause) {
      sendingRef.current = false;
      if (completedRef.current || userCancelledRef.current) return;
      if (readSettings().allowRelayFallback) {
        // Direct path lost/failed. The parallel backup is already running
        // (or starts now); this must NEVER become a terminal error and
        // must never cleanupConnection(), which disposed the shared
        // crypto worker and killed the backup at ~17s in live tests.
        setPeerStatus('Connecting...');
        if (!relayStartedRef.current) {
          void startRelayFallback(cause instanceof Error ? cause.message : 'Transfer failed');
        }
        return;
      }
      setPeerStatus('Waiting for other device...');
      setTimeout(() => {
        if (!userCancelledRef.current && !completedRef.current) void startFileTransmission();
      }, 5_000);
    } finally {
      sendingRef.current = false;
      if (!relayStartedRef.current) setIsApproving(false);
    }
  }

  async function trustRemoteDevice() {
    if (!remotePeerDevice) return;
    await savePairedDevice(remotePeerDevice);
    setPairSaved(true);
    setPairedDevices(await listPairedDevices());
    setToast({ id: Date.now().toString(), type: 'success', text: `Paired with ${remotePeerDevice.deviceName}` });
  }

  function resetToStart() {
    userCancelledRef.current = true;
    const sessionKey = sessionIdRef.current || code;
    if (sessionKey && sessionTokenRef.current && stateRef.current !== 'completed') {
      void fetch('/api/session/release', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: sessionKey, token: sessionTokenRef.current, purge: true })
      }).catch(() => undefined);
    }
    if (relayStartedRef.current && sessionKey && sessionTokenRef.current) {
      void relayRequest(
        { code: sessionKey, role: 'sender', token: sessionTokenRef.current },
        'cancel'
      ).catch(() => undefined);
    }
    relayStartedRef.current = false;
    setSafetyNumber('');
    setFilesMissing(false);
    cleanupConnection();
    if (typeof window !== 'undefined') {
      clearSessionSnapshot(SENDER_STORAGE_KEY);
    }
    setSelected([]);
    setState('idle');
    setCode('');
    setSessionSecret('');
    sessionSecretRef.current = '';
    sessionIdRef.current = '';
    setSentBytes(0);
    setSpeed(0);
    setEta(0);
    setError('');
    setErrorReasons([]);
    setIsApproving(false);
    setStreamAsZip(false);
  }

  const [sendMode, setSendMode] = useState<'files' | 'text'>('files');
  const [textNoteInput, setTextNoteInput] = useState('');
  const [textFileName, setTextFileName] = useState('shared-note.txt');

  function handleAddTextNote() {
    if (!textNoteInput.trim()) return;
    const name = textFileName.trim() || 'shared-note.txt';
    const safeName = name.endsWith('.txt') ? name : `${name}.txt`;
    const blob = new Blob([textNoteInput], { type: 'text/plain;charset=utf-8' });
    const file = new File([blob], safeName, { type: 'text/plain;charset=utf-8' });
    addFiles([file]);
    setTextNoteInput('');
  }

  return (
    <main className="shell sendLayout">
      <ToastNotification toast={toast} onClose={() => setToast(null)} />

      <WorkflowSidebar active="send" />
      <div className="workflowContent">
        <div className="flowHeader">
          <Link href="/" className="backLink">
            <IconArrowLeft />
            <span>{t('back')}</span>
          </Link>
          <h1>{t('sendTitle')}</h1>
          <p className="subtitle">{t('sendSubtitle')}</p>
          <Link href="/receive" className="button buttonGhost buttonSmall transferModeSwitch">
            {t('receiveInstead')}
          </Link>
        </div>

        <ConnectionStatus state={state} peerStatus={peerStatus} sendMode={sendMode} />

        {safetyNumber && state !== 'idle' && state !== 'selecting' && (
          <SafetyNumber value={safetyNumber} />
        )}

        {(state === 'waiting-for-receiver' ||
          state === 'waiting-for-sender-approval' ||
          state === 'connecting' ||
          state === 'transferring') && <ExpiryCountdown expiresAt={expiresAt} />}

        {error && (
          <ErrorMessage
            title="Transfer Alert"
            message={error}
            reasons={errorReasons}
            onRetry={state === 'failed' || state === 'expired' ? () => void createRoom() : undefined}
            onDismiss={() => {
              setError('');
              setErrorReasons([]);
            }}
          />
        )}

        {(state === 'idle' || state === 'selecting') && (
          <div className="senderStepBox">
            <div className="modeTabs" role="tablist" aria-label="Sharing Mode">
              <button
                type="button"
                role="tab"
                aria-selected={sendMode === 'files'}
                className={`tabBtn ${sendMode === 'files' ? 'tabBtnActive' : ''}`}
                onClick={() => setSendMode('files')}
              >
                <IconUpload />
                <span>Share Files / Folders</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sendMode === 'text'}
                className={`tabBtn ${sendMode === 'text' ? 'tabBtnActive' : ''}`}
                onClick={() => setSendMode('text')}
              >
                <IconFileText />
                <span>Share Text / Snippet</span>
              </button>
            </div>

            {sendMode === 'files' ? (
              <FileDropzone onFilesSelected={addFiles} maxFiles={MAX_FILES} />
            ) : (
              <div className="textInputCard">
                <div className="textInputHeader">
                  <label htmlFor="sharedTextInput"><strong>Type or Paste Text to Share</strong></label>
                  <input
                    type="text"
                    className="textFileNameInput mono"
                    value={textFileName}
                    onChange={(e) => setTextFileName(e.target.value)}
                    placeholder="filename.txt"
                    aria-label="Filename for text note"
                  />
                </div>
                <textarea
                  id="sharedTextInput"
                  className="textShareArea"
                  rows={6}
                  value={textNoteInput}
                  onChange={(e) => setTextNoteInput(e.target.value)}
                  placeholder="Type or paste passwords, code snippets, links, or notes here..."
                />
                <div className="textMetaRow">
                  <span className="mono">{textNoteInput.length} chars · {textNoteInput.trim() ? textNoteInput.trim().split(/\s+/).length : 0} words</span>
                  <button
                    type="button"
                    className="button buttonSecondary buttonSmall"
                    onClick={handleAddTextNote}
                    disabled={!textNoteInput.trim()}
                  >
                    Add Text to Transfer
                  </button>
                </div>
              </div>
            )}

            {selected.length > 0 && (
              <div className="selectedSection">
                <FileMetadata files={selected} totalBytes={totalBytes} sendMode={sendMode} />
                {largeFileWarning}
                {selected.length > 1 && sendMode === 'files' && (
                  <label className="zipStreamToggle">
                    <input
                      type="checkbox"
                      checked={streamAsZip}
                      onChange={(e) => setStreamAsZip(e.target.checked)}
                    />
                    <IconFolder />
                    <span>Send as one ZIP file</span>
                  </label>
                )}
                <FilePreview files={selected} onRemove={removeFile} />
                <div className="actionRow">
                  <FileUploader onFilesSelected={addFiles} buttonText="Add More Files" allowFolder />
                  <CreateTransferButton
                    onClick={() => void createRoom()}
                    fileCount={selected.length}
                    disabled={selected.length === 0}
                  />
                </div>

                {pairedDevices.length > 0 && (
                  <div className="pairedQuickPanel">
                    <div className="pairedQuickHeader">
                      <IconDevices />
                      <strong>Saved Devices</strong>
                    </div>
                    <div className="pairedQuickList">
                      {pairedDevices.map((dev) => (
                        <button
                          key={dev.deviceId}
                          type="button"
                          className="button buttonGhost buttonSmall"
                          onClick={() => void createRoom(dev)}
                        >
                          <span>Send to {dev.deviceName}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {state === 'creating-session' && (
          <div className="senderStepBox connectingCard">
            <div className="spinner" aria-hidden="true" />
            <h3>Creating your code...</h3>
          </div>
        )}

        {state === 'waiting-for-receiver' && code && (
          <div className="senderStepBox">
            <TransferCode
              code={code}
              sessionSecret={sessionSecret}
              secondsLeft={secondsLeft}
              onCopySuccess={(label) => setToast({ id: Date.now().toString(), type: 'success', text: label || 'Copied to clipboard.' })}
            />
            <FileMetadata files={selected} totalBytes={totalBytes} sendMode={sendMode} />
            <FilePreview files={selected} readOnly />
            {filesMissing && (
              <div className="actionRow">
                <p>Re-select the same files so this code can continue.</p>
                <FileUploader onFilesSelected={addFiles} buttonText="Re-select Same Files" allowFolder />
              </div>
            )}
            <div className="actionRow">
              <button type="button" className="button buttonGhost" onClick={resetToStart}>
                {t('cancel')}
              </button>
            </div>
          </div>
        )}

        {state === 'waiting-for-sender-approval' && (
          <div className="senderStepBox approvalCard">
            <h3>Receiver Connected</h3>
            <p>A receiver joined with code <strong className="mono">{code}</strong>. Approve to start sending.</p>
            {filesMissing && (
              <div className="actionRow">
                <p>Re-select the same files before approving.</p>
                <FileUploader onFilesSelected={addFiles} buttonText="Re-select Same Files" allowFolder />
              </div>
            )}
            <FileMetadata files={selected} totalBytes={totalBytes} sendMode={sendMode} />
            {largeFileWarning}
            <FilePreview files={selected} readOnly />

            {isApproving && (
              <div className="prepStatusCard" role="status">
                <div className="prepHeader">
                  <span className="spinner" aria-hidden="true" />
                  <strong>Connecting ({prepProgress}%)...</strong>
                </div>
                <div className="prepProgressBar">
                  <div className="prepProgressFill" style={{ width: `${prepProgress}%` }} />
                </div>
                <div className="prepChecklist">
                  <span>Receiver verified</span>
                  <span>Connecting securely</span>
                  <span>Preparing files</span>
                </div>
              </div>
            )}

            <div className="approvalButtons">
              <button
                type="button"
                className="button buttonPrimary"
                onClick={() => void approveReceiver()}
                disabled={isApproving || filesMissing}
              >
                {isApproving ? (
                  <>
                    <span className="spinner" aria-hidden="true" /> {t('approveSend')}
                  </>
                ) : (
                  <>
                    <IconCheck />
                    <span>{t('approveSend')}</span>
                  </>
                )}
              </button>
              <button type="button" className="button buttonGhost" onClick={declineReceiver} disabled={isApproving}>
                <IconClose />
                <span>{t('decline')}</span>
              </button>
            </div>
          </div>
        )}

        {state === 'connecting' && (
          <div className="senderStepBox connectingCard">
            <div className="spinner" aria-hidden="true" />
            <h3>Connecting...</h3>
            <p>{peerStatus}</p>
          </div>
        )}

        {state === 'transferring' && (
          <div className="senderStepBox">
            <TransferProgress
              direction="sending"
              progressPercentage={totalProgress}
              currentBytes={sentBytes}
              totalBytes={totalBytes}
              speed={speed}
              eta={eta}
              currentFileName={activeFileName}
              iceRoute={iceRoute}
              rttMs={rttMs}
              activeStreams={activeStreams}
            />
            <div className="actionRow">
              <button type="button" className="button buttonGhost" onClick={() => {
                userCancelledRef.current = true;
                if (relayStartedRef.current) {
                  void relayRequest(
                    { code: sessionIdRef.current || code, role: 'sender', token: sessionTokenRef.current },
                    'cancel'
                  ).catch(() => undefined);
                  relayStartedRef.current = false;
                } else if (controlChannelRef.current?.readyState === 'open') {
                  sendControl(controlChannelRef.current, { kind: 'cancel' });
                }
                cleanupConnection();
                setState('cancelled');
                setPeerStatus('Transfer cancelled');
              }}>
                {t('endSession')}
              </button>
            </div>
          </div>
        )}

        {state === 'completed' && (
          <div className="senderStepBox successCard">
            <div className="successIcon" aria-hidden="true">
              <IconCheck width={28} height={28} />
            </div>
            <h3>Transfer Complete</h3>
            <p>All files were sent successfully.</p>

            {remotePeerDevice && !pairSaved && (
              <div className="pairPromptRow">
                <span>Pair with <strong>{remotePeerDevice.deviceName}</strong> to skip join codes next time?</span>
                <button type="button" className="button buttonSecondary buttonSmall" onClick={() => void trustRemoteDevice()}>
                  <IconDevices />
                  <span>Trust Device</span>
                </button>
              </div>
            )}

            <div className="actionRow" style={{ justifyContent: 'center' }}>
              <button type="button" className="button buttonPrimary" onClick={resetToStart}>
                Send More Files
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

        {(state === 'declined' || state === 'cancelled' || state === 'expired') && (
          <div className="senderStepBox declined">
            <h3>{state === 'declined' ? 'Transfer Declined' : state === 'expired' ? 'Session Expired' : 'Transfer Cancelled'}</h3>
            <p>{peerStatus}</p>
            <button type="button" className="button buttonPrimary" onClick={resetToStart}>
              Start New Transfer
            </button>
          </div>
        )}
      </div>
    </main>
  );
}
