import { decryptFramePayload, encryptFramePayload, sha256Bytes } from '@/lib/crypto/sessionCrypto';
import { gunzipBytes, gzipBytes, packChunkFrame, unpackChunkFrame } from '@/lib/webrtc/frameCodec';

type WorkerRequest =
  | { kind: 'set-key'; requestId: number; key: CryptoKey | null }
  | {
      kind: 'pack-file-slice';
      requestId: number;
      file: File;
      fileIndex: number;
      offset: number;
      end: number;
      streamId: number;
      chunkSeq: number;
      compress: boolean;
    }
  | {
      kind: 'pack-raw';
      requestId: number;
      buffer: ArrayBuffer;
      fileIndex: number;
      offset: number;
      streamId: number;
      chunkSeq: number;
      compress: boolean;
    }
  | {
      kind: 'unpack-chunk';
      requestId: number;
      frame: ArrayBuffer;
    };

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

let activeKey: CryptoKey | null = null;

function hashesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function packBuffer(args: {
  rawBuffer: ArrayBuffer;
  fileIndex: number;
  offset: number;
  streamId: number;
  chunkSeq: number;
  compress: boolean;
}) {
  const rawBytes: Uint8Array = new Uint8Array(args.rawBuffer);
  const sha256 = await sha256Bytes(rawBytes);

  let payload: Uint8Array = rawBytes;
  let isCompressed = false;
  if (args.compress && rawBytes.byteLength >= 64 && typeof CompressionStream !== 'undefined') {
    try {
      const gz = await gzipBytes(rawBytes);
      if (gz.byteLength < rawBytes.byteLength) {
        payload = gz;
        isCompressed = true;
      }
    } catch {
      // Fall back to uncompressed payload if CompressionStream fails
    }
  }

  let isEncrypted = false;
  if (activeKey) {
    payload = await encryptFramePayload(activeKey, payload, args.streamId, args.chunkSeq);
    isEncrypted = true;
  }

  const frame = packChunkFrame({
    isCompressed,
    isEncrypted,
    streamId: args.streamId,
    fileIndex: args.fileIndex,
    rawOffset: args.offset,
    rawLength: rawBytes.byteLength,
    sha256,
    payload
  });

  return { frame, rawLength: rawBytes.byteLength };
}

workerScope.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.kind === 'set-key') {
      activeKey = msg.key;
      workerScope.postMessage({ kind: 'ack', requestId: msg.requestId });
      return;
    }

    if (msg.kind === 'pack-file-slice') {
      const rawBuffer = await msg.file.slice(msg.offset, msg.end).arrayBuffer();
      const { frame, rawLength } = await packBuffer({
        rawBuffer,
        fileIndex: msg.fileIndex,
        offset: msg.offset,
        streamId: msg.streamId,
        chunkSeq: msg.chunkSeq,
        compress: msg.compress
      });
      workerScope.postMessage(
        {
          kind: 'packed',
          requestId: msg.requestId,
          fileIndex: msg.fileIndex,
          offset: msg.offset,
          rawLength,
          streamId: msg.streamId,
          frame
        },
        [frame]
      );
      return;
    }

    if (msg.kind === 'pack-raw') {
      const { frame, rawLength } = await packBuffer({
        rawBuffer: msg.buffer,
        fileIndex: msg.fileIndex,
        offset: msg.offset,
        streamId: msg.streamId,
        chunkSeq: msg.chunkSeq,
        compress: msg.compress
      });
      workerScope.postMessage(
        {
          kind: 'packed',
          requestId: msg.requestId,
          fileIndex: msg.fileIndex,
          offset: msg.offset,
          rawLength,
          streamId: msg.streamId,
          frame
        },
        [frame]
      );
      return;
    }

    if (msg.kind === 'unpack-chunk') {
      const { header, payload } = unpackChunkFrame(msg.frame);
      let working = payload;
      if (header.isEncrypted) {
        if (!activeKey) {
          throw new Error('Received encrypted chunk before ECDH session key was established.');
        }
        working = await decryptFramePayload(activeKey, working);
      }
      if (header.isCompressed) {
        if (typeof DecompressionStream === 'undefined') {
          throw new Error('Browser lacks DecompressionStream support for compressed chunk.');
        }
        working = await gunzipBytes(working);
      }

      const actualHash = await sha256Bytes(working);
      if (!hashesEqual(actualHash, header.sha256)) {
        throw new Error('Chunk SHA-256 integrity verification failed.');
      }

      const outBuffer = new ArrayBuffer(working.byteLength);
      new Uint8Array(outBuffer).set(working);

      workerScope.postMessage(
        {
          kind: 'unpacked',
          requestId: msg.requestId,
          fileIndex: header.fileIndex,
          rawOffset: header.rawOffset,
          rawLength: outBuffer.byteLength,
          streamId: header.streamId,
          data: outBuffer
        },
        [outBuffer]
      );
    }
  } catch (err) {
    workerScope.postMessage({
      kind: 'error',
      requestId: msg.requestId,
      message: err instanceof Error ? err.message : 'Worker processing failed.'
    });
  }
};
