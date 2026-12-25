'use client';

import { decryptFramePayload, encryptFramePayload, sha256Bytes } from '@/lib/crypto/sessionCrypto';
import { gunzipBytes, gzipBytes, packChunkFrame, unpackChunkFrame } from '@/lib/webrtc/frameCodec';

export type PackedChunkResult = {
  fileIndex: number;
  offset: number;
  rawLength: number;
  streamId: number;
  frame: ArrayBuffer;
};

export type UnpackedChunkResult = {
  fileIndex: number;
  rawOffset: number;
  rawLength: number;
  streamId: number;
  data: ArrayBuffer;
};

function hashesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

export class TransferWorkerBridge {
  private worker: Worker | null = null;
  private aesKey: CryptoKey | null = null;
  private nextRequestId = 1;
  private pending = new Map<number, { resolve: (value: unknown) => void; reject: (err: Error) => void }>();

  constructor() {
    if (typeof Worker !== 'undefined') {
      try {
        this.worker = new Worker(new URL('../../workers/transfer.worker.ts', import.meta.url), {
          type: 'module'
        });
        this.worker.onmessage = (event: MessageEvent) => {
          const msg = event.data as { kind: string; requestId: number; message?: string };
          const entry = this.pending.get(msg.requestId);
          if (!entry) return;
          this.pending.delete(msg.requestId);
          if (msg.kind === 'error') {
            entry.reject(new Error(msg.message || 'Worker error'));
          } else {
            entry.resolve(msg);
          }
        };
        this.worker.onerror = () => {
          // Disable worker and seamlessly fall back to main-thread async Web Crypto
          this.terminateWorkerOnly();
        };
      } catch {
        this.worker = null;
      }
    }
  }

  private terminateWorkerOnly() {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    for (const [id, entry] of this.pending.entries()) {
      this.pending.delete(id);
      entry.reject(new Error('Transfer worker restarted; retrying operation.'));
    }
  }

  private callWorker<T>(payload: Record<string, unknown>, transfer: Transferable[] = []): Promise<T> {
    if (!this.worker) {
      return Promise.reject(new Error('Worker unavailable'));
    }
    const requestId = this.nextRequestId++;
    return new Promise<T>((resolve, reject) => {
      // A worker that never answers (stale chunk after deploy, hung
      // script) must not hang the transfer forever: time out and let
      // callers fall back to main-thread crypto. Owner bug 2026-12-26:
      // both sides stuck on Connecting for minutes.
      const timeoutMs = payload.kind === 'set-key' ? 3_000 : 20_000;
      const timer = setTimeout(() => {
        if (this.pending.delete(requestId)) {
          this.terminateWorkerOnly();
          reject(new Error('Transfer worker timed out; using main thread.'));
        }
      }, timeoutMs);
      this.pending.set(requestId, {
        resolve: (v: unknown) => { clearTimeout(timer); resolve(v as T); },
        reject: (err: Error) => { clearTimeout(timer); reject(err); }
      });
      this.worker!.postMessage({ ...payload, requestId }, transfer);
    });
  }

  async setKey(key: CryptoKey | null): Promise<void> {
    this.aesKey = key;
    if (this.worker) {
      try {
        await this.callWorker({ kind: 'set-key', key });
      } catch {
        this.worker = null;
      }
    }
  }

  async packFileSlice(args: {
    file: File;
    fileIndex: number;
    offset: number;
    end: number;
    streamId: number;
    chunkSeq: number;
    compress: boolean;
  }): Promise<PackedChunkResult> {
    if (this.worker) {
      try {
        return await this.callWorker<PackedChunkResult>({
          kind: 'pack-file-slice',
          ...args
        });
      } catch {
        // Fallback if worker fails
      }
    }
    const rawBuffer = await args.file.slice(args.offset, args.end).arrayBuffer();
    return this.packRawFallback(rawBuffer, args.fileIndex, args.offset, args.streamId, args.chunkSeq, args.compress);
  }

  async packRawBuffer(args: {
    buffer: ArrayBuffer;
    fileIndex: number;
    offset: number;
    streamId: number;
    chunkSeq: number;
    compress: boolean;
  }): Promise<PackedChunkResult> {
    if (this.worker) {
      const backup = args.buffer.slice(0);
      try {
        return await this.callWorker<PackedChunkResult>(
          {
            kind: 'pack-raw',
            ...args
          },
          [args.buffer]
        );
      } catch {
        return this.packRawFallback(backup, args.fileIndex, args.offset, args.streamId, args.chunkSeq, args.compress);
      }
    }
    return this.packRawFallback(args.buffer, args.fileIndex, args.offset, args.streamId, args.chunkSeq, args.compress);
  }

  async unpackChunk(frame: ArrayBuffer): Promise<UnpackedChunkResult> {
    if (this.worker) {
      const backup = frame.slice(0);
      try {
        return await this.callWorker<UnpackedChunkResult>(
          {
            kind: 'unpack-chunk',
            frame
          },
          [frame]
        );
      } catch (err) {
        if (err instanceof Error && (err.message.includes('integrity') || err.message.includes('ECDH'))) {
          throw err;
        }
        frame = backup;
      }
    }

    const { header, payload } = unpackChunkFrame(frame);
    let working = payload;
    if (header.isEncrypted) {
      if (!this.aesKey) throw new Error('Received encrypted chunk before ECDH session key was established.');
      working = await decryptFramePayload(this.aesKey, working);
    }
    if (header.isCompressed) {
      working = await gunzipBytes(working);
    }
    const actualHash = await sha256Bytes(working);
    if (!hashesEqual(actualHash, header.sha256)) {
      throw new Error('Chunk SHA-256 integrity verification failed.');
    }
    const outBuffer = new ArrayBuffer(working.byteLength);
    new Uint8Array(outBuffer).set(working);
    return {
      fileIndex: header.fileIndex,
      rawOffset: header.rawOffset,
      rawLength: outBuffer.byteLength,
      streamId: header.streamId,
      data: outBuffer
    };
  }

  private async packRawFallback(
    rawBuffer: ArrayBuffer,
    fileIndex: number,
    offset: number,
    streamId: number,
    chunkSeq: number,
    compress: boolean
  ): Promise<PackedChunkResult> {
    const rawBytes: Uint8Array = new Uint8Array(rawBuffer);
    const sha256 = await sha256Bytes(rawBytes);
    let payload: Uint8Array = rawBytes;
    let isCompressed = false;
    if (compress && rawBytes.byteLength >= 64 && typeof CompressionStream !== 'undefined') {
      try {
        const gz = await gzipBytes(rawBytes);
        if (gz.byteLength < rawBytes.byteLength) {
          payload = gz;
          isCompressed = true;
        }
      } catch {}
    }
    let isEncrypted = false;
    if (this.aesKey) {
      payload = await encryptFramePayload(this.aesKey, payload, streamId, chunkSeq);
      isEncrypted = true;
    }
    const frame = packChunkFrame({
      isCompressed,
      isEncrypted,
      streamId,
      fileIndex,
      rawOffset: offset,
      rawLength: rawBytes.byteLength,
      sha256,
      payload
    });
    return { fileIndex, offset, rawLength: rawBytes.byteLength, streamId, frame };
  }

  dispose() {
    this.terminateWorkerOnly();
  }
}
