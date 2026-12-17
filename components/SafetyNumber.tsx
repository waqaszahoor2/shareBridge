'use client';

/**
 * Shown once both devices hold each other's keys for this transfer.
 * Checking it is optional and never blocks the transfer; it exists so the
 * two people can spot a swapped key by comparing screens.
 */
export default function SafetyNumber({ value }: { value: string }) {
  if (!value) return null;
  return (
    <div className="safetyNumberBox" role="note">
      <span className="safetyNumberLabel">Safety number</span>
      <strong className="safetyNumberValue mono">{value}</strong>
      <span className="safetyNumberHint">
        Make sure this number matches on both devices.
      </span>
    </div>
  );
}
