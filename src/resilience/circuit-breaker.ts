export type BreakerState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface BreakerOptions {
  /** Consecutive failures that open the circuit. */
  failureThreshold?: number;
  /** How long the circuit stays open before letting one trial request through. */
  cooldownMs?: number;
  now?: () => number;
}

/**
 * Classic three-state circuit breaker.
 * CLOSED: requests flow; consecutive failures are counted.
 * OPEN: requests fail fast until the cooldown passes.
 * HALF_OPEN: one trial request; success closes, failure re-opens.
 */
export class CircuitBreaker {
  private state: BreakerState = 'CLOSED';
  private failures = 0;
  private openedAt = 0;
  private trialInFlight = false;
  readonly failureThreshold: number;
  readonly cooldownMs: number;
  private readonly now: () => number;

  constructor(opts: BreakerOptions = {}) {
    this.failureThreshold = opts.failureThreshold ?? 5;
    this.cooldownMs = opts.cooldownMs ?? 15_000;
    this.now = opts.now ?? Date.now;
  }

  /** Returns true if a request may proceed. Moves OPEN → HALF_OPEN after the cooldown. */
  tryAcquire(): boolean {
    if (this.state === 'OPEN') {
      if (this.now() - this.openedAt < this.cooldownMs) return false;
      this.state = 'HALF_OPEN';
      this.trialInFlight = false;
    }
    if (this.state === 'HALF_OPEN') {
      if (this.trialInFlight) return false;
      this.trialInFlight = true;
    }
    return true;
  }

  onSuccess() {
    this.state = 'CLOSED';
    this.failures = 0;
    this.trialInFlight = false;
  }

  onFailure() {
    if (this.state === 'HALF_OPEN') return this.open();
    this.failures += 1;
    if (this.failures >= this.failureThreshold) this.open();
  }

  /** Milliseconds until a trial request will be allowed. */
  retryAfterMs() {
    return this.state === 'OPEN' ? Math.max(0, this.cooldownMs - (this.now() - this.openedAt)) : 0;
  }

  snapshot() {
    // Report HALF_OPEN once the cooldown passed, even before the next request arrives.
    const state = this.state === 'OPEN' && this.retryAfterMs() === 0 ? 'HALF_OPEN' : this.state;
    return { state, failures: this.failures, retryAfterMs: this.retryAfterMs() };
  }

  private open() {
    this.state = 'OPEN';
    this.openedAt = this.now();
    this.trialInFlight = false;
  }
}
