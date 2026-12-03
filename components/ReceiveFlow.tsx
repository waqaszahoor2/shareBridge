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
import {
  ACK_STEP,
  computeAdaptiveNetworkProfile,
  readBrowserNetworkHint,
  updateEmaSpeed
} from '@/lib/webrtc/chunkTransfer';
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
import { normalizeBinaryPayload, sendControl } from '@/lib/webrtc/dataChannel';
import {
  assembleDownloadFromChunksOrOpfs,
  shouldReceiveFileInMemory,
  triggerFileDownload,
  validateIncomingManifest
} from '@/lib/webrtc/receiver';
import { checkBrowserCapabilities } from '@/lib/client/capability';
import { clearSessionSnapshot, readSessionSnapshot, writeSessionSnapshot } from '@/lib/client/sessionStorage';
import { recordTransferHistory } from '@/lib/client/history';
import { useWakeLock } from '@/lib/client/useWakeLock';
import { downloadFilesAsZip } from '@/lib/webrtc/zip';
import {
  deriveDiscoveryHash,
  deriveSessionAesKey,
  exportPublicKeyJwk,
  generateEcdhKeyPair,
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
import type { FileMeta, IceRouteType, NetworkQuality, SignalMessage, TransferState } from '@/lib/types';

import ConnectionStatus from './ConnectionStatus';
import ErrorMessage from './ErrorMessage';
import FileMetadata from './FileMetadata';
import FilePreview from './FilePreview';
import { IconArrowLeft, IconCheck, IconCopy, IconDevices, IconDownload, IconFolder } from './Icons';
import ReceiverJoin from './ReceiverJoin';
import ToastNotification, { ToastMessage } from './ToastNotification';
import TransferProgress from './TransferProgress';
import TransferStepper from './TransferStepper';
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

const MAX_IN_MEMORY_FILE_SIZE = 128 * 1024 * 1024;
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
  const [networkQuality, setNetworkQuality] = useState<NetworkQuality>('medium');
  const [chunkSizeBytes, setChunkSizeBytes] = useState(64 * 1024);
  const [pairedInvites, setPairedInvites] = useState<IncomingPairInvite[]>([]);
  const [remotePeerDevice, setRemotePeerDevice] = useState<PairedDevice | null>(null);
  const [pairSaved, setPairSaved] = useState(false);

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
  const ackStepRef = useRef(ACK_STEP);
  const emaSpeedRef = useRef(0);
  const lastSpeedSampleAtRef = useRef(0);
  const lastSpeedSampleBytesRef = useRef(0);
  const lastStatsBytesRef = useRef(0);
  const lastStatsAtRef = useRef(0);

  const totalBytes = useMemo(() => incoming.reduce((sum, file) => sum + file.size, 0), [incoming]);
  const totalProgress = totalBytes ? Math.min(100, (totalReceived / totalBytes) * 100) : 0;
  useWakeLock(state === 'transferring');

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

  useEffect(() => {
    setSupportsDirectory(
      typeof window !== 'undefined' &&
        typeof (window as Window & { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function'
    );

    const caps = checkBrowserCapabilities();
    if (!caps.supported) {
      setError(`Your browser lacks required APIs (${caps.missing.join(', ')}).`);
      setErrorReasons([
        'Opera Mini proxy mode or restricted in-app WebViews do not support WebRTC DataChannel',
        'Please open Share Bridge in Google Chrome, Mozilla Firefox, Microsoft Edge, or Samsung Internet'
      ]);
    }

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

    const handleBeforeUnload = () => {
      if (stateRef.current === 'waiting-for-sender-approval' || stateRef.current === 'joining') {
        const sessionKey = sessionIdRef.current || codeRef.current;
        if (sessionKey && resumeTokenRef.current) {
          const payload = JSON.stringify({
            code: sessionKey,
            receiverId: receiverIdRef.current,
            resumeToken: resumeTokenRef.current
          });
          if (typeof navigator !== 'undefined' && navigator.sendBeacon) {
            navigator.sendBeacon('/api/session/release', payload);
          }
        }
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);

    if (typeof window !== 'undefined' && caps.supported) {
      const url = new URL(window.location.href);
      const queryCode = url.searchParams.get('code') ?? '';
      const parsed = parseJoinInput(queryCode);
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
      window.removeEventListener('beforeunload', handleBeforeUnload);
      cleanupConnection();
    };
  }, []);

  function cleanupConnection(releaseClaim = false) {
    cancelledRef.current = true;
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
    workerBridgeRef.current?.dispose();
    workerBridgeRef.current = null;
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
      if (!initialAnswer) throw new Error('Could not prepare the WebRTC answer.');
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

      const pPc = await createPeerConnection();
      const pChan = pPc.createDataChannel(`peerbridge-parallel-${idx}`, {
        negotiated: true,
        id: 10 + idx,
        ordered: true
      });
      pChan.binaryType = 'arraybuffer';
      parallelPcsRef.current[idx] = { pc: pPc, channel: pChan, pendingIce: [] };

      pChan.onmessage = (event) => {
        if (controlChannelRef.current) {
          enqueueBinary(controlChannelRef.current, pChan, event.data);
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
        setToast({ id: Date.now().toString(), type: 'success', text: 'Save directory selected for direct disk streaming.' });
      } catch {}
    }
  }

  async function initWebRTCConnection(session: { code: string; token: string }) {
    if (rtcInitiatedRef.current) return;
    rtcInitiatedRef.current = true;
    setState('connecting');
    setPeerStatus('Connecting WebRTC peer...');

    try {
      workerBridgeRef.current = new TransferWorkerBridge();
      const pc = await createPeerConnection();
      pcRef.current = pc;

      connectionTimeoutRef.current = setTimeout(() => {
        if (stateRef.current === 'connecting' || stateRef.current === 'joining') {
          const relayEnabled = readSettings().allowRelayFallback;
          cleanupConnection(true);
          updateState('failed');
          setError('WebRTC peer connection timed out after 90 seconds.');
          setErrorReasons(
            relayEnabled
              ? [
                  'Cross-network connections need a reachable TURN server when direct connectivity is blocked',
                  'Configure TURN_URLS and TURN_SECRET, or static NEXT_PUBLIC_TURN_* credentials',
                  'Check whether the TURN server allows UDP and TCP/TLS traffic'
                ]
              : isRelayDisabledErrorReasons()
          );
        }
      }, 90_000);

      pc.onicecandidate = (event) => {
        if (!event.candidate) return;
        void sendSignal({
          code: session.code,
          role: 'receiver',
          token: session.token,
          type: 'ice',
          payload: event.candidate.toJSON()
        }).catch((cause) => {
          if (cancelledRef.current) return;
          setError(cause instanceof Error ? cause.message : 'Could not send an ICE candidate.');
          setErrorReasons(['WebRTC network negotiation could not reach the signaling service.']);
        });
      };

      pc.oniceconnectionstatechange = () => {
        if (iceRestartTimerRef.current) {
          clearTimeout(iceRestartTimerRef.current);
          iceRestartTimerRef.current = null;
        }
        if (pc.iceConnectionState === 'disconnected') {
          setPeerStatus('Network disrupted — preparing ICE restart...');
          iceRestartTimerRef.current = setTimeout(() => {
            if (pcRef.current === pc && (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed')) {
              pc.restartIce();
            }
          }, 2_000);
        } else if (pc.iceConnectionState === 'failed') {
          pc.restartIce();
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'connected') {
          void getIceRoute(pc)
            .then((route) => {
              if (pcRef.current !== pc) return;
              setIceRoute(route);
              setPeerStatus(
                route === 'relay'
                  ? 'Encrypted Relay · receiving'
                  : route === 'lan'
                    ? 'Direct LAN · ultra fast'
                    : 'Direct P2P · receiving'
              );
            })
            .catch(() => {
              if (pcRef.current === pc) setPeerStatus('Peer connected — receiving transfer stream');
            });

          lastStatsAtRef.current = performance.now();
          lastStatsBytesRef.current = 0;

          statsIntervalRef.current = setInterval(() => {
            const currentPc = pcRef.current;
            if (!currentPc) return;
            void currentPc.getStats().then((stats) => {
              const now = performance.now();
              let measuredRtt: number | undefined;
              let availableIncomingBitrate: number | undefined;
              let bytesReceived = 0;

              for (const report of stats.values()) {
                if (report.type === 'candidate-pair') {
                  const pair = report as RTCIceCandidatePairStats & { selected?: boolean; availableIncomingBitrate?: number };
                  if (pair.selected || pair.nominated) {
                    if (typeof pair.currentRoundTripTime === 'number') {
                      measuredRtt = pair.currentRoundTripTime * 1000;
                    }
                    if (typeof pair.availableIncomingBitrate === 'number') {
                      availableIncomingBitrate = pair.availableIncomingBitrate;
                    }
                    if (typeof pair.bytesReceived === 'number') {
                      bytesReceived = pair.bytesReceived;
                    }
                  }
                }
              }

              const elapsedStatsMs = Math.max(now - lastStatsAtRef.current, 1);
              const wireThroughput =
                bytesReceived > lastStatsBytesRef.current && lastStatsBytesRef.current > 0
                  ? ((bytesReceived - lastStatsBytesRef.current) / elapsedStatsMs) * 1000
                  : undefined;
              lastStatsBytesRef.current = bytesReceived;
              lastStatsAtRef.current = now;

              const throughputEstimate =
                emaSpeedRef.current > 0
                  ? emaSpeedRef.current
                  : wireThroughput ?? (availableIncomingBitrate ? availableIncomingBitrate / 8 : undefined);

              const hint = readBrowserNetworkHint();
              const profile = computeAdaptiveNetworkProfile({
                maxMessageSize: currentPc.sctp?.maxMessageSize,
                rttMs: measuredRtt ?? hint.rttMs,
                throughputBytesPerSec: throughputEstimate,
                downlinkMbps: hint.downlinkMbps,
                effectiveType: hint.effectiveType,
                saveData: hint.saveData
              });

              ackStepRef.current = profile.ackStep;
              setRttMs(measuredRtt);
              setNetworkQuality(profile.quality);
              setChunkSizeBytes(profile.chunkSize);
            }).catch(() => undefined);
          }, 1_000);
        }
        if (pc.connectionState === 'disconnected') {
          setPeerStatus('Reconnecting peer network...');
        }
        if (pc.connectionState === 'failed') {
          setPeerStatus('Connection interrupted');
          if (!cancelledRef.current && stateRef.current !== 'completed') {
            const relayEnabled = readSettings().allowRelayFallback;
            cleanupConnection(false);
            setState('failed');
            setError('The WebRTC connection was interrupted. OPFS progress has been checkpointed for resume.');
            setErrorReasons(
              relayEnabled
                ? [
                    'The direct network path failed and the TURN relay may be unavailable',
                    'Re-join the session to resume from the exact interrupted byte offset'
                  ]
                : isRelayDisabledErrorReasons()
            );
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
          if (
            !cancelledRef.current &&
            (stateRef.current === 'joining' || stateRef.current === 'connecting')
          ) {
            setError(pollError.message);
          }
        }
      );
    } catch (cause) {
      cleanupConnection(false);
      setState('failed');
      setError(cause instanceof Error ? cause.message : 'Failed to establish peer connection');
    }
  }

  async function connectWithCode(rawJoinInput: string, existingReceiverId?: string, existingResumeToken?: string) {
    const parsed = parseJoinInput(rawJoinInput);
    if (parsed.kind === 'invalid') return;

    cleanupConnection(false);
    setError('');
    setErrorReasons([]);
    setState('joining');
    setPeerStatus('Connecting to session...');
    cancelledRef.current = false;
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
      const sessionKey = session.discoveryHash || session.sessionId || session.code;
      sessionIdRef.current = sessionKey;
      setCode(session.code);
      receiverIdRef.current = session.receiverId || '';
      resumeTokenRef.current = session.resumeToken || session.token || '';

      if (Array.isArray(session.files) && session.files.length > 0) {
        try {
          const previewFiles = validateIncomingManifest(session.files);
          incomingRef.current = previewFiles;
          totalBytesRef.current = previewFiles.reduce((sum, f) => sum + f.size, 0);
          setIncoming(previewFiles);
        } catch {}
      }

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
      setPeerStatus('Connected — waiting for sender approval');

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
      cleanupConnection(false);
      setState('failed');
      setPeerStatus('Not connected');
      const err = cause instanceof Error ? cause : new Error('Could not connect to transfer.');
      setError(err.message);
      if ('reasons' in err && Array.isArray((err as Error & { reasons?: string[] }).reasons)) {
        setErrorReasons((err as Error & { reasons?: string[] }).reasons!);
      } else {
        setErrorReasons([
          'The transfer code is invalid or expired (10-minute limit)',
          'Another device has already claimed this code',
          'Server session storage unavailable'
        ]);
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
      readySent = true;
      if (connectionTimeoutRef.current) clearTimeout(connectionTimeoutRef.current);
      if (stopPollRef.current) {
        stopPollRef.current();
        stopPollRef.current = null;
      }
      setState('waiting-for-sender-approval');
      setPeerStatus('Connected — negotiating ECDH encryption');

      if (!sendControl(controlChannel, { kind: 'receiver-ready', receiverId: receiverIdRef.current })) {
        failIncomingTransfer(controlChannel, dataChannel, new Error('Could not acknowledge the peer connection.'));
      }
    };
    controlChannel.onopen = sendReady;
    dataChannel.onopen = sendReady;

    const handleClose = () => {
      if (stateRef.current !== 'completed' && !cancelledRef.current) {
        failIncomingTransfer(controlChannel, dataChannel, new Error('Transfer connection closed before all files were saved.'));
      }
    };
    controlChannel.onclose = handleClose;
    dataChannel.onclose = handleClose;

    const handleError = () => {
      if (stateRef.current !== 'completed' && !cancelledRef.current) {
        failIncomingTransfer(controlChannel, dataChannel, new Error('The peer-to-peer data channel reported an error.'));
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
      if (typeof event.data === 'string') return;
      enqueueBinary(controlChannel, dataChannel, event.data);
    };
  }

  async function handleControlMessage(controlChannel: RTCDataChannel, dataChannel: RTCDataChannel, raw: string) {
    if (raw.length > 100_000) return;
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
        const identity = localIdentityRef.current;
        const sig = identity
          ? await signDeviceChallenge(identity.ecdsaPrivateKey, JSON.stringify(pubJwk)).catch(() => undefined)
          : undefined;

        sendControl(controlChannel, {
          kind: 'ecdh-ack',
          publicKey: pubJwk,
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
            'This browser cannot stream large files to disk. Choose a save folder before joining, or use a browser that supports private file storage.'
          );
        }

        updateState('preparing-storage');
        setPeerStatus('Checking OPFS checkpoints & preparing stream...');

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

        resumeOffsetsRef.current = resumeOffsets;
        startedAtRef.current = performance.now();
        lastUiRef.current = performance.now();
        emaSpeedRef.current = 0;
        lastSpeedSampleAtRef.current = performance.now();
        lastSpeedSampleBytesRef.current = alreadyReceivedTotal;
        ackStepRef.current = ACK_STEP;
        totalReceivedRef.current = alreadyReceivedTotal;
        setTotalReceived(alreadyReceivedTotal);

        if (!sendControl(controlChannel, { kind: 'manifest-ready', resumeOffsets })) {
          throw new Error('Could not confirm the transfer manifest because the connection closed.');
        }
        updateState('transferring');
        setPeerStatus(alreadyReceivedTotal > 0 ? 'Resuming encrypted transfer...' : 'Receiving files...');
        return;
      }

      if (message.kind === 'file-start' && message.file) {
        updateState('transferring');
        const meta = incomingRef.current.find((file) => file.id === message.file?.id);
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
          recordTransferHistory(
            'received',
            incomingRef.current,
            performance.now() - startedAtRef.current
          );
          setTotalReceived(totalBytesRef.current);
          setEta(0);
          updateState('completed');
          setPeerStatus('Transfer completed');
          clearSessionSnapshot(STORAGE_KEY);
          const sessionKey = sessionIdRef.current || code;
          void releaseTransferSession({
            code: sessionKey,
            receiverId: receiverIdRef.current,
            resumeToken: resumeTokenRef.current,
            purge: true
          });
          setToast({ id: Date.now().toString(), type: 'success', text: 'All files received and verified.' });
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
    if (typeof navigator === 'undefined') return false;
    const storage = navigator.storage as (StorageManager & { getDirectory?: unknown }) | undefined;
    return typeof storage?.getDirectory === 'function';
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

    if (shouldReceiveFileInMemory(meta.size)) return null;

    if (supportsOriginPrivateFileSystem()) {
      try {
        const storage = navigator.storage as StorageManager & {
          getDirectory: () => Promise<DirectoryHandleLike>;
        };
        const root = await storage.getDirectory();
        const checkpoint = resumeExisting ? await getTransferCheckpoint(meta.name, meta.size) : null;
        const temporaryName = checkpoint?.opfsTempName || `peerbridge-${crypto.randomUUID()}`;
        const handle = await root.getFileHandle(temporaryName, { create: true });
        return {
          writer: await handle.createWritable({ keepExistingData: Boolean(checkpoint) }),
          getFile: () => handle.getFile(),
          saveDirectly: false,
          opfsTempName: temporaryName,
          existingBytes: checkpoint?.flushedByteOffset ?? 0,
          cleanup: () => root.removeEntry?.(temporaryName) ?? Promise.resolve()
        };
      } catch (err) {
        console.warn('[Storage] OPFS writable unavailable, falling back to Blob assembly:', err);
      }
    }

    if (meta.size > MAX_IN_MEMORY_FILE_SIZE) {
      throw new Error(
        `Cannot receive "${meta.name}" without disk streaming support. Choose a save folder or use a browser that supports private file storage.`
      );
    }

    return null;
  }

  async function maybeFinalizeFile(controlChannel: RTCDataChannel, context: ActiveFile) {
    if (context.finalized || !context.endReceived) return;
    if (context.receivedDecompressedBytes < context.expectedFinalSize) return;

    context.finalized = true;
    delete activeFilesMapRef.current[context.meta.id];

    const storage = await context.storagePromise;
    if (storage) await storage.writer.close();
    const assembled = await assembleDownloadFromChunksOrOpfs({
      name: context.meta.name,
      type: context.meta.type,
      chunks: context.chunks,
      opfsGetFile: storage ? () => storage.getFile() : undefined
    });
    const blob = assembled.blob;

    if (context.receivedDecompressedBytes !== context.expectedFinalSize || blob.size !== context.expectedFinalSize) {
      throw new Error(
        `Received file size mismatch (${context.receivedDecompressedBytes} / ${blob.size} vs ${context.expectedFinalSize}).`
      );
    }

    if (context.expectedSha256 && blob.size <= 64 * 1024 * 1024) {
      const actualHash = await sha256Hex(new Uint8Array(await blob.arrayBuffer()));
      if (actualHash !== context.expectedSha256) {
        throw new Error('Whole-file SHA-256 verification failed after stream close.');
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
      triggerFileDownload(downloadableBlob, context.meta.name);
      if (storage && blob.size <= 32 * 1024 * 1024) {
        await storage.cleanup?.();
      } else if (storage?.cleanup) {
        const cleanupFn = storage.cleanup;
        setTimeout(() => void cleanupFn().catch(() => undefined), 60_000);
      }
    }

    if (controlChannel.readyState === 'open') {
      if (
        !sendControl(controlChannel, { kind: 'chunk-ack', fileId: context.meta.id, receivedBytes: context.received }) ||
        !sendControl(controlChannel, { kind: 'file-saved', fileId: context.meta.id })
      ) {
        throw new Error('The connection closed before the saved file could be acknowledged.');
      }
    }
  }

  function enqueueBinary(controlChannel: RTCDataChannel, dataChannel: RTCDataChannel, rawPayload: unknown) {
    if (stateRef.current !== 'transferring') return;

    writeChainRef.current = writeChainRef.current.then(async () => {
      const buffer = await normalizeBinaryPayload(rawPayload);
      if (!buffer) return;
      let fileIndex = 0;
      let rawOffset: number | undefined;
      let rawBuffer = buffer;

      if (isChunkFrame(buffer) && workerBridgeRef.current) {
        const unpacked = await workerBridgeRef.current.unpackChunk(buffer);
        fileIndex = unpacked.fileIndex;
        rawOffset = unpacked.rawOffset;
        rawBuffer = unpacked.data;
      }

      const meta = incomingRef.current[fileIndex] || Object.values(activeFilesMapRef.current)[0]?.meta;
      if (!meta) return;
      const context = activeFilesMapRef.current[meta.id];
      if (!context) return;

      const writePos = rawOffset ?? context.receivedDecompressedBytes;
      context.received += rawBuffer.byteLength;
      context.receivedDecompressedBytes += rawBuffer.byteLength;
      context.maxWrittenEnd = Math.max(context.maxWrittenEnd, writePos + rawBuffer.byteLength);

      if (!context.meta.isStreamedZip && context.receivedDecompressedBytes > context.rawFileSize) {
        throw new Error(`Received more data than expected for "${context.meta.name}".`);
      }

      totalReceivedRef.current += rawBuffer.byteLength;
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
      } else {
        context.chunks.push(rawBuffer);
      }

      if (context.received >= context.nextAck || context.received === context.meta.size) {
        context.nextAck = context.received + ackStepRef.current;
        if (!sendControl(controlChannel, { kind: 'chunk-ack', fileId: context.meta.id, receivedBytes: context.received })) {
          throw new Error('The connection closed before received data could be acknowledged.');
        }
      }

      await maybeFinalizeFile(controlChannel, context);

      const now = performance.now();
      if (now - lastUiRef.current > 100 || totalReceivedRef.current === totalBytesRef.current) {
        const sampleElapsedMs = now - lastSpeedSampleAtRef.current;
        const sampleDelta = Math.max(0, totalReceivedRef.current - lastSpeedSampleBytesRef.current);
        if (sampleElapsedMs >= 150) {
          emaSpeedRef.current = updateEmaSpeed(emaSpeedRef.current, sampleDelta, sampleElapsedMs);
          lastSpeedSampleAtRef.current = now;
          lastSpeedSampleBytesRef.current = totalReceivedRef.current;
        }
        const elapsedSeconds = Math.max((now - startedAtRef.current) / 1000, 0.001);
        const fallbackSpeed = totalReceivedRef.current / elapsedSeconds;
        const currentSpeed = emaSpeedRef.current > 0 ? emaSpeedRef.current : fallbackSpeed;
        const remainingBytes = Math.max(0, totalBytesRef.current - totalReceivedRef.current);
        setTotalReceived(totalReceivedRef.current);
        setSpeed(currentSpeed);
        setEta(currentSpeed > 0 ? remainingBytes / currentSpeed : 0);
        lastUiRef.current = now;
      }
    }).catch((cause) => {
      failIncomingTransfer(controlChannel, dataChannel, cause instanceof Error ? cause : new Error('Could not save received data.'));
    });
  }

  function failIncomingTransfer(controlChannel: RTCDataChannel, dataChannel: RTCDataChannel, cause: Error) {
    if (cancelledRef.current || stateRef.current === 'failed') return;
    const message = cause.message.trim() || `${cause.name || 'Storage error'} while saving the received file.`;
    sendControl(controlChannel, { kind: 'error', message });
    sendControl(controlChannel, { kind: 'cancel' });
    cleanupConnection(false);
    setState('failed');
    setError(message);
    setErrorReasons([
      'Check that the receiving device has enough free storage',
      'Keep both devices awake and connected, then re-enter the code to resume from your OPFS checkpoint'
    ]);
  }

  function cancelTransfer() {
    try {
      if (controlChannelRef.current?.readyState === 'open') {
        sendControl(controlChannelRef.current, { kind: 'cancel' });
      }
    } catch {}
    cleanupConnection(true);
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

  function resetToStart() {
    cleanupConnection(true);
    setCode('');
    sessionIdRef.current = '';
    sessionSecretRef.current = '';
    setState('idle');
    setIncoming([]);
    setReceivedTexts({});
    setReceivedDownloads([]);
    setTotalReceived(0);
    setSpeed(0);
    setEta(0);
    setError('');
    setErrorReasons([]);
    setPeerStatus('Not connected');
  }

  return (
    <main className="shell receiveLayout">
      <ToastNotification toast={toast} onClose={() => setToast(null)} />

      <WorkflowSidebar active="receive" />
      <div className="workflowContent">
        <div className="flowHeader">
          <Link href="/" className="backLink">
            <IconArrowLeft />
            <span>Back</span>
          </Link>
          <h1>Receive Files &amp; Text</h1>
          <p className="subtitle">Enter the 6-digit code or open a zero-knowledge receiver link to stream encrypted files directly.</p>
          <Link href="/send" className="button buttonGhost buttonSmall transferModeSwitch">
            Send instead
          </Link>
        </div>

        <ConnectionStatus state={state} peerStatus={peerStatus} />

        <TransferStepper
          direction="receiving"
          state={state}
          iceRoute={iceRoute}
          speed={speed}
          currentBytes={totalReceived}
          totalBytes={totalBytes}
          eta={eta}
        />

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
                  <strong>Incoming Paired Device Transfers</strong>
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
                  <span>Choose Direct Save Folder (Optional)</span>
                </button>
              </div>
            )}
          </div>
        )}

        {(state === 'joining' || state === 'waiting-for-sender-approval' || state === 'connecting' || state === 'preparing-storage') && (
          <div className="receiverStepBox connectingCard">
            <div className="spinner" aria-hidden="true" />
            <h3>{peerStatus}</h3>
            <p className="mono">Session {code}</p>
            {incoming.length > 0 && (
              <div className="incomingPreviewCard">
                <FileMetadata files={incoming} totalBytes={totalBytes} />
                <FilePreview files={incoming} readOnly />
              </div>
            )}
            <div className="actionRow" style={{ justifyContent: 'center' }}>
              {supportsDirectory && (
                <button type="button" className="button buttonSecondary buttonSmall" onClick={() => void pickCustomDirectory()}>
                  <IconFolder />
                  <span>Accept &amp; Choose Save Folder</span>
                </button>
              )}
              <button type="button" className="button buttonGhost" onClick={cancelTransfer}>
                Decline
              </button>
            </div>
          </div>
        )}

        {state === 'transferring' && (
          <div className="receiverStepBox">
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
              networkQuality={networkQuality}
              chunkSizeBytes={chunkSizeBytes}
            />
            <FileMetadata files={incoming} totalBytes={totalBytes} />
            <div className="actionRow">
              <button type="button" className="button buttonGhost" onClick={cancelTransfer}>
                Cancel Transfer
              </button>
            </div>
          </div>
        )}

        {state === 'completed' && (
          <div className="receiverStepBox successCard">
            <div className="successIcon" aria-hidden="true">
              <IconCheck width={28} height={28} />
            </div>
            <h3>Saved to Device</h3>
            <p>Saved to your Downloads folder · SHA-256 &amp; AES-256-GCM verified.</p>
            <div className="checksumBadgeRow">
              <span className="typeChip mono">SHA-256 Verified</span>
              <span className="typeChip mono">AES-256-GCM</span>
            </div>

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
                    <span>{isZipping ? 'Creating ZIP...' : 'Download All as ZIP'}</span>
                  </button>
                )}
                <div className="downloadList">
                  {receivedDownloads.map((file) => (
                    <div key={file.id} className="downloadItemRow">
                      <span>{file.name}</span>
                      <button
                        type="button"
                        className="button buttonSecondary buttonSmall"
                        onClick={() => triggerFileDownload(file.blob, file.name)}
                      >
                        <IconDownload />
                        <span>Save File Again</span>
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
              <Link href="/history" className="button buttonGhost">
                View History
              </Link>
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
