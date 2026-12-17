'use client';

import { useEffect, useState } from 'react';
import { buildReceiverDeepLink } from '@/lib/crypto/sessionCrypto';
import { formatTransferCode, normalizeTransferCode } from '@/lib/utils/transferCode';
import { IconCheck, IconCopy, IconLink, IconQrCode } from './Icons';
import QrCodeCanvas from './QrCodeCanvas';

interface TransferCodeProps {
  code: string;
  sessionSecret?: string;
  secondsLeft: number;
  onCopySuccess?: (label?: string) => void;
}

export default function TransferCode({ code, sessionSecret, secondsLeft, onCopySuccess }: TransferCodeProps) {
  const [copiedType, setCopiedType] = useState<'code' | 'link' | null>(null);
  const [showQr, setShowQr] = useState(true);
  const [origin, setOrigin] = useState('');

  useEffect(() => {
    if (typeof window !== 'undefined' && window.location?.origin) {
      setOrigin(window.location.origin);
    }
  }, []);

  const formattedCode = formatTransferCode(code);
  const rawCode = normalizeTransferCode(code);
  const joinToken = sessionSecret || rawCode;
  const deepLink = origin ? buildReceiverDeepLink(origin, joinToken) : '';

  const safeSecondsLeft = Math.max(0, secondsLeft);
  const minutes = Math.floor(safeSecondsLeft / 60);
  const seconds = safeSecondsLeft % 60;
  const timeString = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;

  async function copyValue(value: string, type: 'code' | 'link', label: string) {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = value;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      try { document.execCommand('copy'); } catch {}
      textarea.remove();
    }
    setCopiedType(type);
    onCopySuccess?.(label);
    setTimeout(() => setCopiedType(null), 2500);
  }

  return (
    <div className="transferCodeBox">
      <div className="transferCodeGrid">
        <div className="transferCodeMain">
          <span className="codeLabel">Join Code</span>
          <div className="codeDisplay">
            <span className="codeDigits mono">{formattedCode || code.slice(0, 8)}</span>
            <button
              type="button"
              className="button buttonGhost buttonSmall"
              onClick={() => copyValue(rawCode || code, 'code', '6-digit code copied')}
              aria-label="Copy transfer code"
            >
              {copiedType === 'code' ? <IconCheck /> : <IconCopy />}
              <span>{copiedType === 'code' ? 'Copied' : 'Copy Code'}</span>
            </button>
          </div>

          <div className="deepLinkRow">
            <input
              type="text"
              readOnly
              value={deepLink}
              aria-label="One-click receiver deep-link"
              className="deepLinkInput mono"
              onClick={(e) => (e.target as HTMLInputElement).select()}
            />
            <button
              type="button"
              className="button buttonSecondary buttonSmall"
              onClick={() => copyValue(deepLink, 'link', 'Receiver deep-link copied')}
            >
              {copiedType === 'link' ? <IconCheck /> : <IconLink />}
              <span>{copiedType === 'link' ? 'Copied Link' : 'Copy Link'}</span>
            </button>
          </div>

          <div className="codeFooterRow">
            <div className="codeExpiry">
              <span>Expires in:</span>
              <strong className={`mono ${secondsLeft < 120 ? 'expiryWarning' : ''}`}>{timeString}</strong>
            </div>
            <button
              type="button"
              className="linkToggleBtn"
              onClick={() => setShowQr((prev) => !prev)}
            >
              <IconQrCode />
              <span>{showQr ? 'Hide QR' : 'Show QR'}</span>
            </button>
          </div>
        </div>

        {showQr && (
          <div className="transferCodeQr">
            <QrCodeCanvas value={deepLink} size={160} label="Scan to receive files" />
            <span className="qrCaption">Scan for 1-click encrypted pairing</span>
          </div>
        )}
      </div>
    </div>
  );
}
