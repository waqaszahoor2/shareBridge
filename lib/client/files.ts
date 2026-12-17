'use client';

import { isCompressibleFile } from '@/lib/webrtc/chunkTransfer';
import type { FileMeta } from '@/lib/types';

// Pure formatting helpers live in transferStats (unit-tested there).
export { formatBytes, formatSpeed, formatTime } from './transferStats';

const categories: Record<string, string> = {
  // Documents & Presentations
  pdf: 'PDF', ppt: 'PowerPoint', pptx: 'PowerPoint', key: 'Presentation', odp: 'Presentation',
  doc: 'Document', docx: 'Document', txt: 'Text', md: 'Markdown', rtf: 'Document', odt: 'Document',
  // Spreadsheets & Data
  xls: 'Excel', xlsx: 'Excel', csv: 'CSV', tsv: 'CSV', ods: 'Spreadsheet',
  json: 'JSON', xml: 'XML', yaml: 'YAML', yml: 'YAML', sql: 'SQL Data', db: 'Database', sqlite: 'Database',
  parquet: 'Data', pkl: 'Model', joblib: 'Model',
  // Images
  jpg: 'Image', jpeg: 'Image', png: 'Image', gif: 'Image', webp: 'Image', svg: 'SVG Image',
  bmp: 'Image', ico: 'Icon', avif: 'Image', heic: 'Image', tiff: 'Image',
  // Archives & Compressed
  zip: 'Archive', rar: 'Archive', '7z': 'Archive', tar: 'Archive', gz: 'Archive', bz2: 'Archive', xz: 'Archive',
  // Code & Web
  js: 'JavaScript', ts: 'TypeScript', jsx: 'React Component', tsx: 'React Component',
  html: 'HTML', css: 'CSS', py: 'Python', cpp: 'C++', c: 'C Code', java: 'Java', rs: 'Rust', go: 'Go Code', php: 'PHP',
  // Audio & Video
  mp4: 'Video', mov: 'Video', mkv: 'Video', avi: 'Video', webm: 'Video',
  mp3: 'Audio', wav: 'Audio', flac: 'Audio', m4a: 'Audio', ogg: 'Audio', aac: 'Audio',
  // Applications & Executables
  exe: 'Application', dmg: 'Disk Image', iso: 'Disk Image', apk: 'Android App', deb: 'Package', rpm: 'Package'
};

export function extensionOf(name: string) {
  const last = name.split('.').pop()?.toLowerCase();
  return last && last !== name.toLowerCase() ? last.replace(/[^a-z0-9]/g, '').slice(0, 12) : '';
}

export function fileCategory(name: string) {
  return categories[extensionOf(name)] ?? 'File';
}

export function fileMeta(file: File): FileMeta {
  return {
    id: crypto.randomUUID(),
    name: file.name.slice(0, 255),
    size: file.size,
    rawFileSize: file.size,
    isCompressed: isCompressibleFile(file.name),
    type: (file.type || 'application/octet-stream').slice(0, 120),
    extension: extensionOf(file.name)
  };
}

export function safeFileName(name: string) {
  const stripped = name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^\.+/, '')
    .trim();
  return (stripped || 'download.bin').slice(0, 180);
}

