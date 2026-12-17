'use client';

import type { TransferState } from '@/lib/types';
import { useLanguage, type I18nKey } from '@/lib/client/i18n';
import { useEffect } from 'react';
import { reportClientError } from '@/lib/client/errorBeacon';

interface ConnectionStatusProps {
  state: TransferState;
  peerStatus: string;
  sendMode?: 'files' | 'text';
}

const stateLabels: Record<TransferState, { labelKey: I18nKey; tone: string }> = {
  idle: { labelKey: 'ready', tone: 'neutral' },
  selecting: { labelKey: 'selectingFiles', tone: 'neutral' },
  'creating-session': { labelKey: 'preparing', tone: 'info' },
  'waiting-for-receiver': { labelKey: 'waitingForReceiver', tone: 'warning' },
  joining: { labelKey: 'joining', tone: 'info' },
  connecting: { labelKey: 'connecting', tone: 'info' },
  'waiting-for-sender-approval': { labelKey: 'waitingForApproval', tone: 'warning' },
  'preparing-storage': { labelKey: 'preparing', tone: 'info' },
  transferring: { labelKey: 'transferring', tone: 'active' },
  completed: { labelKey: 'completed', tone: 'success' },
  declined: { labelKey: 'declined', tone: 'danger' },
  cancelled: { labelKey: 'cancelled', tone: 'danger' },
  expired: { labelKey: 'codeExpired', tone: 'danger' },
  failed: { labelKey: 'interrupted', tone: 'danger' }
};

export default function ConnectionStatus({ state, peerStatus, sendMode }: ConnectionStatusProps) {
  const { t } = useLanguage();
  const current = stateLabels[state] || { labelKey: 'ready' as I18nKey, tone: 'neutral' };
  const label = sendMode === 'text' && state === 'selecting' ? t('preparing') : t(current.labelKey);

  useEffect(() => {
    // Aggregate monitoring only: kind + page, never any transfer details.
    if (state === 'failed') reportClientError('transfer-failed');
  }, [state]);

  return (
    <div className="statusCard" role="status" aria-live="polite" aria-atomic="true">
      <div className="statusHeader">
        <span className="statusDotLabel">{t('status')}</span>
        <span className={`statusPill tone-${current.tone}`}>
          <span className="dot" /> {label}
        </span>
      </div>
      <p className="statusDetail">{peerStatus}</p>
    </div>
  );
}

