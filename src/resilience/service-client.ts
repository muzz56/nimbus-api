import { randomUUID } from 'node:crypto';
import { ServiceError, type ServiceName } from '../errors';
import type { Logger } from '../logger';
import type { ServiceRequest, ServiceResponse, Transport } from '../transport/types';
import { backoffDelay, sleep as realSleep, TimeoutError, withTimeout } from './backoff';
import { CircuitBreaker } from './circuit-breaker';

export interface ServiceClientOptions {
  timeoutMs: number;
  /** Extra attempts after the first one. */
  retries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  failureThreshold: number;
  cooldownMs: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  now?: () => number;
}

export interface CallOptions {
  /** Sent as Idempotency-Key. Makes a POST safe to retry. */
  idempotencyKey?: string;
  /** Marks a non-GET request as safe to retry without a key (pure reads over POST). */
  safe?: boolean;
  /** Demo fault mode forwarded to the mock service (NONE, SLOW, FLAKY, DOWN). */
  fault?: string;
  /** Breakers are per service; demo faults get their own key so one user's outage stays theirs. */
  breakerKey?: string;
  requestId?: string;
}

const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);

/**
 * The resilience wrapper every adapter uses:
 *   circuit breaker → per-attempt timeout → retries with exponential backoff and jitter.
 * Only safe requests are retried: GETs, requests with an idempotency key, or ones marked safe.
 * Returns 2xx and non-retryable 4xx responses for the adapter to map; throws ServiceError otherwise.
 */
export class ServiceClient {
  private readonly breakers = new Map<string, CircuitBreaker>();
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    readonly service: ServiceName,
    private readonly transport: Transport,
    readonly opts: ServiceClientOptions,
    private readonly log?: Logger,
  ) {
    this.sleep = opts.sleep ?? realSleep;
  }

  breaker(key = 'shared') {
    let b = this.breakers.get(key);
    if (!b) {
      b = new CircuitBreaker({ failureThreshold: this.opts.failureThreshold, cooldownMs: this.opts.cooldownMs, now: this.opts.now });
      this.breakers.set(key, b);
    }
    return b;
  }

  async call<T = any>(req: ServiceRequest, options: CallOptions = {}): Promise<ServiceResponse<T>> {
    const breaker = this.breaker(options.breakerKey);
    if (!breaker.tryAcquire()) {
      this.log?.warn({ service: this.service, path: req.path }, 'circuit open, failing fast');
      throw new ServiceError(this.service, 'circuit_open', `${this.service} circuit is open`, breaker.retryAfterMs());
    }

    const retryable = req.method === 'GET' || !!options.idempotencyKey || !!options.safe;
    const maxAttempts = retryable ? this.opts.retries + 1 : 1;
    const requestId = options.requestId ?? randomUUID();
    let lastKind: 'timeout' | 'unavailable' = 'unavailable';
    let lastDetail = '';
    let retryAfterMs: number | undefined;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const started = Date.now();
      try {
        const headers: Record<string, string> = {
          ...req.headers,
          'x-request-id': requestId,
          'x-attempt': String(attempt),
        };
        if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;
        if (options.fault && options.fault !== 'NONE') headers['x-demo-fault'] = options.fault;

        const res = await withTimeout(this.opts.timeoutMs, (signal) => this.transport(this.service, { ...req, headers, signal }));
        const ms = Date.now() - started;

        if (!RETRYABLE_STATUS.has(res.status)) {
          breaker.onSuccess();
          this.log?.debug({ service: this.service, path: req.path, status: res.status, attempt, ms }, 'service call');
          return res as ServiceResponse<T>;
        }
        lastKind = 'unavailable';
        lastDetail = `HTTP ${res.status}`;
        const ra = Number(res.headers?.['retry-after']);
        retryAfterMs = Number.isFinite(ra) && ra > 0 ? ra * 1000 : undefined;
      } catch (err) {
        lastKind = err instanceof TimeoutError ? 'timeout' : 'unavailable';
        lastDetail = (err as Error).message;
        retryAfterMs = undefined;
      }

      breaker.onFailure();
      this.log?.warn(
        { service: this.service, path: req.path, attempt, maxAttempts, kind: lastKind, detail: lastDetail },
        'service call failed',
      );
      if (attempt < maxAttempts) {
        // Stop early if this failure just opened the breaker.
        if (!breaker.tryAcquire()) break;
        const delay = Math.max(retryAfterMs ?? 0, backoffDelay(attempt, this.opts.baseDelayMs, this.opts.maxDelayMs, this.opts.random));
        await this.sleep(delay);
      }
    }

    throw new ServiceError(this.service, lastKind, `${this.service} ${req.method} ${req.path} failed: ${lastDetail}`, retryAfterMs ?? breaker.retryAfterMs());
  }
}
