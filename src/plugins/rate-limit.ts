import type { Plugin } from 'graphql-yoga';
import { verifyAccessToken } from '../auth/tokens';
import { getConfig } from '../config';
import { bearerToken, clientIp } from '../graphql/context';
import { logger } from '../logger';
import type { RateLimiter } from './rate-limiter';

/**
 * Per-IP limit on every GraphQL request. Responds 429 with Retry-After and RateLimit-* headers
 * before any parsing or resolver work happens. Loading the GraphiQL page and CORS preflights are
 * not counted, and a batched request (an array of operations) counts once.
 *
 * Every request from an IP counts in one bucket, but the ceiling depends on the caller:
 * 120 a minute without a valid access token, 600 with one. A signed-in app's post-sign-in
 * fan-out and polling get plenty of room, while anonymous floods stay tightly capped.
 */
export function useRateLimit(limiter: RateLimiter): Plugin {
  const headersFor = new WeakMap<Request, Record<string, string>>();
  return {
    async onRequest({ request, endResponse, fetchAPI }) {
      if (request.method === 'OPTIONS') return;
      if (request.method === 'GET' && request.headers.get('accept')?.includes('text/html')) return;
      const { max, authenticatedMax, windowSeconds } = getConfig().rateLimit;
      const ip = clientIp(request);
      const token = bearerToken(request);
      const signedIn = !!token && !!(await verifyAccessToken(token));
      const r = await limiter.hit(`ip:${ip}`, signedIn ? authenticatedMax : max, windowSeconds);
      const reset = Math.max(1, Math.ceil((r.resetAt.getTime() - Date.now()) / 1000));
      const headers = { 'ratelimit-limit': String(r.limit), 'ratelimit-remaining': String(r.remaining), 'ratelimit-reset': String(reset) };
      if (!r.allowed) {
        logger.warn({ ip, count: r.count, limit: r.limit }, 'rate limit exceeded');
        endResponse(
          new fetchAPI.Response(
            JSON.stringify({ errors: [{ message: 'Too many requests. Slow down and try again shortly.', extensions: { code: 'RATE_LIMITED', retryAfterSeconds: reset } }] }),
            { status: 429, headers: { 'content-type': 'application/json', 'retry-after': String(reset), ...headers } },
          ),
        );
        return;
      }
      headersFor.set(request, headers);
    },
    onResponse({ request, response }) {
      const headers = headersFor.get(request);
      if (headers) for (const [k, v] of Object.entries(headers)) response.headers.set(k, v);
    },
  };
}
