import { describe, expect, it } from 'vitest';
import { CircuitBreaker } from '../../src/resilience/circuit-breaker';

describe('CircuitBreaker', () => {
  const make = () => {
    let now = 0;
    const b = new CircuitBreaker({ failureThreshold: 3, cooldownMs: 1000, now: () => now });
    return { b, advance: (ms: number) => (now += ms) };
  };

  it('stays closed below the failure threshold', () => {
    const { b } = make();
    b.onFailure();
    b.onFailure();
    expect(b.snapshot().state).toBe('CLOSED');
    expect(b.tryAcquire()).toBe(true);
  });

  it('opens after consecutive failures and fails fast', () => {
    const { b } = make();
    for (let i = 0; i < 3; i++) b.onFailure();
    expect(b.snapshot().state).toBe('OPEN');
    expect(b.tryAcquire()).toBe(false);
    expect(b.retryAfterMs()).toBe(1000);
  });

  it('a success resets the failure count', () => {
    const { b } = make();
    b.onFailure();
    b.onFailure();
    b.onSuccess();
    b.onFailure();
    expect(b.snapshot()).toMatchObject({ state: 'CLOSED', failures: 1 });
  });

  it('allows exactly one trial request after the cooldown (half-open)', () => {
    const { b, advance } = make();
    for (let i = 0; i < 3; i++) b.onFailure();
    advance(1000);
    expect(b.snapshot().state).toBe('HALF_OPEN');
    expect(b.tryAcquire()).toBe(true);
    expect(b.tryAcquire()).toBe(false);
  });

  it('closes when the trial succeeds and re-opens when it fails', () => {
    const ok = make();
    for (let i = 0; i < 3; i++) ok.b.onFailure();
    ok.advance(1000);
    ok.b.tryAcquire();
    ok.b.onSuccess();
    expect(ok.b.snapshot().state).toBe('CLOSED');

    const bad = make();
    for (let i = 0; i < 3; i++) bad.b.onFailure();
    bad.advance(1000);
    bad.b.tryAcquire();
    bad.b.onFailure();
    expect(bad.b.snapshot().state).toBe('OPEN');
    expect(bad.b.tryAcquire()).toBe(false);
  });
});
