'use client';

import type { FileMeta } from '@/lib/types';
import { safeFileName } from '@/lib/client/files';
import { isCompressibleFile } from '@/lib/webrtc/chunkTransfer';
import { validateFileManifest } from '@/lib/relay/protocol';

export function validateIncomingManifest(files: unknown): FileMeta[] {
  const manifest = validateFileManifest(files);
  if (!manifest) throw new Error('Sender provided an invalid file list.');
  return manifest.map((file) => ({
    ...file,
    isCompressed: file.isCompressed || isCompressibleFile(file.name)
  }));
}

/**
 * Single download mechanism for BOTH the manual Download button and
 * auto-download on receipt, so the two can never diverge.
 *
 * Auto-download has no user gesture, so it must be maximally compatible:
 * a real <a download> in the DOM (not display:none — some browsers ignore
 * clicks on hidden anchors), clicked synchronously, and left in place
 * long enough for the browser to start reading the blob. Returns true
 * when the click was dispatched; browsers give no signal if they then
 * block it, so callers must not claim the file was "saved".
 */
export function triggerFileDownload(blob: Blob, name: string): boolean {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = safeFileName(name);
  anchor.rel = 'noopener';
  anchor.dataset.testid = 'file-download-trigger';
  // Visually hidden but rendered: display:none anchors are dropped by
  // some browsers when clicked programmatically without a gesture.
  anchor.style.position = 'fixed';
  anchor.style.left = '-9999px';
  anchor.style.top = '0';
  anchor.style.opacity = '0';
  anchor.style.pointerEvents = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  // Keep anchor + object URL alive while the browser starts/finishes
  // reading the blob; removing/revoking early can fail large saves.
  setTimeout(() => anchor.remove(), 60_000);
  setTimeout(() => URL.revokeObjectURL(url), 600_000);
  return true;
}
