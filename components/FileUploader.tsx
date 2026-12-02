'use client';

import { ChangeEvent, useRef } from 'react';
import { IconFolder, IconUpload } from './Icons';

interface FileUploaderProps {
  onFilesSelected: (files: File[], fromFolder?: boolean) => void;
  disabled?: boolean;
  buttonText?: string;
  allowFolder?: boolean;
}

export default function FileUploader({
  onFilesSelected,
  disabled = false,
  buttonText = 'Select Files',
  allowFolder = false
}: FileUploaderProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const folderAttrs = { webkitdirectory: '', directory: '' } as Record<string, string>;

  function handleChange(event: ChangeEvent<HTMLInputElement>, fromFolder = false) {
    const files = Array.from(event.target.files || []).filter((f) => f.size > 0);
    if (files.length > 0) {
      onFilesSelected(files, fromFolder);
    }
    event.target.value = '';
  }

  return (
    <div className="fileUploader">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hiddenInput"
        onChange={(e) => handleChange(e, false)}
        disabled={disabled}
      />
      <button
        type="button"
        className="button buttonSecondary buttonSmall"
        disabled={disabled}
        onClick={() => fileInputRef.current?.click()}
      >
        <IconUpload />
        <span>{buttonText}</span>
      </button>
      {allowFolder && (
        <>
          <input
            ref={folderInputRef}
            type="file"
            multiple
            className="hiddenInput"
            onChange={(e) => handleChange(e, true)}
            disabled={disabled}
            {...folderAttrs}
          />
          <button
            type="button"
            className="button buttonGhost buttonSmall"
            disabled={disabled}
            onClick={() => folderInputRef.current?.click()}
          >
            <IconFolder />
            <span>Add Folder</span>
          </button>
        </>
      )}
    </div>
  );
}
