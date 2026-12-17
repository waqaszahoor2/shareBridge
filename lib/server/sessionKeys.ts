import 'server-only';
import { PROVISIONAL_CLAIM_TTL_SECONDS, SESSION_TTL_SECONDS } from './security';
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
  await touch(keys, SESSION_TTL_SECONDS);
  // The receiver claim stays provisional until approval: heartbeats keep it
  // alive while the receiver is present, but an abandoned claim frees the
  // code within PROVISIONAL_CLAIM_TTL_SECONDS of the last heartbeat.
  const approved = ['approved', 'signaling', 'connected', 'transferring'].includes(
    session?.status || ''
  );
  await touch([receiverKey(code)], approved ? SESSION_TTL_SECONDS : PROVISIONAL_CLAIM_TTL_SECONDS);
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
