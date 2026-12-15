import { getConfig } from '../config';

/** The two frontends (GitHub Pages and Vercel), plus any localhost port for development. */
export const DEFAULT_ORIGINS = ['https://muzz56.github.io', 'https://muzz56.vercel.app'];

export function isAllowedOrigin(origin: string | null) {
  if (!origin) return false;
  if (DEFAULT_ORIGINS.includes(origin) || getConfig().extraCorsOrigins.includes(origin)) return true;
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin);
}

/** Yoga CORS option. Unknown origins get no Access-Control-Allow-Origin header. */
export function corsFor(request: Request) {
  const origin = request.headers.get('origin');
  return {
    origin: isAllowedOrigin(origin) ? origin! : 'null',
    credentials: false,
    allowedHeaders: ['content-type', 'authorization', 'x-request-id', 'idempotency-key', 'accept', 'apollo-require-preflight', 'x-apollo-operation-name'],
    exposedHeaders: ['x-request-id', 'ratelimit-limit', 'ratelimit-remaining', 'ratelimit-reset', 'retry-after'],
    methods: ['GET', 'POST', 'OPTIONS'],
    maxAge: 86400,
  };
}
