'use client';

import type { FileMeta } from '@/lib/types';
import { safeFileName } from '@/lib/client/files';
import { isCompressibleFile } from '@/lib/webrtc/chunkTransfer';

export function validateIncomingManifest(files: unknown): FileMeta[] {
  if (!Array.isArray(files) || files.length === 0 || files.length > 200) {
    throw new Error('Sender provided an invalid file list.');
  }
  return files.map((item) => {
    const value = item as Partial<FileMeta>;
    if (
      typeof value.id !== 'string' || value.id.length > 80 ||
      typeof value.name !== 'string' || value.name.length === 0 || value.name.length > 255 ||
      typeof value.size !== 'number' || !Number.isSafeInteger(value.size) || value.size <= 0 || value.size > 50 * 1024 ** 3
    ) {
      throw new Error('Sender provided invalid file metadata.');
    }
    const rawFileSize =
      typeof value.rawFileSize === 'number' && Number.isSafeInteger(value.rawFileSize) && value.rawFileSize > 0
        ? value.rawFileSize
        : value.size;
    return {
      id: value.id,
      name: value.name,
      size: value.size,
      rawFileSize,
      isCompressed: typeof value.isCompressed === 'boolean' ? value.isCompressed : isCompressibleFile(value.name),
      type: typeof value.type === 'string' ? value.type.slice(0, 120) : 'application/octet-stream',
      extension: typeof value.extension === 'string' ? value.extension.slice(0, 12) : '',
      ...(typeof value.relativePath === 'string' ? { relativePath: value.relativePath.slice(0, 512) } : {}),
      ...(value.isStreamedZip === true ? { isStreamedZip: true } : {})
    };
  });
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
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
