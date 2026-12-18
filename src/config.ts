/** Runtime configuration, read lazily so tests can override environment variables. */
const DEV_JWT_SECRET = 'dev-only-insecure-secret-change-me';

export function getConfig() {
  const env = process.env;
  const isProduction = env.VERCEL_ENV === 'production' || env.NODE_ENV === 'production';
  const jwtSecret = env.JWT_SECRET || (isProduction ? '' : DEV_JWT_SECRET);
  return {
    isProduction,
    isTest: env.NODE_ENV === 'test' || !!env.VITEST,
    jwtSecret,
    demoMode: env.DEMO_MODE !== 'false',
    logLevel: env.LOG_LEVEL || (env.VITEST ? 'silent' : 'info'),
    extraCorsOrigins: (env.CORS_ORIGINS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    serviceTransport: (env.SERVICE_TRANSPORT === 'http' ? 'http' : 'in-process') as 'http' | 'in-process',
    serviceBaseUrl: env.SERVICE_BASE_URL || (env.VERCEL_URL ? `https://${env.VERCEL_URL}` : 'http://localhost:4000'),
    accessTokenTtlSeconds: 15 * 60,
    refreshTokenTtlSeconds: 30 * 24 * 60 * 60,
    otpTtlSeconds: 10 * 60,
    otpMaxAttempts: 5,
    quoteTtlMinutes: Number(env.QUOTE_TTL_MINUTES || 30),
    rateLimit: {
      windowSeconds: Number(env.RATE_LIMIT_WINDOW_SECONDS || 60),
      max: Number(env.RATE_LIMIT_MAX || 120),
      /** Requests with a valid access token get more room: one sign-in fans out into several queries, and polling adds more. */
      authenticatedMax: Number(env.RATE_LIMIT_AUTH_MAX || 600),
    },
    /** Real addresses: strict. @nimbus.example demo addresses skip the per-email limit (public demo buttons) and share a looser per-IP one. */
    signInLimit: { perEmail: 5, perIp: 20, demoPerIp: 60, windowSeconds: 15 * 60 },
    /** Multiplies every mock-service timeline. Tests use a tiny value so async flows finish fast. */
    timelineScale: Number(env.TIMELINE_SCALE || 1),
    /** Simulated network latency added by the in-process transport. */
    serviceLatencyMs: Number(env.SERVICE_LATENCY_MS ?? (env.VITEST ? 0 : 60)),
    graphqlMaxDepth: Number(env.GRAPHQL_MAX_DEPTH || 10),
    graphqlMaxCost: Number(env.GRAPHQL_MAX_COST || 8000),
    graphqlMaxAliases: Number(env.GRAPHQL_MAX_ALIASES || 20),
    subscriptionMaxSeconds: Number(env.SUBSCRIPTION_MAX_SECONDS || 110),
    subscriptionPollMs: Number(env.SUBSCRIPTION_POLL_MS || 1000),
    /**
     * Shared with server-side proxies (Activate's Next.js server). A request carrying the matching
     * x-nimbus-proxy-secret may name the visitor's address in x-nimbus-client-ip. Unset: the header is ignored.
     */
    proxySecret: env.NIMBUS_PROXY_SECRET || '',
    commit: env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) || 'local',
  };
}

export type Config = ReturnType<typeof getConfig>;

export function assertProductionConfig() {
  const c = getConfig();
  if (!c.jwtSecret) throw new Error('JWT_SECRET must be set in production');
}
