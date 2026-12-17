'use client';

import { formatBytes, formatSpeed, formatTime } from '@/lib/client/files';
import type { IceRouteType } from '@/lib/types';
import { useLanguage } from '@/lib/client/i18n';

interface TransferProgressProps {
  progressPercentage: number;
  currentBytes: number;
  totalBytes: number;
  speed: number;
  eta: number;
  currentFileName?: string;
  direction: 'sending' | 'receiving';
  iceRoute?: IceRouteType;
  rttMs?: number;
  activeStreams?: number;
}

export default function TransferProgress({
  progressPercentage,
  currentBytes,
  totalBytes,
  speed,
  eta,
  currentFileName,
  direction
  // iceRoute/rttMs/activeStreams stay in the props type for callers, but
  // connection internals are deliberately not shown to users.
}: TransferProgressProps) {
  const { t } = useLanguage();
  const percent = Math.min(100, Math.max(0, progressPercentage));

  return (
    <div className="progressBox">
      <div className="progressHeader">
        <div className="progressTitle">
          <strong className="progressFileName">
            {currentFileName
              ? `${direction === 'sending' ? t('sending') : t('receiving')}: ${currentFileName}`
              : direction === 'sending'
                ? t('sendingFiles')
                : t('receivingFiles')}
          </strong>
          <span className="mono progressPercent" data-testid="transfer-percent">
            {percent.toFixed(1)}%
          </span>
        </div>
        <div
          className="progressBarContainer"
          role="progressbar"
          aria-valuenow={Math.round(percent)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={t('transferProgress')}
        >
          <div className="progressBarFill" style={{ width: `${percent}%` }} />
        </div>
      </div>

      <span className="srOnly" role="status" aria-live="polite" aria-atomic="true">
        {`${t('transferProgress')} ${Math.round(percent)}%`}
      </span>
      <div className="progressStatsGrid">
        <div className="statItem">
          <span className="statLabel">{t('transferred')}</span>
          <strong className="statValue mono" data-testid="transfer-bytes">
            {formatBytes(currentBytes)} / {formatBytes(totalBytes)}
          </strong>
        </div>
        <div className="statItem">
          <span className="statLabel">{t('speed')}</span>
          <strong className="statValue mono" data-testid="transfer-speed">
            {formatSpeed(speed)}
          </strong>
        </div>
        <div className="statItem">
          <span className="statLabel">{t('timeRemaining')}</span>
          <strong className="statValue mono" data-testid="transfer-eta">
            {currentBytes < totalBytes && speed <= 0 ? t('calculating') : formatTime(eta)}
          </strong>
        </div>
      </div>
    </div>
  );
}
