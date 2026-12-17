import 'server-only';
import { ACTIVE_SESSION_TTL_SECONDS, PROVISIONAL_CLAIM_TTL_SECONDS, SESSION_TTL_SECONDS } from './security';
import { delMany, get, touch } from './store';
import type { RelayState } from '@/lib/relay/protocol';

export function sessionKey(code: string): string {
  return `pb:session:${code}`;
}
export function shortKey(shortCode: string): string {
  return `pb:short:${shortCode}`;
}
export function receiverKey(code: string): string {
  return `pb:receiver:${code}`;
}
export function relayMetaKey(code: string): string {
  return `pb:relay:${code}:meta`;
}
export function relayItemKey(code: string, seq: number): string {
  return `pb:relay:${code}:item:${seq}`;
}

/**
 * Refresh every key belonging to a session together. Previously each route
 * refreshed a different subset, so the short-code mapping, receiver claim,
 * signal lists and sequence counter expired at different times and joins /
 * signaling failed while the sender UI still showed the code as live.
 */
export async function extendSessionTtl(
  code: string,
  session?: { shortCode?: string; status?: string } | null
): Promise<void> {
  const keys = [
    sessionKey(code),
    `pb:sig:${code}:sender`,
    `pb:sig:${code}:receiver`,
    `pb:sig_seq:${code}`,
    relayMetaKey(code)
  ];
  if (session?.shortCode) keys.push(shortKey(session.shortCode));
  // Approved/transferring: wait for an offline device to return (6h cap,
  // heartbeat-extended). Before approval the code itself lives 10 minutes.
  const approved = ['approved', 'signaling', 'connected', 'transferring'].includes(
    session?.status || ''
  );
  const ttl = approved ? ACTIVE_SESSION_TTL_SECONDS : SESSION_TTL_SECONDS;
  await touch(keys, ttl);
  // The receiver claim stays provisional until approval: heartbeats keep it
  // alive while the receiver is present, but an abandoned claim frees the
  // code within PROVISIONAL_CLAIM_TTL_SECONDS of the last heartbeat.
  await touch([receiverKey(code)], approved ? ACTIVE_SESSION_TTL_SECONDS : PROVISIONAL_CLAIM_TTL_SECONDS);
  if (approved) {
    // Unacknowledged relay pieces must survive the offline wait too.
    // The ack window bounds how many can exist, so this sweep is small.
    try {
      const raw = await get(relayMetaKey(code));
      if (raw) {
        const meta = JSON.parse(raw) as Partial<RelayState>;
        const acked = typeof meta.ackedSeq === 'number' ? meta.ackedSeq : -1;
        const max = typeof meta.maxSeq === 'number' ? meta.maxSeq : -1;
        const itemKeys: string[] = [];
        for (let seq = acked + 1; seq <= Math.min(max, acked + 64); seq += 1) {
          itemKeys.push(relayItemKey(code, seq));
        }
        if (itemKeys.length) await touch(itemKeys, ACTIVE_SESSION_TTL_SECONDS);
      }
    } catch {}
  }
}

/** Delete relay metadata and any unacknowledged relay items for a session. */
export async function purgeRelay(code: string): Promise<void> {
  let maxSeq = -1;
  let ackedSeq = -1;
  try {
    const raw = await get(relayMetaKey(code));
    if (raw) {
      const meta = JSON.parse(raw) as Partial<RelayState>;
      if (typeof meta.maxSeq === 'number') maxSeq = meta.maxSeq;
      if (typeof meta.ackedSeq === 'number') ackedSeq = meta.ackedSeq;
    }
  } catch {}
  const keys = [relayMetaKey(code)];
  // Items at or below ackedSeq were already deleted on ack. Cap the sweep so
  // a corrupt meta cannot turn purge into an unbounded delete loop; any
  // leftovers still expire by TTL.
  const start = Math.max(0, ackedSeq + 1);
  const end = Math.min(maxSeq, start + 10_000);
  for (let seq = start; seq <= end; seq += 1) keys.push(relayItemKey(code, seq));
  await delMany(keys);
}
