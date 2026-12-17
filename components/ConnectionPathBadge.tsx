'use client';

import { formatSpeed, formatTime } from '@/lib/client/files';
import type { IceRouteType } from '@/lib/types';

interface ConnectionPathBadgeProps {
  route: IceRouteType;
  speedBytesPerSec?: number;
  etaSeconds?: number;
  rttMs?: number;
  activeStreams?: number;
  encrypted?: boolean;
}

const ROUTE_LABELS: Record<IceRouteType, { text: string; tone: string }> = {
  lan: { text: 'Direct LAN', tone: 'badgeLan' },
  direct: { text: 'Direct P2P', tone: 'badgeDirect' },
  relay: { text: 'TURN Relay', tone: 'badgeRelay' },
  'server-relay': { text: 'Relay Fallback', tone: 'badgeRelay' },
  unknown: { text: 'Negotiating Path', tone: 'badgePending' }
};

export default function ConnectionPathBadge({
  route,
  speedBytesPerSec = 0,
  etaSeconds = 0,
  rttMs,
  activeStreams = 1,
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
