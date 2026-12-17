import { noStoreJson, turnConfigDiagnostics } from '@/lib/server/security';
import { hasRedis, pingStore } from '@/lib/server/store';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET() {
  const configured = hasRedis();
  const reachable = configured ? await pingStore() : false;
  return noStoreJson({
    status: reachable ? 'ok' : 'degraded',
    redis: !configured ? 'not-configured' : reachable ? 'connected' : 'unreachable',
    service: 'Share Bridge',
    sessionStore: !configured ? 'not-configured' : reachable ? 'redis' : 'unreachable',
    // Names only, never values: shows exactly which TURN env vars this
    // deployment can see, so misnamed/Preview-only config is diagnosable.
    turn: turnConfigDiagnostics(),
    relayFallback: 'available'
  });
}
