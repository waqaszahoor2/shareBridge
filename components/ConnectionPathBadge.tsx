'use client';

import { formatSpeed, formatTime } from '@/lib/client/files';
import type { IceRouteType, NetworkQuality } from '@/lib/types';

interface ConnectionPathBadgeProps {
  route: IceRouteType;
  speedBytesPerSec?: number;
  etaSeconds?: number;
  rttMs?: number;
  activeStreams?: number;
  networkQuality?: NetworkQuality;
  chunkSizeBytes?: number;
  encrypted?: boolean;
}

const ROUTE_LABELS: Record<IceRouteType, { text: string; tone: string }> = {
  lan: { text: 'Direct LAN', tone: 'badgeLan' },
  direct: { text: 'Direct P2P', tone: 'badgeDirect' },
  relay: { text: 'Encrypted Relay', tone: 'badgeRelay' },
  unknown: { text: 'Negotiating Path', tone: 'badgePending' }
};

const QUALITY_LABELS: Record<NetworkQuality, string> = {
  high: 'High Speed',
  medium: 'Standard Link',
  low: 'Low Bandwidth'
};

export default function ConnectionPathBadge({
  route,
  speedBytesPerSec = 0,
  etaSeconds = 0,
  rttMs,
  activeStreams = 1,
  networkQuality,
  chunkSizeBytes,
  encrypted = true
}: ConnectionPathBadgeProps) {
  const info = ROUTE_LABELS[route] || ROUTE_LABELS.unknown;

  return (
    <div className="pathBadgeBar" role="status" aria-live="polite">
      <span className={`pathBadge ${info.tone}`}>
        <span className="pathDot" aria-hidden="true" />
        <span>{info.text}</span>
      </span>

      {encrypted && (
        <span className="pathMetaChip mono">AES-256-GCM</span>
      )}

      {networkQuality && (
        <span className="pathMetaChip mono">
          {QUALITY_LABELS[networkQuality]}
          {chunkSizeBytes ? ` · ${Math.round(chunkSizeBytes / 1024)} KB` : ''}
        </span>
      )}

      {activeStreams > 1 && (
        <span className="pathMetaChip mono">{activeStreams}x SCTP</span>
      )}

      {typeof rttMs === 'number' && Number.isFinite(rttMs) && (
        <span className="pathMetaChip mono">{Math.round(rttMs)}ms RTT</span>
      )}

      {speedBytesPerSec > 0 && (
        <span className="pathSpeedChip mono">
          {formatSpeed(speedBytesPerSec)} · ETA {formatTime(etaSeconds)}
        </span>
      )}
    </div>
  );
}
