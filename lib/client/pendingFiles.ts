'use client';

let pendingFiles: File[] = [];

export function setPendingTransferFiles(files: File[]) {
  pendingFiles = files;
}

export function consumePendingTransferFiles(): File[] {
  const copy = pendingFiles;
  pendingFiles = [];
  return copy;
}
