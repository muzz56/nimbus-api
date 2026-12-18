import type { Plugin } from 'graphql-yoga';
import { getConfig } from '../config';
import { logger } from '../logger';

/** The portfolio (GitHub Pages and Vercel), My Account and Activate, plus any localhost port for development. */
export const DEFAULT_ORIGINS = ['https://muzz56.github.io', 'https://muzz56.vercel.app', 'https://nimbus-my-account.vercel.app', 'https://nimbus-activate.vercel.app'];

const ALLOWED_HEADERS = 'content-type, authorization, x-request-id, idempotency-key, accept, apollo-require-preflight, x-apollo-operation-name';
/** Sent only by server-side proxies, never approved for browsers even when a preflight asks. */
const SERVER_ONLY_HEADERS = ['x-nimbus-proxy-secret', 'x-nimbus-client-ip'];
const EXPOSED_HEADERS = 'x-request-id, ratelimit-limit, ratelimit-remaining, ratelimit-reset, retry-after';

export function isAllowedOrigin(origin: string | null) {
  if (!origin) return false;
  if (DEFAULT_ORIGINS.includes(origin) || getConfig().extraCorsOrigins.includes(origin)) return true;
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin);
}

/**
 * Headers a preflight may approve: the fixed list plus whatever an allowed origin asks for
 * (Apollo's client-name headers, tracing headers from monitoring tools, ...). Echoing the request
 * keeps a new client header from turning into an opaque "network error" in the browser.
 */
function allowedHeaders(request: Request) {
  const asked = (request.headers.get('access-control-request-headers') ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter((h) => /^[a-z0-9-]{1,64}$/.test(h) && !SERVER_ONLY_HEADERS.includes(h));
  return [...new Set([...ALLOWED_HEADERS.split(', '), ...asked])].join(', ');
}

/**
 * CORS response headers for a request. Allowed origins are echoed back. Anything else gets no
 * Access-Control-Allow-Origin at all, never the string "null", which sandboxed iframes and
 * file:// pages send as their origin. Vary: Origin keeps shared caches from mixing the two.
 */
export function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('origin');
  if (!isAllowedOrigin(origin)) return { vary: 'Origin' };
  return {
    'access-control-allow-origin': origin!,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': allowedHeaders(request),
    'access-control-expose-headers': EXPOSED_HEADERS,
    'access-control-max-age': '86400',
    vary: 'Origin',
  };
}

/**
 * Yoga plugin used in place of Yoga's built-in CORS (its bundled server answers unknown
 * origins with "null"). Listed first, so preflights skip rate limiting and 429s still carry
 * CORS headers that let the browser read Retry-After.
 */
export function useCors(): Plugin {
  return {
    onRequest({ request, endResponse, fetchAPI }) {
      if (request.method === 'OPTIONS') endResponse(new fetchAPI.Response(null, { status: 204, headers: corsHeaders(request) }));
    },
    onResponse({ request, response }) {
      if (request.method === 'OPTIONS') return;
      for (const [k, v] of Object.entries(corsHeaders(request))) response.headers.set(k, v);
    },
  };
}

/** A copy of the response with CORS headers, whether or not its own headers are mutable. */
export function withCorsHeaders(request: Request, response: Response): Response {
  const cors = corsHeaders(request);
  try {
    for (const [k, v] of Object.entries(cors)) response.headers.set(k, v);
    return response;
  } catch {
    // Immutable headers (e.g. a Response from fetch() or Response.redirect()): rebuild it.
    const headers = new Headers(response.headers);
    for (const [k, v] of Object.entries(cors)) headers.set(k, v);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
}

/**
 * Wraps a function handler so every response to an allowed origin carries CORS headers, even
 * one that never reached the Yoga plugins: an exception thrown while building the server or
 * the context becomes a JSON 500 the browser can read, not an opaque "network error".
 * (Errors produced by the platform itself, such as a function timeout, cannot be covered here.)
 */
export function withCors(handler: (request: Request) => Promise<Response> | Response) {
  return async (request: Request): Promise<Response> => {
    let response: Response;
    try {
      response = await handler(request);
    } catch (err) {
      logger.error({ err: err instanceof Error ? err.stack : String(err) }, 'unhandled error in function handler');
      response = new Response(JSON.stringify({ errors: [{ message: 'Unexpected error.', extensions: { code: 'INTERNAL_SERVER_ERROR' } }] }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      });
    }
    return withCorsHeaders(request, response);
  };
}
