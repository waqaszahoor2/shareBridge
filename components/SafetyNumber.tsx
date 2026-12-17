'use client';

import { useLanguage } from '@/lib/client/i18n';

/**
 * Shown once both devices hold each other's keys for this transfer.
 * Checking it is optional and never blocks the transfer; it exists so the
 * two people can spot a swapped key by comparing screens.
 */
export default function SafetyNumber({ value }: { value: string }) {
  const { t } = useLanguage();
  if (!value) return null;
  const spoken = value.replace(/\D/g, '').split('').join(' ');
  return (
    <div
      className="safetyNumberBox"
      role="note"
      aria-label={`${t('safetyNumber')} ${spoken}. ${t('safetyHint')}`}
    >
      <span className="safetyNumberLabel">{t('safetyNumber')}</span>
      <strong className="safetyNumberValue mono" aria-hidden="true">{value}</strong>
      <span className="safetyNumberHint">{t('safetyHint')}</span>
    </div>
  );
}
