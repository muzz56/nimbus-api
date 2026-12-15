import type { Db } from '../db';
import { logger } from '../logger';

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  limit: number;
  remaining: number;
  resetAt: Date;
}

export interface RateLimiter {
  hit(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult>;
}

const windowStart = (windowSeconds: number, now = Date.now()) => new Date(Math.floor(now / (windowSeconds * 1000)) * windowSeconds * 1000);

const result = (count: number, limit: number, start: Date, windowSeconds: number): RateLimitResult => ({
  allowed: count <= limit,
  count,
  limit,
  remaining: Math.max(0, limit - count),
  resetAt: new Date(start.getTime() + windowSeconds * 1000),
});

/** Fixed-window counter in memory. Used in tests and as a fallback if Postgres is unreachable. */
export class MemoryRateLimiter implements RateLimiter {
  private buckets = new Map<string, { start: number; count: number }>();
  async hit(key: string, limit: number, windowSeconds: number) {
    const start = windowStart(windowSeconds);
    const b = this.buckets.get(key);
    const count = b && b.start === start.getTime() ? b.count + 1 : 1;
    this.buckets.set(key, { start: start.getTime(), count });
    return result(count, limit, start, windowSeconds);
  }
}

/**
 * Fixed-window counter in Postgres, so every serverless instance shares one count.
 * One round trip per request: an upsert that resets the counter when the window rolls over.
 */
export class PostgresRateLimiter implements RateLimiter {
  private readonly fallback = new MemoryRateLimiter();
  constructor(private readonly db: Db) {}

  async hit(key: string, limit: number, windowSeconds: number) {
    const start = windowStart(windowSeconds);
    try {
      const rows = await this.db.$queryRaw<{ count: number }[]>`
        INSERT INTO "RateLimitBucket" ("key", "windowStart", "count") VALUES (${key}, ${start}, 1)
        ON CONFLICT ("key") DO UPDATE SET
          "count" = CASE WHEN "RateLimitBucket"."windowStart" = EXCLUDED."windowStart" THEN "RateLimitBucket"."count" + 1 ELSE 1 END,
          "windowStart" = EXCLUDED."windowStart"
        RETURNING "count"`;
      return result(Number(rows[0]?.count ?? 1), limit, start, windowSeconds);
    } catch (err) {
      logger.warn({ err: (err as Error).message }, 'rate limiter falling back to memory');
      return this.fallback.hit(key, limit, windowSeconds);
    }
  }
}
