'use client';

import type { MutableRefObject } from 'react';
import type { FileMeta, IceRouteType } from '@/lib/types';
import { sendControl, waitForBuffer } from './dataChannel';
import {
  BUFFER_HIGH_WATER_MARK,
  BUFFER_LOW_THRESHOLD,
  calculateAdaptiveChunkSize,
  computeContiguousByteRanges,
  isCompressibleFile,
  MULTI_PC_THRESHOLD_BYTES,
  waitForFileSaved
} from './chunkTransfer';
import { sha256Hex } from '@/lib/crypto/sessionCrypto';
import { getIceRoute } from './peerConnection';
import type { TransferWorkerBridge } from './workerBridge';
import { streamFilesAsZip } from './zip';

export type SendFileProgressCallback = (
  fileId: string,
  offset: number,
  totalSent: number,
  speed: number,
  eta: number
) => void;

export type ParallelStreamHandle = {
  pc: RTCPeerConnection;
  channel: RTCDataChannel;
};

export async function sendSelectedFiles(args: {
  files: { file: File; meta: FileMeta }[];
  channel: RTCDataChannel;
  controlChannel: RTCDataChannel;
  pc: RTCPeerConnection;
  ackedRef: MutableRefObject<Record<string, number>>;
  savedRef: MutableRefObject<Record<string, boolean>>;
  isCancelled: () => boolean;
  onFileStart: (fileId: string) => void;
  onProgress: SendFileProgressCallback;
  workerBridge?: TransferWorkerBridge;
  resumeOffsets?: Record<string, number>;
  parallelStreams?: ParallelStreamHandle[];
  zipSourceFiles?: File[];
  onStatsUpdate?: (stats: { route: IceRouteType; rttMs?: number; chunkSize: number; activeStreams: number }) => void;
}) {
  const {
    files,
    channel,
    controlChannel,
    pc,
    ackedRef,
    savedRef,
    isCancelled,
    onFileStart,
    onProgress,
    workerBridge,
    resumeOffsets,
    parallelStreams = [],
    zipSourceFiles,
    onStatsUpdate
  } = args;

  if (channel.readyState !== 'open' || controlChannel.readyState !== 'open') {
    throw new Error('Transfer channels are not connected.');
  }

  const totalBytes = files.reduce((sum, item) => sum + item.file.size, 0);
  const started = performance.now();
  let totalSent = files.reduce((sum, item) => sum + Math.min(item.file.size, resumeOffsets?.[item.meta.id] ?? 0), 0);
  let lastUi = 0;

  const maxMessage = pc.sctp?.maxMessageSize || 262_144;
  let chunkSize = calculateAdaptiveChunkSize(maxMessage);
  let activeStreams = 1;

  const pollStats = async () => {
    try {
      const [stats, route] = await Promise.all([pc.getStats(), getIceRoute(pc)]);
      let rttMs: number | undefined;
      for (const report of stats.values()) {
        const pair = report as RTCIceCandidatePairStats & { selected?: boolean };
        const rtt = pair.currentRoundTripTime;
        if (report.type === 'candidate-pair' && (pair.selected || pair.nominated) && typeof rtt === 'number') {
          rttMs = rtt * 1000;
          chunkSize = calculateAdaptiveChunkSize(maxMessage, rttMs);
          break;
        }
      }
      onStatsUpdate?.({ route, rttMs, chunkSize, activeStreams });
    } catch (error) {
      console.warn('[WebRTC] Could not update adaptive chunk size.', error);
    }
  };

  void pollStats();
  const rttTimer = setInterval(() => void pollStats(), 2_000);

  const reportProgress = (fileId: string, fileOffset: number) => {
    const tick = performance.now();
    if (tick - lastUi > 100 || fileOffset === totalBytes) {
      const elapsedSeconds = Math.max((tick - started) / 1000, 0.001);
      const currentSpeed = totalSent / elapsedSeconds;
      const eta = currentSpeed > 0 ? Math.max(0, (totalBytes - totalSent) / currentSpeed) : 0;
      onProgress(fileId, fileOffset, totalSent, currentSpeed, eta);
      lastUi = tick;
    }
  };

  try {
    for (let fileIndex = 0; fileIndex < files.length; fileIndex += 1) {
      const item = files[fileIndex];
      if (isCancelled()) throw new Error('Transfer cancelled.');

      const startOffset = Math.max(0, Math.min(item.file.size, resumeOffsets?.[item.meta.id] ?? 0));
      ackedRef.current[item.meta.id] = startOffset;
      savedRef.current[item.meta.id] = false;

      if (item.meta.isStreamedZip && zipSourceFiles && zipSourceFiles.length > 0) {
        activeStreams = 1;
        if (
          !sendControl(controlChannel, {
            kind: 'file-start',
            file: item.meta,
            chunkSize,
            rawFileSize: item.meta.rawFileSize ?? item.file.size,
            isCompressed: false,
            startOffset: 0,
            streamCount: 1,
            isStreamedZip: true
          })
        ) {
          throw new Error('Could not start streamed ZIP transfer because the connection closed.');
        }
        onFileStart(item.meta.id);

        let zipOffset = 0;
        let zipSeq = 0;
        const finalBytes = await streamFilesAsZip({
          files: zipSourceFiles,
          isCancelled,
          onChunk: async (chunk) => {
            await waitForBuffer(channel, BUFFER_HIGH_WATER_MARK, BUFFER_LOW_THRESHOLD);
            if (channel.readyState !== 'open') {
              throw new Error('Transfer connection lost. WebRTC data channel was closed.');
            }
            const copy = new ArrayBuffer(chunk.byteLength);
            new Uint8Array(copy).set(chunk);

            if (workerBridge) {
              const packed = await workerBridge.packRawBuffer({
                buffer: copy,
                fileIndex,
                offset: zipOffset,
                streamId: 0,
                chunkSeq: zipSeq++,
                compress: false
              });
              channel.send(packed.frame);
            } else {
              channel.send(copy);
            }
            zipOffset += chunk.byteLength;
            totalSent += chunk.byteLength;
            reportProgress(item.meta.id, zipOffset);
          }
        });

        if (!sendControl(controlChannel, { kind: 'file-end', fileId: item.meta.id, finalBytes })) {
          throw new Error('Could not finish streamed ZIP transfer because the connection closed.');
        }
        await waitForFileSaved(item.meta.id, savedRef.current, isCancelled);
        continue;
      }

      const openParallel = parallelStreams.filter((s) => s.channel.readyState === 'open').map((s) => s.channel);
      const useParallel = Boolean(workerBridge) && item.file.size > MULTI_PC_THRESHOLD_BYTES && openParallel.length > 0;
      const streamChannels = useParallel ? [channel, ...openParallel].slice(0, 4) : [channel];
      activeStreams = streamChannels.length;

      const compressible = isCompressibleFile(item.meta.name);
      if (
        !sendControl(controlChannel, {
          kind: 'file-start',
          file: item.meta,
          chunkSize,
          rawFileSize: item.meta.rawFileSize ?? item.file.size,
          isCompressed: compressible,
          startOffset,
          streamCount: activeStreams
        })
      ) {
        throw new Error('Could not start file transfer because the connection closed.');
      }
      onFileStart(item.meta.id);

      const ranges = computeContiguousByteRanges(item.file.size, startOffset, activeStreams);
      let fileBytesTransferred = startOffset;

      await Promise.all(
        ranges.map(async (range) => {
          const streamChannel = streamChannels[range.streamId] || channel;
          let offset = range.start;
          let chunkSeq = 0;

          while (offset < range.end) {
            if (isCancelled()) throw new Error('Transfer cancelled.');
            await waitForBuffer(streamChannel, BUFFER_HIGH_WATER_MARK, BUFFER_LOW_THRESHOLD);

            if (streamChannel.readyState !== 'open') {
              throw new Error('Transfer connection lost. WebRTC data channel was closed.');
            }

            const end = Math.min(offset + chunkSize, range.end);
            if (workerBridge) {
              const packed = await workerBridge.packFileSlice({
                file: item.file,
                fileIndex,
                offset,
                end,
                streamId: range.streamId,
                chunkSeq: chunkSeq++,
                compress: compressible
              });
              if (streamChannel.readyState !== 'open') {
                throw new Error('Transfer connection lost. WebRTC data channel was closed.');
              }
              try {
                streamChannel.send(packed.frame);
              } catch {
                throw new Error('Transfer connection lost while sending file data.');
              }
            } else {
              const buffer = await item.file.slice(offset, end).arrayBuffer();
              if (streamChannel.readyState !== 'open') {
                throw new Error('Transfer connection lost. WebRTC data channel was closed.');
              }
              try {
                streamChannel.send(buffer);
              } catch {
                throw new Error('Transfer connection lost while sending file data.');
              }
            }

            const delta = end - offset;
            offset = end;
            fileBytesTransferred += delta;
            totalSent += delta;
            reportProgress(item.meta.id, fileBytesTransferred);
          }
        })
      );

      let fileSha256: string | undefined;
      if (item.file.size <= 64 * 1024 * 1024) {
        try {
          fileSha256 = await sha256Hex(new Uint8Array(await item.file.arrayBuffer()));
        } catch {}
      }

      if (!sendControl(controlChannel, { kind: 'file-end', fileId: item.meta.id, finalBytes: item.file.size, sha256: fileSha256 })) {
        throw new Error('Could not finish file transfer because the connection closed.');
      }
      await waitForFileSaved(item.meta.id, savedRef.current, isCancelled);
    }

    if (!sendControl(controlChannel, { kind: 'all-complete' })) {
      throw new Error('Could not confirm transfer completion because the connection closed.');
    }
  } finally {
    clearInterval(rttTimer);
  }
}
