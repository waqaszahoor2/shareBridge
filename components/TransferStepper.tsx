'use client';

import { formatBytes, formatSpeed, formatTime } from '@/lib/client/files';
import type { IceRouteType, TransferState } from '@/lib/types';
import { IconCheck } from './Icons';

interface TransferStepperProps {
  direction: 'sending' | 'receiving';
  state: TransferState;
  iceRoute?: IceRouteType;
  speed?: number;
  currentBytes?: number;
  totalBytes?: number;
  eta?: number;
}

function resolveActiveStep(state: TransferState): number {
  switch (state) {
    case 'idle':
    case 'selecting':
    case 'creating-session':
    case 'waiting-for-receiver':
    case 'joining':
      return 1;
    case 'waiting-for-sender-approval':
    case 'connecting':
    case 'preparing-storage':
      return 2;
    case 'transferring':
      return 3;
    case 'completed':
      return 4;
    default:
      return 1;
  }
}

const ROUTE_TEXT: Record<IceRouteType, string> = {
  lan: 'Direct LAN',
  direct: 'Direct P2P',
  relay: 'Encrypted Relay',
  unknown: 'Establishing encrypted P2P tunnel...'
};

export default function TransferStepper({
  direction,
  state,
  iceRoute = 'unknown',
  speed = 0,
  currentBytes = 0,
  totalBytes = 0,
  eta = 0
}: TransferStepperProps) {
  const activeStep = resolveActiveStep(state);
  const pct = totalBytes > 0 ? Math.min(100, Math.round((currentBytes / totalBytes) * 100)) : 0;

  const steps = [
    {
      num: 1,
      title: 'Pair Devices',
      detail:
        direction === 'sending'
          ? 'Share the 6-digit code or scan QR on the other device'
          : 'Enter the 6-digit code or open the receiver link'
    },
    {
      num: 2,
      title: 'Direct Handshake',
      detail:
        activeStep >= 2 && iceRoute !== 'unknown'
          ? `${ROUTE_TEXT[iceRoute]} · AES-256-GCM active`
          : 'Establishing encrypted P2P tunnel...'
    },
    {
      num: 3,
      title: 'Transferring',
      detail:
        activeStep === 3 && totalBytes > 0
          ? `${formatBytes(currentBytes)} / ${formatBytes(totalBytes)} (${pct}%) · ${formatSpeed(speed)} · ETA ${formatTime(eta)}`
          : 'Streaming directly between devices'
    },
    {
      num: 4,
      title: direction === 'receiving' ? 'Saved to Device' : 'Delivered to Device',
      detail:
        direction === 'receiving'
          ? 'Saved to your Downloads folder'
          : 'Verified and saved on the receiving device'
    }
  ];

  return (
    <ol className="transferStepper" aria-label="Transfer progress stages">
      {steps.map((step) => {
        const isDone = activeStep > step.num || (step.num === 4 && state === 'completed');
        const isCurrent = activeStep === step.num && state !== 'completed';
        const statusClass = isDone ? 'stepDone' : isCurrent ? 'stepActive' : 'stepPending';

        return (
          <li key={step.num} className={`stepperItem ${statusClass}`} aria-current={isCurrent ? 'step' : undefined}>
            <span className="stepperMarker mono" aria-hidden="true">
              {isDone ? <IconCheck width={14} height={14} /> : step.num}
            </span>
            <div className="stepperBody">
              <strong className="stepperTitle">{step.title}</strong>
              <span className="stepperDetail">{step.detail}</span>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
