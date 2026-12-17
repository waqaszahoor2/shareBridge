import type { PeerRole } from '@/lib/types';
import {
  enforceRateLimit,
  generateTurnCredentials,
  isSameOrigin,
  noStoreJson,
  normalizeSessionKey,
  turnConfigDiagnostics
} from '@/lib/server/security';
import { authenticateSignal } from '@/lib/server/signalAuth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * TURN credentials are only issued to an authenticated session participant.
 * The previous unauthenticated GET let anyone harvest relay credentials and
 * use the operator's TURN server as an open relay.
 */
export async function POST(request: Request) {
  try {
    if (!isSameOrigin(request)) {
      return noStoreJson({ success: false, error: 'Invalid origin' }, { status: 403 });
    }
    if (!(await enforceRateLimit(request, 'turn', 60))) {
      return noStoreJson({ success: false, error: 'Rate limit exceeded' }, { status: 429 });
    }
    let body: { code?: unknown; role?: unknown; token?: unknown };
    try {
      const raw = await request.text();
      if (raw.length > 4_096) {
        return noStoreJson({ success: false, error: 'Payload too large' }, { status: 413 });
      }
      body = JSON.parse(raw) as typeof body;
    } catch {
      return noStoreJson({ success: false, error: 'Invalid JSON' }, { status: 400 });
    }
    const code = normalizeSessionKey(body.code);
    const role: PeerRole | null =
      body.role === 'sender' || body.role === 'receiver' ? body.role : null;
    const token = typeof body.token === 'string' ? body.token : '';
    if (!code || !role || !token || !(await authenticateSignal(code, role, token))) {
      return noStoreJson({ success: false, error: 'Unauthorized' }, { status: 401 });
    }
    const iceServers = generateTurnCredentials('pb_user', 3600);
    return noStoreJson({
      success: true,
      relayAvailable: iceServers.length > 0,
      iceServers,
      ...(iceServers.length === 0 ? { turn: turnConfigDiagnostics() } : {})
    });
  } catch (err) {
    console.error('Failed to generate TURN credentials:', err instanceof Error ? err.message : err);
    return noStoreJson({ success: false, error: 'Internal server error' }, { status: 500 });
  }
}
