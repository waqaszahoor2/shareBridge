'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { fileMeta } from '@/lib/client/files';
import { consumePendingTransferFiles } from '@/lib/client/pendingFiles';
import { readSettings } from '@/lib/client/settings';
import {
  approveSession,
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
import { MULTI_PC_THRESHOLD_BYTES } from '@/lib/webrtc/chunkTransfer';
import { sendSelectedFiles, type ParallelStreamHandle } from '@/lib/webrtc/sender';
import { TransferWorkerBridge } from '@/lib/webrtc/workerBridge';
import {
  deriveDiscoveryHash,
  deriveSessionAesKey,
  exportPublicKeyJwk,
  generateEcdhKeyPair,
  generateSessionSecret,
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
import { recordTransferHistory } from '@/lib/client/history';
import { useWakeLock } from '@/lib/client/useWakeLock';
import type { FileMeta, IceRouteType, NetworkQuality, SignalMessage, TransferState } from '@/lib/types';

import ConnectionStatus from './ConnectionStatus';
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
import TransferStepper from './TransferStepper';
import WorkflowSidebar from './WorkflowSidebar';

type Selected = { file: File; meta: FileMeta };

const MAX_FILES = 200;
const SENDER_STORAGE_KEY = 'peerbridge_sender_session';

export default function SendFlow() {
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
  const [networkQuality, setNetworkQuality] = useState<NetworkQuality>('medium');
  const [chunkSizeBytes, setChunkSizeBytes] = useState(64 * 1024);
  const [pairedDevices, setPairedDevices] = useState<PairedDevice[]>([]);
  const [remotePeerDevice, setRemotePeerDevice] = useState<PairedDevice | null>(null);
  const [pairSaved, setPairSaved] = useState(false);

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

  const totalBytes = useMemo(() => selected.reduce((sum, item) => sum + item.file.size, 0), [selected]);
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
      if (remaining === 0 && (stateRef.current === 'waiting-for-receiver' || stateRef.current === 'connecting' || stateRef.current === 'waiting-for-sender-approval')) {
        cleanupConnection();
        setState('expired');
        setPeerStatus('Transfer code expired');
        setError('Transfer code expired before receiver connected.');
        setErrorReasons(['Code TTL reached (10 minutes)', 'Please generate a new code']);
        clearSessionSnapshot(SENDER_STORAGE_KEY);
      }
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);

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

    const handleBeforeUnload = () => {
      if (stateRef.current === 'waiting-for-receiver' || stateRef.current === 'waiting-for-sender-approval') {
        if (sessionIdRef.current && sessionTokenRef.current) {
          const payload = JSON.stringify({ code: sessionIdRef.current, token: sessionTokenRef.current, purge: true });
          if (typeof navigator !== 'undefined' && navigator.sendBeacon) {
            navigator.sendBeacon('/api/session/release', payload);
          }
        }
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);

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
          };
          if (parsed.code && parsed.token && parsed.expiresAt > Date.now()) {
            setCode(parsed.code);
            codeRef.current = parsed.code;
            sessionIdRef.current = parsed.sessionId || parsed.code;
            if (parsed.sessionSecret) {
              sessionSecretRef.current = parsed.sessionSecret;
              setSessionSecret(parsed.sessionSecret);
            }
            sessionTokenRef.current = parsed.token;
            setExpiresAt(parsed.expiresAt);
            if (Array.isArray(parsed.files) && parsed.files.length > 0) {
              setSelected(parsed.files.map((meta) => ({ file: new File([], meta.name, { type: meta.type }), meta })));
            }
            setState('waiting-for-receiver');
            setPeerStatus('Waiting for receiver');
            resumeSenderStatusPolling(sessionIdRef.current, parsed.token);
          }
        }
      } catch {}
    }

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      cleanupConnection();
    };
  }, []);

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
    channelRef.current = null;
    controlChannelRef.current = null;
    pcRef.current = null;
  }

  function addFiles(files: File[], fromFolder = false) {
    setError('');
    setErrorReasons([]);
    const usable = files.filter((f) => f.size > 0);
    if (!usable.length) return;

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
    manifestSentRef.current = false;
    ecdhInitiatedRef.current = false;
    resumeOffsetsRef.current = {};
    setPairSaved(false);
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
        setPeerStatus(`Encrypted invite sent to ${targetPairedDevice.deviceName}`);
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
      setError(err.message);
      setErrorReasons([
        'Server unavailable or network unreachable',
        'Redis session store error in production',
        'Invalid file selection payload'
      ]);
    }
  }

  async function spawnParallelConnections(sessionKey: string, count: number) {
    const handles: ParallelStreamHandle[] = [];
    for (let index = 0; index < count; index += 1) {
      try {
        const pPc = await createPeerConnection();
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
    if (manifestSentRef.current || isApproving) return;
    const sessionKey = sessionIdRef.current || code;

    stopStatusPollRef.current?.();
    stopStatusPollRef.current = null;
    setIsApproving(true);
    manifestSentRef.current = true;
    ecdhInitiatedRef.current = false;
    setPrepProgress(10);
    setPeerStatus('Approving transfer & starting receiver stream...');

    try {
      await approveSession({ code: sessionKey, token: sessionTokenRef.current });
      setPrepProgress(30);

      setState('connecting');
      setPeerStatus('Connecting WebRTC peer...');

      const workerBridge = new TransferWorkerBridge();
      workerBridgeRef.current = workerBridge;

      const pc = await createPeerConnection();
      pcRef.current = pc;
      const controlChannel = pc.createDataChannel('peerbridge-control', { negotiated: true, id: 0, ordered: true });
      const dataChannel = pc.createDataChannel('peerbridge-data', { negotiated: true, id: 1, ordered: true });
      dataChannel.binaryType = 'arraybuffer';
      controlChannelRef.current = controlChannel;
      channelRef.current = dataChannel;

      connectionTimeoutRef.current = setTimeout(() => {
        if (stateRef.current === 'connecting') {
          const relayEnabled = readSettings().allowRelayFallback;
          cleanupConnection();
          setState('failed');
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
          code: sessionKey,
          role: 'sender',
          token: sessionTokenRef.current,
          type: 'ice',
          payload: event.candidate.toJSON()
        }).catch((cause) => {
          if (cancelledRef.current) return;
          setError(cause instanceof Error ? cause.message : 'Could not send an ICE candidate.');
          setErrorReasons(['WebRTC network negotiation could not reach the signaling service.']);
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
        setPeerStatus('Network changed — restarting ICE path...');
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
          console.warn('[WebRTC] ICE restart failed:', err);
        }
      };

      pc.oniceconnectionstatechange = () => {
        if (iceRestartTimerRef.current) {
          clearTimeout(iceRestartTimerRef.current);
          iceRestartTimerRef.current = null;
        }
        if (pc.iceConnectionState === 'disconnected') {
          iceRestartTimerRef.current = setTimeout(() => {
            if (pcRef.current === pc && (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed')) {
              void triggerIceRestart();
            }
          }, 2_000);
        } else if (pc.iceConnectionState === 'failed') {
          void triggerIceRestart();
        }
      };

      pc.onconnectionstatechange = () => {
        const status = pc.connectionState;
        if (status === 'connected') {
          void getIceRoute(pc)
            .then((route) => {
              if (pcRef.current !== pc) return;
              setIceRoute(route);
              setPeerStatus(
                route === 'relay'
                  ? 'Encrypted Relay · connected'
                  : route === 'lan'
                    ? 'Direct LAN · ultra fast'
                    : route === 'direct'
                      ? 'Direct P2P · connected'
                      : 'Peer connected'
              );
            })
            .catch(() => {
              if (pcRef.current === pc) setPeerStatus('Peer connected');
            });
        }
        if (status === 'failed') {
          setPeerStatus('Connection interrupted');
          if (stateRef.current === 'transferring' || stateRef.current === 'waiting-for-sender-approval' || stateRef.current === 'connecting') {
            const relayEnabled = readSettings().allowRelayFallback;
            cleanupConnection();
            setState('failed');
            setError('The WebRTC connection was interrupted.');
            setErrorReasons(
              relayEnabled
                ? [
                    'The direct network path failed and the TURN relay may be unavailable',
                    'Configure a reachable TURN server with TURN_URLS and TURN_SECRET, or static NEXT_PUBLIC_TURN_* credentials'
                  ]
                : isRelayDisabledErrorReasons()
            );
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
        if (connectionTimeoutRef.current) clearTimeout(connectionTimeoutRef.current);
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
        if (stateRef.current !== 'completed' && !cancelledRef.current) {
          cleanupConnection();
          updateState('failed');
          setPeerStatus('Transfer channel closed');
          setError('The connection closed before the transfer completed.');
        }
      };
      controlChannel.onclose = handleChannelClose;
      dataChannel.onclose = handleChannelClose;

      const handleChannelError = () => {
        if (stateRef.current === 'completed' || cancelledRef.current) return;
        cleanupConnection();
        updateState('failed');
        setError('The peer-to-peer data channel reported an error.');
      };
      controlChannel.onerror = handleChannelError;
      dataChannel.onerror = handleChannelError;

      stopPollRef.current = startSignalSubscription(
        { code: sessionKey, role: 'sender', token: sessionTokenRef.current },
        handleSignal,
        (pollError) => {
          if (
            !cancelledRef.current &&
            (stateRef.current === 'connecting' || stateRef.current === 'idle')
          ) {
            setError(pollError.message);
          }
        }
      );

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await new Promise((resolve) => setTimeout(resolve, 150));
      const initialOffer = pc.localDescription;
      if (!initialOffer) throw new Error('Could not prepare the WebRTC offer.');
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
      if (!cancelledRef.current) {
        cleanupConnection();
        setState('failed');
        const err = cause instanceof Error ? cause : new Error('Receiver approval failed.');
        setError(err.message);
        setErrorReasons(
          'reasons' in err && Array.isArray((err as Error & { reasons?: string[] }).reasons)
            ? (err as Error & { reasons: string[] }).reasons
            : ['Could not approve the session or send the WebRTC offer.', 'Check the server connection and try again.']
        );
      }
    }
  }

  async function handleSenderControlMessage(controlChannel: RTCDataChannel, raw: string) {
    try {
      const message = JSON.parse(raw) as {
        kind?: string;
        fileId?: string;
        receivedBytes?: number;
        byteOffset?: number;
        resumeOffsets?: Record<string, number>;
        publicKey?: JsonWebKey;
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
        const remotePub = await importEcdhPublicKey(message.publicKey);
        const aesKey = await deriveSessionAesKey(
          ecdhPairRef.current.privateKey,
          remotePub,
          sessionSecretRef.current || undefined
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
              deviceName: message.deviceName || 'Peer Browser',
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
          cleanupConnection();
          updateState('failed');
          setError('Could not send the approved file list to the receiver.');
        }
        return;
      }

      if (message.kind === 'resume-from' && message.fileId && typeof message.byteOffset === 'number') {
        resumeOffsetsRef.current[message.fileId] = Math.max(0, message.byteOffset);
        return;
      }

      if (message.kind === 'manifest-ready') {
        if (message.resumeOffsets) {
          Object.assign(resumeOffsetsRef.current, message.resumeOffsets);
        }
        void startFileTransmission();
        return;
      }

      if (message.kind === 'error') {
        cancelledRef.current = true;
        cleanupConnection();
        updateState('failed');
        setError(message.message || 'The receiver could not save the incoming file.');
        setErrorReasons([
          'Check available storage on the receiving device',
          'Retry the transfer after confirming the receiver can save large files'
        ]);
        return;
      }

      if (message.kind === 'decline' || message.kind === 'cancel') {
        cancelledRef.current = true;
        cleanupConnection();
        if (stateRef.current !== 'failed') {
          setState(message.kind === 'decline' ? 'declined' : 'cancelled');
          setPeerStatus(message.kind === 'decline' ? 'Receiver declined transfer' : 'Receiver cancelled transfer');
        }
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
    setPeerStatus('Receiver rejected by sender');
  }

  async function startFileTransmission() {
    if (sendingRef.current) return;
    sendingRef.current = true;
    const channel = channelRef.current;
    const controlChannel = controlChannelRef.current;
    const pc = pcRef.current;

    if (!channel || !controlChannel || !pc || channel.readyState !== 'open' || controlChannel.readyState !== 'open') {
      sendingRef.current = false;
      setIsApproving(false);
      setError('Transfer channels are not connected.');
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
        workerBridge: workerBridgeRef.current ?? undefined,
        resumeOffsets: resumeOffsetsRef.current,
        parallelStreams: parallelStreamsRef.current,
        zipSourceFiles: streamAsZip ? selected.map((s) => s.file) : undefined,
        isCancelled: () => cancelledRef.current,
        onFileStart: (fileId) => {
          const item = filesToSend.find((s) => s.meta.id === fileId);
          if (item) setActiveFileName(item.meta.name);
        },
        onProgress: (_id, _offset, totalSent, currentSpeed, currentEta) => {
          setSentBytes(totalSent);
          setSpeed(currentSpeed);
          setEta(currentEta);
        },
        onStatsUpdate: ({ route, rttMs: measuredRtt, chunkSize: activeChunk, activeStreams: streams, networkQuality: quality }) => {
          setIceRoute(route);
          setRttMs(measuredRtt);
          setActiveStreams(streams);
          setChunkSizeBytes(activeChunk);
          setNetworkQuality(quality);
        }
      });

      recordTransferHistory(
        'sent',
        manifestFiles,
        Date.now() - transferStartedAtRef.current
      );
      updateState('completed');
      setPeerStatus('All files transferred successfully');
      clearSessionSnapshot(SENDER_STORAGE_KEY);

      const sessionKey = sessionIdRef.current || code;
      fetch('/api/session/release', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: sessionKey, token: sessionTokenRef.current, purge: true })
      }).catch(() => undefined);
      setToast({ id: Date.now().toString(), type: 'success', text: 'All files sent successfully.' });
    } catch (cause) {
      if (!cancelledRef.current) {
        cleanupConnection();
        setState('failed');
        setError(cause instanceof Error ? cause.message : 'File transfer failed.');
      }
    } finally {
      sendingRef.current = false;
      setIsApproving(false);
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
            <span>Back</span>
          </Link>
          <h1>Send Files &amp; Text</h1>
          <p className="subtitle">Select files, folders, or text snippets to generate a zero-knowledge transfer session.</p>
          <Link href="/receive" className="button buttonGhost buttonSmall transferModeSwitch">
            Receive instead
          </Link>
        </div>

        <ConnectionStatus state={state} peerStatus={peerStatus} sendMode={sendMode} />

        <TransferStepper
          direction="sending"
          state={state}
          iceRoute={iceRoute}
          speed={speed}
          currentBytes={sentBytes}
          totalBytes={totalBytes}
          eta={eta}
        />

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
                {selected.length > 1 && sendMode === 'files' && (
                  <label className="zipStreamToggle">
                    <input
                      type="checkbox"
                      checked={streamAsZip}
                      onChange={(e) => setStreamAsZip(e.target.checked)}
                    />
                    <IconFolder />
                    <span>Stream as single ZIP archive (zero RAM spike)</span>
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
                      <strong>Paired Devices — 1-Click Send</strong>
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
            <h3>Deriving Zero-Knowledge Session...</h3>
            <p>Generating 32-byte client secret and registering SHA-256 discovery hash.</p>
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
            <div className="actionRow">
              <button type="button" className="button buttonGhost" onClick={resetToStart}>
                Cancel Session
              </button>
            </div>
          </div>
        )}

        {state === 'waiting-for-sender-approval' && (
          <div className="senderStepBox approvalCard">
            <h3>Receiver Connected</h3>
            <p>A receiver device joined session <strong className="mono">{code}</strong>. Approve to start ECDH key exchange and encrypted streaming.</p>
            <FileMetadata files={selected} totalBytes={totalBytes} sendMode={sendMode} />
            <FilePreview files={selected} readOnly />

            {isApproving && (
              <div className="prepStatusCard" role="status">
                <div className="prepHeader">
                  <span className="spinner" aria-hidden="true" />
                  <strong>Establishing Encrypted Channel ({prepProgress}%)...</strong>
                </div>
                <div className="prepProgressBar">
                  <div className="prepProgressFill" style={{ width: `${prepProgress}%` }} />
                </div>
                <div className="prepChecklist">
                  <span>Receiver verified</span>
                  <span>ECDH P-256 key exchange in progress</span>
                  <span>Initializing Web Worker stream...</span>
                </div>
              </div>
            )}

            <div className="approvalButtons">
              <button
                type="button"
                className="button buttonPrimary"
                onClick={() => void approveReceiver()}
                disabled={isApproving}
              >
                {isApproving ? (
                  <>
                    <span className="spinner" aria-hidden="true" /> Approve &amp; Send Files
                  </>
                ) : (
                  <>
                    <IconCheck />
                    <span>Approve &amp; Send Files</span>
                  </>
                )}
              </button>
              <button type="button" className="button buttonGhost" onClick={declineReceiver} disabled={isApproving}>
                <IconClose />
                <span>Decline</span>
              </button>
            </div>
          </div>
        )}

        {state === 'connecting' && (
          <div className="senderStepBox connectingCard">
            <div className="spinner" aria-hidden="true" />
            <h3>Negotiating WebRTC &amp; ECDH Keys...</h3>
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
              networkQuality={networkQuality}
              chunkSizeBytes={chunkSizeBytes}
            />
            <div className="actionRow">
              <button type="button" className="button buttonGhost" onClick={() => {
                if (controlChannelRef.current?.readyState === 'open') {
                  sendControl(controlChannelRef.current, { kind: 'cancel' });
                }
                cleanupConnection();
                setState('cancelled');
                setPeerStatus('Transfer cancelled');
              }}>
                Cancel Transfer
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
            <p>All files were encrypted with AES-256-GCM and delivered directly to the receiver. Signaling keys have been purged.</p>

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
              <Link href="/history" className="button buttonGhost">
                View History
              </Link>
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
