'use client';

import { useRef, type ClipboardEvent, type KeyboardEvent } from 'react';
import { parseJoinInput } from '@/lib/crypto/sessionCrypto';
import { formatTransferCode, normalizeTransferCode } from '@/lib/utils/transferCode';

interface CodeInputProps {
  value: string;
  onChange: (normalizedCode: string, displayCode: string) => void;
  onDeepLinkPaste?: (secret: string) => void;
  disabled?: boolean;
  autoFocus?: boolean;
  hasError?: boolean;
}

export default function CodeInput({
  value,
  onChange,
  onDeepLinkPaste,
  disabled = false,
  autoFocus = false,
  hasError = false
}: CodeInputProps) {
  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const cleanDigits = normalizeTransferCode(value);
  const chars = Array.from({ length: 6 }, (_, i) => cleanDigits[i] ?? '');

  function updateDigits(nextDigits: string) {
    const clean = normalizeTransferCode(nextDigits);
    onChange(clean, formatTransferCode(clean));
  }

  function handleBoxChange(index: number, raw: string) {
    const onlyDigits = raw.replace(/\D/g, '');
    if (!onlyDigits) {
      const next = chars.map((ch, idx) => (idx === index ? '' : ch)).join('');
      updateDigits(next);
      return;
    }

    if (onlyDigits.length > 1) {
      const merged = (cleanDigits.slice(0, index) + onlyDigits).slice(0, 6);
      updateDigits(merged);
      const focusIdx = Math.min(5, index + onlyDigits.length);
      inputRefs.current[focusIdx]?.focus();
      return;
    }

    const nextChars = [...chars];
    nextChars[index] = onlyDigits[0];
    updateDigits(nextChars.join(''));
    if (index < 5) {
      inputRefs.current[index + 1]?.focus();
    }
  }

  function handleKeyDown(index: number, e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Backspace') {
      if (!chars[index] && index > 0) {
        e.preventDefault();
        const nextChars = [...chars];
        nextChars[index - 1] = '';
        updateDigits(nextChars.join(''));
        inputRefs.current[index - 1]?.focus();
      }
    } else if (e.key === 'ArrowLeft' && index > 0) {
      e.preventDefault();
      inputRefs.current[index - 1]?.focus();
    } else if (e.key === 'ArrowRight' && index < 5) {
      e.preventDefault();
      inputRefs.current[index + 1]?.focus();
    }
  }

  function handlePaste(e: ClipboardEvent<HTMLInputElement>) {
    e.preventDefault();
    const pastedText = e.clipboardData.getData('text').trim();
    const parsed = parseJoinInput(pastedText);
    if (parsed.kind === 'secret' && onDeepLinkPaste) {
      onDeepLinkPaste(parsed.secret);
      return;
    }
    const nextDigits = parsed.kind === 'short-code' ? parsed.shortCode : normalizeTransferCode(pastedText);
    updateDigits(nextDigits);
    if (nextDigits.length > 0) {
      inputRefs.current[Math.min(5, nextDigits.length - 1)]?.focus();
    }
  }

  return (
    <div className="codeInputContainer">
      <div className="codeBoxesRow" role="group" aria-label="6-Digit Transfer Code">
        {chars.map((digit, index) => (
          <input
            key={index}
            ref={(el) => {
              inputRefs.current[index] = el;
            }}
            id={index === 0 ? 'transferCodeInput' : undefined}
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={digit}
            placeholder="0"
            onChange={(e) => handleBoxChange(index, e.target.value)}
            onKeyDown={(e) => handleKeyDown(index, e)}
            onPaste={handlePaste}
            disabled={disabled}
            autoFocus={autoFocus && index === 0}
            className={`codeDigitBox mono ${hasError ? 'inputError' : ''}`}
            aria-label={`Code digit ${index + 1} of 6`}
          />
        ))}
      </div>
      <div className="inputHelperRow">
        <span className="helperText">Enter the 6-digit code shown on the sending device</span>
      </div>
    </div>
  );
}
