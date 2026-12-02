'use client';

import { fileCategory, formatBytes } from '@/lib/client/files';
import type { FileMeta } from '@/lib/types';
import { IconArchive, IconClose, IconFile, IconFileText } from './Icons';

interface FilePreviewProps {
  files: { meta: FileMeta }[] | FileMeta[];
  onRemove?: (id: string) => void;
  readOnly?: boolean;
}

export default function FilePreview({ files, onRemove, readOnly = false }: FilePreviewProps) {
  const items = files.map((item) => ('meta' in item ? item.meta : item));

  if (!items.length) return null;

  return (
    <ul className="fileList" aria-label="Selected file list">
      {items.map((file) => {
        const category = fileCategory(file.name);
        const iconNode = category.includes('Archive') ? (
          <IconArchive />
        ) : category === 'Text' || category === 'Markdown' || category === 'JSON' || category === 'CSV' || category === 'PDF' ? (
          <IconFileText />
        ) : (
          <IconFile />
        );

        return (
          <li key={file.id} className="fileRow">
            <div className="fileRowIcon" title={category}>{iconNode}</div>
            <div className="fileRowMain">
              <span className="fileName">{file.relativePath || file.name}</span>
              <div className="fileRowMeta">
                <span className="fileSize mono">{formatBytes(file.size)}</span>
                <span className="fileType">{file.type || category}</span>
              </div>
            </div>
            {!readOnly && onRemove && (
              <button
                type="button"
                className="removeButton"
                onClick={() => onRemove(file.id)}
                title="Remove file"
                aria-label={`Remove ${file.name}`}
              >
                <IconClose />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
