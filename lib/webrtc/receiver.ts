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

export function triggerFileDownload(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = safeFileName(name);
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  setTimeout(() => anchor.remove(), 1_000);
  // Keep the object URL alive long enough for large downloads to finish
  // reading the blob; revoking early can fail the save on slow devices.
  setTimeout(() => URL.revokeObjectURL(url), 600_000);
}
