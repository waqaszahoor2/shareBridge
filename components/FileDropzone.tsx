'use client';

import { ChangeEvent, DragEvent, useRef, useState } from 'react';
import { IconFolder, IconUpload } from './Icons';

interface FileDropzoneProps {
  onFilesSelected: (files: File[], fromFolder?: boolean) => void;
  disabled?: boolean;
  maxFiles?: number;
}

export default function FileDropzone({ onFilesSelected, disabled = false, maxFiles = 200 }: FileDropzoneProps) {
  const [isDragOver, setIsDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  function handleDragOver(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    if (disabled) return;
    setIsDragOver(true);
  }

  function handleDragLeave(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsDragOver(false);
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsDragOver(false);
    if (disabled) return;
    const droppedFiles = Array.from(e.dataTransfer.files || []).filter((f) => f.size > 0);
    if (droppedFiles.length > 0) {
      onFilesSelected(droppedFiles.slice(0, maxFiles), false);
    }
  }

  function handleChange(e: ChangeEvent<HTMLInputElement>, fromFolder = false) {
    if (disabled) return;
    const selected = Array.from(e.target.files || []).filter((f) => f.size > 0);
    if (selected.length > 0) {
      onFilesSelected(selected.slice(0, maxFiles), fromFolder);
    }
    e.target.value = '';
  }

  const folderAttrs = { webkitdirectory: '', directory: '' } as Record<string, string>;

  return (
    <div
      className={`dropzone ${isDragOver ? 'dragOver' : ''} ${disabled ? 'disabled' : ''}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onClick={() => !disabled && inputRef.current?.click()}
      role="region"
      aria-label="File dropzone"
      tabIndex={disabled ? -1 : 0}
      onKeyDown={(e) => {
        if (!disabled && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          inputRef.current?.click();
        }
      }}
    >
      <input
        ref={inputRef}
        type="file"
        multiple
        className="hiddenInput"
        onChange={(e) => handleChange(e, false)}
        disabled={disabled}
        aria-hidden="true"
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        className="hiddenInput"
        onChange={(e) => handleChange(e, true)}
        disabled={disabled}
        aria-hidden="true"
        {...folderAttrs}
      />
      <div className="dropzoneIcon" aria-hidden="true">
        <IconUpload width={24} height={24} />
      </div>
      <h3>Drop files here to share</h3>
      <p className="dropzoneSub">or browse files and folders for direct encrypted streaming</p>
      <div className="dropzoneActions">
        <button
          type="button"
          className="button buttonSecondary buttonSmall"
          disabled={disabled}
          onClick={(e) => {
            e.stopPropagation();
            inputRef.current?.click();
          }}
        >
          <IconUpload />
          <span>Select Files</span>
        </button>
        <button
          type="button"
          className="button buttonGhost buttonSmall"
          disabled={disabled}
          onClick={(e) => {
            e.stopPropagation();
            folderInputRef.current?.click();
          }}
        >
          <IconFolder />
          <span>Select Folder (ZIP)</span>
        </button>
      </div>
      <div className="dropzoneMeta mono">
        <span>Up to {maxFiles} files</span>
        <span>·</span>
        <span>Multi-stream &gt;20 MB</span>
      </div>
    </div>
  );
}
