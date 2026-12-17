'use client';

import type { IceRouteType } from '@/lib/types';

interface ConnectionPathBadgeProps {
  route: IceRouteType;
  speedBytesPerSec?: number;
  etaSeconds?: number;
  rttMs?: number;
  activeStreams?: number;
  encrypted?: boolean;
}

// Connection details are internal and are not shown to users.
export default function ConnectionPathBadge(_props: ConnectionPathBadgeProps) {
  return null;
}
