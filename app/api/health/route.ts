import { noStoreJson } from '@/lib/server/security';
import { hasRedis, pingStore } from '@/lib/server/store';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// Public endpoint: report only whether the service is up. Store type,
// configuration state and env var names are deployment internals and are
// deliberately not exposed here.
export async function GET() {
  const reachable = hasRedis() ? await pingStore() : false;
  return noStoreJson({
    status: reachable ? 'ok' : 'degraded',
    service: 'Share Bridge'
  });
}
