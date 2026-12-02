'use client';

import { FormEvent, useState } from 'react';
import { parseJoinInput } from '@/lib/crypto/sessionCrypto';
import { IconAlert, IconArrowRight, IconQrCode } from './Icons';
import CodeInput from './CodeInput';

interface ReceiverJoinProps {
  onJoin: (joinInput: string) => Promise<void> | void;
  disabled?: boolean;
  loading?: boolean;
}

export default function ReceiverJoin({ onJoin, disabled = false, loading = false }: ReceiverJoinProps) {
  const [codeDigits, setCodeDigits] = useState('');
  const [joinLinkInput, setJoinLinkInput] = useState('');
  const [showAdvancedInput, setShowAdvancedInput] = useState(false);
  const [validationError, setValidationError] = useState('');

  function handleCodeChange(normalizedDigits: string) {
    setCodeDigits(normalizedDigits);
    if (validationError) setValidationError('');
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setValidationError('');

    const rawCandidate = showAdvancedInput && joinLinkInput.trim() ? joinLinkInput.trim() : codeDigits.trim();
    if (!rawCandidate) {
      setValidationError('Enter a 6-digit code or paste a zero-knowledge join link.');
      return;
    }

    const parsed = parseJoinInput(rawCandidate);
    if (parsed.kind === 'invalid') {
      setValidationError('Enter a valid 6-digit code (XXX-XXX) or a Share Bridge receiver link.');
      return;
    }

    if (!disabled && !loading) {
      onJoin(parsed.kind === 'secret' ? parsed.secret : parsed.shortCode);
    }
  }

  const canSubmit = showAdvancedInput ? Boolean(joinLinkInput.trim()) : codeDigits.length === 6;

  return (
    <form className="joinForm" onSubmit={handleSubmit} noValidate>
      <div className="joinHeader">
        <h3>Join Transfer Session</h3>
        <p className="joinSubtext">Enter the 6-digit code or paste a zero-knowledge receiver link.</p>
      </div>

      {!showAdvancedInput ? (
        <CodeInput
          value={codeDigits}
          onChange={handleCodeChange}
          disabled={disabled || loading}
          autoFocus
          hasError={Boolean(validationError)}
        />
      ) : (
        <div className="inputGroup">
          <label htmlFor="zkJoinInput" className="inputLabel">Receiver Deep-Link or Join Secret</label>
          <input
            id="zkJoinInput"
            type="text"
            className="textField mono"
            value={joinLinkInput}
            onChange={(e) => {
              setJoinLinkInput(e.target.value);
              if (validationError) setValidationError('');
            }}
            placeholder="https://sharebridge.my.id/receive?code=..."
            disabled={disabled || loading}
            autoFocus
          />
        </div>
      )}

      <div className="joinModeToggleRow">
        <button
          type="button"
          className="linkToggleBtn"
          onClick={() => {
            setShowAdvancedInput((prev) => !prev);
            setValidationError('');
          }}
        >
          <IconQrCode />
          <span>{showAdvancedInput ? 'Use 6-digit quick code' : 'Paste deep-link / zero-knowledge key'}</span>
        </button>
      </div>

      {validationError && (
        <div className="inputValidationAlert" role="alert">
          <IconAlert />
          <span>{validationError}</span>
        </div>
      )}

      <button
        type="submit"
        className="button buttonPrimary joinButton"
        disabled={disabled || loading || !canSubmit}
      >
        {loading ? (
          <>
            <span className="spinner" aria-hidden="true" /> Connecting to Sender...
          </>
        ) : (
          <>
            <span>Join Transfer</span>
            <IconArrowRight />
          </>
        )}
      </button>
    </form>
  );
}
