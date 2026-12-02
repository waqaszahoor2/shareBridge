import { BUFFER_HIGH_WATER_MARK, BUFFER_LOW_THRESHOLD } from './chunkTransfer';

/**
 * Normalizes binary RTCDataChannel payloads from mobile browsers (Blob)
 * and desktop browsers (ArrayBuffer / TypedArray views) into an ArrayBuffer.
 */
export async function normalizeBinaryPayload(data: unknown): Promise<ArrayBuffer | null> {
  if (data instanceof ArrayBuffer) return data;
  if (typeof Blob !== 'undefined' && data instanceof Blob) {
    return await data.arrayBuffer();
  }
  if (ArrayBuffer.isView(data)) {
    const copy = new ArrayBuffer(data.byteLength);
    new Uint8Array(copy).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    return copy;
  }
  return null;
}

export function sendControl(channel: RTCDataChannel | null | undefined, message: unknown): boolean {
  if (!channel || channel.readyState !== 'open') return false;
  try {
    channel.send(JSON.stringify(message));
    return true;
  } catch (err) {
    console.warn('Control message send skipped (channel not open):', err);
    return false;
  }
}

export async function waitForBuffer(
  channel: RTCDataChannel,
  highWaterMark = BUFFER_HIGH_WATER_MARK,
  lowThreshold = BUFFER_LOW_THRESHOLD
) {
  if (!channel || channel.readyState !== 'open') {
    throw new Error('Transfer connection interrupted (data channel is closed).');
  }
  channel.bufferedAmountLowThreshold = Math.min(lowThreshold, Math.floor(highWaterMark / 2));
  if (channel.bufferedAmount <= highWaterMark) return;

  await new Promise<void>((resolve, reject) => {
    let lastBuffered = channel.bufferedAmount;
    let lastProgressAt = Date.now();
    const STALL_TIMEOUT_MS = 90_000;

    const checkInterval = window.setInterval(() => {
      if (channel.readyState !== 'open') {
        onClose();
        return;
      }
      const current = channel.bufferedAmount;
      if (current <= highWaterMark) {
        onLow();
        return;
      }
      if (current < lastBuffered) {
        lastBuffered = current;
        lastProgressAt = Date.now();
      } else if (Date.now() - lastProgressAt >= STALL_TIMEOUT_MS) {
        cleanup();
        reject(new Error('Network buffer stalled without draining.'));
      }
    }, 2_000);

    const onLow = () => {
      cleanup();
      resolve();
    };

    const onClose = () => {
      cleanup();
      reject(new Error('Transfer channel closed unexpectedly.'));
    };

    const onError = () => {
      cleanup();
      reject(new Error('Transfer channel encountered a network error.'));
    };

    const cleanup = () => {
      clearInterval(checkInterval);
      channel.removeEventListener('bufferedamountlow', onLow);
      channel.removeEventListener('close', onClose);
      channel.removeEventListener('error', onError);
    };

    channel.addEventListener('bufferedamountlow', onLow, { once: true });
    channel.addEventListener('close', onClose, { once: true });
    channel.addEventListener('error', onError, { once: true });
    if (channel.readyState !== 'open') {
      onClose();
    } else if (channel.bufferedAmount <= highWaterMark) {
      onLow();
    }
  });
}
