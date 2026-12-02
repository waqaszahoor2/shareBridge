'use client';

import { BUFFER_HIGH_WATER_MARK, BUFFER_LOW_THRESHOLD } from './chunkTransfer';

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
    const timeout = window.setTimeout(() => {
      cleanup();
      reject(new Error('Network buffer did not drain in time.'));
    }, 5 * 60_000);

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
      clearTimeout(timeout);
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
