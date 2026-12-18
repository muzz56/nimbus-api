import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { Customer } from '@prisma/client';
import type { YogaInitialContext } from 'graphql-yoga';
import { createAdapters, type Adapters, type ServiceClients } from '../adapters';
import { verifyAccessToken } from '../auth/tokens';
import { getConfig } from '../config';
import type { Db } from '../db';
import { unauthenticated } from '../errors';
import { logger, type Logger } from '../logger';
import type { RateLimiter } from '../plugins/rate-limiter';
import { createLoaders, type Loaders } from './loaders';
import { pubsub, type PubSub } from './pubsub';

export interface AppDeps {
  db: Db;
  clients: ServiceClients;
  rateLimiter: RateLimiter;
}

export interface GraphQLContext extends YogaInitialContext {
  db: Db;
  customer: Customer | null;
  requestId: string;
  ip: string;
  log: Logger;
  loaders: Loaders;
  adapters: Adapters;
  clients: ServiceClients;
  pubsub: PubSub;
  rateLimiter: RateLimiter;
}

/** Constant-time comparison. Hashing first gives equal-length buffers and hides the secret's length. */
function secretMatches(given: string, expected: string) {
  const digest = (v: string) => createHash('sha256').update(v).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/**
 * The address rate limits are keyed on. A trusted server-side proxy (one that sends the shared
 * NIMBUS_PROXY_SECRET) names its visitor's address in x-nimbus-client-ip; otherwise each request
 * would carry the proxy's own few egress addresses and all its visitors would share one budget.
 * Everything else falls back to the platform's forwarding headers.
 */
export function clientIp(request: Request) {
  const { proxySecret } = getConfig();
  if (proxySecret) {
    const given = request.headers.get('x-nimbus-proxy-secret');
    const visitor = request.headers.get('x-nimbus-client-ip')?.trim();
    if (given && visitor && isIP(visitor) && secretMatches(given, proxySecret)) return visitor;
  }
  return (
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip') ||
    request.headers.get('cf-connecting-ip') ||
    'unknown'
  );
}

export function bearerToken(request: Request, params?: { extensions?: Record<string, unknown> }) {
  const header = request.headers.get('authorization');
  if (header?.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  // SSE clients that cannot set headers may send the token in the request extensions.
  const ext = params?.extensions?.authorization;
  return typeof ext === 'string' ? ext.replace(/^bearer /i, '') : null;
}

export async function buildContext(deps: AppDeps, initial: YogaInitialContext): Promise<Omit<GraphQLContext, keyof YogaInitialContext>> {
  const { request } = initial;
  const requestId = request.headers.get('x-request-id') || request.headers.get('x-vercel-id') || randomUUID();
  const ip = clientIp(request);
  const token = bearerToken(request, initial.params);
  let customer: Customer | null = null;
  if (token) {
    const claims = await verifyAccessToken(token);
    if (claims) customer = await deps.db.customer.findUnique({ where: { id: claims.sub } });
    // An expired demo sandbox is gone as far as clients are concerned, even before cleanup deletes it.
    if (customer?.expiresAt && customer.expiresAt < new Date()) customer = null;
  }
  const log = logger.child({ requestId, customerId: customer?.id });
  const adapters = createAdapters(deps.clients, {
    customerId: customer?.id,
    faults: (customer?.demoFaults as Record<string, string>) ?? {},
    requestId,
  });
  return {
    db: deps.db,
    customer,
    requestId,
    ip,
    log,
    adapters,
    clients: deps.clients,
    loaders: createLoaders(deps.db, () => adapters),
    pubsub,
    rateLimiter: deps.rateLimiter,
  };
}

export function requireCustomer(ctx: GraphQLContext): Customer {
  if (!ctx.customer) throw unauthenticated();
  return ctx.customer;
}
