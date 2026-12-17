'use client';

import { FormEvent, useRef, useState, type DragEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { setPendingTransferFiles } from '@/lib/client/pendingFiles';
import { parseJoinInput } from '@/lib/crypto/sessionCrypto';
import { formatTransferCode, normalizeTransferCode } from '@/lib/utils/transferCode';
import { IconFileText, IconQrCode, IconUpload } from './Icons';

export default function LandingTransferCard() {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [activeTab, setActiveTab] = useState<'send' | 'receive'>('send');
  const [isDragOver, setIsDragOver] = useState(false);
  const [joinValue, setJoinValue] = useState('');
  const [joinError, setJoinError] = useState('');

  function handleFiles(files: File[]) {
    const usable = files;
    if (!usable.length) return;
    setPendingTransferFiles(usable);
    router.push('/send');
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsDragOver(false);
    const dropped = Array.from(e.dataTransfer.files || []);
    if (dropped.length) handleFiles(dropped);
  }

  function handleCodeInputChange(raw: string) {
    setJoinError('');
    if (raw.includes('http') || raw.length > 10) {
      setJoinValue(raw);
      return;
    }
    const digits = normalizeTransferCode(raw);
    setJoinValue(formatTransferCode(digits));
  }

  function handleReceiveSubmit(e: FormEvent) {
    e.preventDefault();
    const parsed = parseJoinInput(joinValue);
    if (parsed.kind === 'invalid') {
      setJoinError('Enter a 6-digit code or paste a Share Bridge receiver link.');
      return;
    }
    // Secrets go in the fragment so they never reach server logs.
    router.push(
      parsed.kind === 'secret'
        ? `/receive#secret=${encodeURIComponent(parsed.secret)}`
        : `/receive?code=${encodeURIComponent(parsed.shortCode)}`
    );
  }

  return (
    <div className="transferCard" aria-label="Quick transfer workspace">
      <div className="transferCardTabs" role="tablist" aria-label="Transfer mode">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'send'}
          className={`cardTab ${activeTab === 'send' ? 'cardTabActive' : ''}`}
          onClick={() => setActiveTab('send')}
        >
          Send
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'receive'}
          className={`cardTab ${activeTab === 'receive' ? 'cardTabActive' : ''}`}
          onClick={() => setActiveTab('receive')}
        >
          Receive
        </button>
      </div>

      {activeTab === 'send' ? (
        <div className="transferCardBody">
          <div
            className={`cardDropzone ${isDragOver ? 'dragOver' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragOver(true);
            }}
            onDragLeave={(e) => {
              e.preventDefault();
              setIsDragOver(false);
            }}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            aria-label="Drop files to send"
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hiddenInput"
              onChange={(e) => {
                const picked = Array.from(e.target.files || []);
                if (picked.length) handleFiles(picked);
                e.target.value = '';
              }}
            />
            <div className="cardDropIcon" aria-hidden="true">
              <IconUpload width={20} height={20} />
            </div>
            <strong>Drop files to send</strong>
            <span>or click to browse · end-to-end encrypted</span>
          </div>

          <div className="cardDivider"><span>or enter a code to receive</span></div>

          <form onSubmit={handleReceiveSubmit} className="inlineJoinRow" noValidate>
            <input
              type="text"
              inputMode="numeric"
              className="inlineCodeInput mono"
              value={joinValue}
              onChange={(e) => handleCodeInputChange(e.target.value)}
              placeholder="000-000"
              aria-label="6-digit transfer code"
            />
            <button type="submit" className="button buttonPrimary buttonSmall">
              Join
            </button>
          </form>
          {joinError && <p className="inlineError">{joinError}</p>}

          <div className="cardFooterActions">
            <Link href="/send?mode=text" className="cardActionLink">
              <IconFileText />
              <span>Share Text</span>
            </Link>
            <Link href="/receive" className="cardActionLink">
              <IconQrCode />
              <span>Receive with Code</span>
            </Link>
          </div>
        </div>
      ) : (
        <div className="transferCardBody">
          <form onSubmit={handleReceiveSubmit} className="cardReceiveForm" noValidate>
            <label htmlFor="landingCodeInput" className="inputLabel">
              Enter 6-digit code or zero-knowledge link
            </label>
            <input
              id="landingCodeInput"
              type="text"
              className="inlineCodeInput inlineCodeInputLarge mono"
              value={joinValue}
              onChange={(e) => handleCodeInputChange(e.target.value)}
              placeholder="000-000"
              autoFocus
            />
            {joinError && <p className="inlineError">{joinError}</p>}
            <button type="submit" className="button buttonPrimary buttonFull">
              Connect &amp; Receive
            </button>
          </form>

          <div className="cardFooterActions">
            <Link href="/receive" className="cardActionLink">
              <IconQrCode />
              <span>Open Full Receiver</span>
            </Link>
            <Link href="/send" className="cardActionLink">
              <IconUpload />
              <span>Send Files</span>
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
