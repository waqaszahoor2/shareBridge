'use client';

import { useEffect, useState } from 'react';
import { useLanguage } from '@/lib/client/i18n';
import { formatCountdown } from '@/lib/client/countdown';


/**
 * Visible session-expiry countdown for waiting/active states, so the
 * long offline-wait window is never a surprise. Renders nothing when
 * the expiry is unknown (0) or already past.
 */
export default function ExpiryCountdown({ expiresAt }: { expiresAt: number }) {
  const { t } = useLanguage();
  const [secondsLeft, setSecondsLeft] = useState(0);

  useEffect(() => {
    if (!expiresAt) {
      setSecondsLeft(0);
      return;
    }
    const update = () =>
      setSecondsLeft(Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);

  if (!expiresAt || secondsLeft <= 0) return null;
  const label = `${t('sessionExpiresIn')} ${formatCountdown(secondsLeft)}`;
  return (
    <p className="expiryCountdown" role="timer" aria-label={label}>
      <span>{t('expiresIn')}:</span>{' '}
      <strong className={`mono ${secondsLeft < 120 ? 'expiryWarning' : ''}`}>
        {formatCountdown(secondsLeft)}
      </strong>
    </p>
  );
}
