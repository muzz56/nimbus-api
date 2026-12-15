import { getServiceClients } from '../adapters';
import { getConfig } from '../config';
import { getPrisma } from '../db';
import { databaseOk, serviceHealth } from '../graphql/resolvers/platform';

/** GET /api/health: database reachability, circuit breaker states, version. */
export async function handleHealth() {
  const database = await databaseOk({ db: getPrisma() });
  const body = {
    ok: database,
    database,
    version: getConfig().commit,
    demoMode: getConfig().demoMode,
    time: new Date().toISOString(),
    services: serviceHealth({ clients: getServiceClients(), customer: null }),
  };
  return new Response(JSON.stringify(body, null, 2), {
    status: database ? 200 : 503,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*' },
  });
}
