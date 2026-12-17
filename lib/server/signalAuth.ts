import { get } from '@/lib/server/store';
import { safeSecretEquals } from '@/lib/server/security';
import type { PeerRole } from '@/lib/types';

/**
 * Same check as authenticateSignal, against already-fetched records, so the
 * relay hot path can fetch session + claim + meta in one pipelined round
 * trip instead of three sequential ones.
 */
export function authenticateSignalWithRecords(
  role: PeerRole,
  token: string,
  rawSession: string | null,
  rawReceiverClaim: string | null
): boolean {
  if (!token || token.length < 16 || token.length > 128) return false;
  if (!rawSession) return false;

  if (role === 'sender') {
    try {
      const session = JSON.parse(rawSession) as { ownerHash?: string };
      return Boolean(session.ownerHash && safeSecretEquals(token, session.ownerHash));
    } catch {
      return false;
    }
  }

  if (!rawReceiverClaim) return false;
  let tokenHash = rawReceiverClaim;
  try {
    const parsed = JSON.parse(rawReceiverClaim) as { tokenHash?: string };
    if (parsed.tokenHash) tokenHash = parsed.tokenHash;
  } catch {}

  return Boolean(tokenHash && safeSecretEquals(token, tokenHash));
}

export async function authenticateSignal(code: string, role: PeerRole, token: string) {
  if (!token || token.length < 16 || token.length > 128) return false;
  const rawSession = await get(`pb:session:${code}`);
  const rawReceiverClaim = role === 'receiver' ? await get(`pb:receiver:${code}`) : null;
  return authenticateSignalWithRecords(role, token, rawSession, rawReceiverClaim);
}
