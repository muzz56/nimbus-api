import { getConfig } from '../config';
import { getPrisma } from '../db';
import type { ServiceName } from '../errors';
import { corsFor } from '../plugins/cors';
import { SERVICES } from '../services';
import { internalServiceKey } from '../transport/http';
import type { HttpMethod } from '../transport/types';

/**
 * Serves the mock downstream services over HTTP at /api/mock/<service>/<path>.
 * Card tokenization (POST /api/mock/payments/v1/tokens) is public, like a processor's
 * client-side tokenization endpoint, so browsers can tokenize without the gateway seeing
 * the card. Every other route needs the gateway's internal service key.
 */
export async function handleMock(request: Request, rest: string) {
  const cors = corsFor(request);
  const corsHeaders: Record<string, string> = {
    'access-control-allow-origin': cors.origin,
    'access-control-allow-headers': 'content-type, idempotency-key',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
  };
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });

  const [service, ...pathParts] = rest.split('/');
  const handler = SERVICES[service as ServiceName];
  if (!handler) return Response.json({ code: 'unknown_service', message: `No mock service named ${service}` }, { status: 404, headers: corsHeaders });
  const path = `/${pathParts.join('/')}`;
  const isPublic = service === 'payments' && request.method === 'POST' && path === '/v1/tokens';
  if (!isPublic && request.headers.get('x-service-key') !== internalServiceKey())
    return Response.json({ code: 'forbidden', message: 'Internal service route.' }, { status: 403, headers: corsHeaders });

  const headers: Record<string, string> = {};
  request.headers.forEach((v, k) => (headers[k] = v));
  const text = request.method === 'GET' ? '' : await request.text();
  const res = await handler(
    { method: request.method as HttpMethod, path, headers, body: text ? JSON.parse(text) : undefined },
    { db: getPrisma(), scale: getConfig().timelineScale, now: Date.now },
  );
  return Response.json(res.body, { status: res.status, headers: { ...corsHeaders, ...(res.headers ?? {}) } });
}
