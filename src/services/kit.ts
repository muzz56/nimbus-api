/**
 * Tiny toolkit for the mock downstream services. Each service is written like a small
 * REST API (method + path → status + JSON body) so it can run in-process behind the
 * transport or be served over HTTP from /api/mock/<service>/... without changes.
 */
import { createHash } from 'node:crypto';
import type { Db } from '../db';
import type { HttpMethod, ServiceRequest, ServiceResponse } from '../transport/types';

export interface ServiceEnv {
  db: Db;
  /** Multiplier for every timeline (tests run them ~100x faster). */
  scale: number;
  now: () => number;
}

export type Handler = (req: ServiceRequest, params: string[], env: ServiceEnv) => Promise<ServiceResponse>;
export type Route = [HttpMethod, RegExp, Handler];
export type ServiceHandler = (req: ServiceRequest, env: ServiceEnv) => Promise<ServiceResponse>;

export const json = (status: number, body: unknown, headers?: Record<string, string>): ServiceResponse => ({ status, body, headers });
export const problem = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) =>
  json(status, { code, message, ...extra });

export const header = (req: ServiceRequest, name: string) => req.headers?.[name] ?? req.headers?.[name.toLowerCase()];
export const fault = (req: ServiceRequest) => (header(req, 'x-demo-fault') ?? 'NONE').toUpperCase();
export const attempt = (req: ServiceRequest) => Number(header(req, 'x-attempt') ?? '1');

export function abortableSleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new Error('aborted'));
    });
  });
}

/**
 * Builds a service from routes and applies the transport-level demo faults:
 *   DOWN  → every call returns 503
 *   SLOW  → responds after 10 s, longer than any adapter timeout
 *   FLAKY → the first attempt of each request returns 503 (services may override)
 * REJECT is a business fault and is handled inside each service.
 */
export function createService(name: string, routes: Route[], opts: { customFlaky?: RegExp[] } = {}): ServiceHandler {
  return async (req, env) => {
    const f = fault(req);
    if (f === 'DOWN') return problem(503, 'unavailable', `${name} is down (demo fault)`, {});
    if (f === 'SLOW') await abortableSleep(10_000, req.signal);
    const custom = opts.customFlaky?.some((re) => re.test(req.path));
    if (f === 'FLAKY' && !custom && attempt(req) === 1) return problem(503, 'unavailable', `${name} hiccup (demo fault)`);

    const path = req.path.split('?')[0];
    for (const [method, pattern, handler] of routes) {
      if (method !== req.method) continue;
      const m = pattern.exec(path);
      if (m) {
        try {
          return await handler(req, m.slice(1).map(decodeURIComponent), env);
        } catch (err) {
          return problem(500, 'internal', (err as Error).message);
        }
      }
    }
    return problem(404, 'route_not_found', `${req.method} ${path} is not a ${name} endpoint`);
  };
}

/** Stored-response idempotency, like a payment processor's Idempotency-Key support. */
export async function withIdempotency(
  env: ServiceEnv,
  scope: string,
  key: string | undefined,
  run: () => Promise<ServiceResponse>,
): Promise<ServiceResponse> {
  if (!key) return run();
  const id = `${scope}:${createHash('sha256').update(key).digest('hex').slice(0, 40)}`;
  const existing = await env.db.svcIdempotencyRecord.findUnique({ where: { key: id } });
  if (existing) {
    await env.db.svcIdempotencyRecord.update({ where: { key: id }, data: { attempts: { increment: 1 } } });
    return json(existing.status, existing.body, { 'idempotent-replayed': 'true' });
  }
  const res = await run();
  if (res.status < 500) {
    try {
      await env.db.svcIdempotencyRecord.create({ data: { key: id, status: res.status, body: res.body as object } });
    } catch {
      // A concurrent request with the same key won the race: return its stored result.
      const winner = await env.db.svcIdempotencyRecord.findUnique({ where: { key: id } });
      if (winner) return json(winner.status, winner.body, { 'idempotent-replayed': 'true' });
    }
  }
  return res;
}

/** Picks the current stage of a time-based state machine. Offsets are in ms before scaling. */
export function stageAt<T extends string>(stages: [number, T][], startedAt: Date, env: ServiceEnv): { stage: T; index: number } {
  const elapsed = env.now() - startedAt.getTime();
  let index = 0;
  stages.forEach(([at], i) => {
    if (elapsed >= at * env.scale) index = i;
  });
  return { stage: stages[index][1], index };
}

export const shortId = (prefix: string) => `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;

export function luhnValid(digits: string) {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return digits.length > 0 && sum % 10 === 0;
}

export function luhnCheckDigit(partial: string) {
  for (let d = 0; d <= 9; d++) if (luhnValid(partial + d)) return String(d);
  return '0';
}
