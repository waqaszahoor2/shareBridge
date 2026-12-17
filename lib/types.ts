export type PeerRole = 'sender' | 'receiver';

export type SignalType = 'offer' | 'answer' | 'ice' | 'parallel-offer' | 'parallel-answer' | 'parallel-ice' | 'relay-request' | 'transfer-complete';

export type SignalMessage = {
  id: string;
  seq: number;
  type: SignalType;
  payload: unknown;
  sentAt: number;
};

export type FileMeta = {
  id: string;
  name: string;
  size: number;
  rawFileSize: number;
  isCompressed: boolean;
  type: string;
  // Derivable from the file name; not stored server-side anymore.
  extension?: string;
  relativePath?: string;
  isStreamedZip?: boolean;
};

export type IceRouteType = 'lan' | 'direct' | 'relay' | 'server-relay' | 'unknown';

export type TransferState =
  | 'idle'
  | 'selecting'
  | 'creating-session'
  | 'waiting-for-receiver'
  | 'joining'
  | 'connecting'
  | 'waiting-for-sender-approval'
  | 'preparing-storage'
  | 'transferring'
  | 'completed'
  | 'declined'
  | 'cancelled'
  | 'expired'
  | 'failed';

export type ControlMessage =
  | { kind: 'receiver-ready'; receiverId: string }
  | { kind: 'ecdh-init'; publicKey: JsonWebKey; deviceId?: string; deviceName?: string; ecdsaPublicKey?: JsonWebKey; signature?: string }
  | { kind: 'ecdh-ack'; publicKey: JsonWebKey; deviceId?: string; deviceName?: string; ecdsaPublicKey?: JsonWebKey; signature?: string }
  | { kind: 'transfer-approved'; sessionId: string; files: FileMeta[] }
  | { kind: 'manifest'; sessionId: string; files: FileMeta[] }
  | { kind: 'manifest-ready'; resumeOffsets?: Record<string, number> }
  | { kind: 'resume-from'; fileId: string; byteOffset: number; command: string }
  | {
      kind: 'file-start';
      file: FileMeta;
      chunkSize: number;
      rawFileSize?: number;
      isCompressed?: boolean;
      startOffset?: number;
      streamCount?: number;
      isStreamedZip?: boolean;
    }
  | { kind: 'chunk-ack'; fileId: string; receivedBytes: number }
  | { kind: 'file-end'; fileId: string; finalBytes?: number; sha256?: string }
  | { kind: 'file-saved'; fileId: string }
  | { kind: 'all-complete' }
  | { kind: 'pair-request'; deviceId: string; deviceName: string; ecdhPublicKey: JsonWebKey; ecdsaPublicKey: JsonWebKey; fingerprint: string }
  | { kind: 'pair-accepted'; deviceId: string; deviceName: string; ecdhPublicKey: JsonWebKey; ecdsaPublicKey: JsonWebKey; fingerprint: string }
  | { kind: 'cancel'; reason?: string }
  | { kind: 'decline' }
  | { kind: 'error'; message: string };
