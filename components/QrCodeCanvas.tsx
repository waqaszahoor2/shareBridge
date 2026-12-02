'use client';

import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

interface QrCodeCanvasProps {
  value: string;
  size?: number;
  label?: string;
}

export default function QrCodeCanvas({ value, size = 176, label = 'QR Code' }: QrCodeCanvasProps) {
  const [dataUrl, setDataUrl] = useState<string>('');
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    if (!value) {
      setDataUrl('');
      return;
    }
    QRCode.toDataURL(value, {
      width: size,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#0F172A',
        light: '#FFFFFF'
      }
    })
      .then((url) => {
        if (active) {
          setDataUrl(url);
          setError(false);
        }
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [value, size]);

  if (error || !dataUrl) {
    return (
      <div className="qrPlaceholder" style={{ width: size, height: size }} aria-label={label}>
        <span>{error ? 'QR unavailable' : 'Generating QR…'}</span>
      </div>
    );
  }

  return (
    <div className="qrFrame">
      <img src={dataUrl} alt={label} width={size} height={size} className="qrImage" />
    </div>
  );
}
