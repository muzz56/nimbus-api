import { describe, expect, it, vi } from 'vitest';
import { ServiceError } from '../../src/errors';
import { backoffDelay } from '../../src/resilience/backoff';
import { ServiceClient, type ServiceClientOptions } from '../../src/resilience/service-client';
import type { ServiceRequest, ServiceResponse, Transport } from '../../src/transport/types';

const opts = (o: Partial<ServiceClientOptions> = {}): ServiceClientOptions => ({
  timeoutMs: 50,
  retries: 2,
  baseDelayMs: 100,
  maxDelayMs: 1000,
  failureThreshold: 5,
  cooldownMs: 10_000,
  sleep: vi.fn(async () => {}),
  random: () => 1,
  ...o,
});

/** A transport that replays scripted responses and records each request. */
function scripted(...responses: (ServiceResponse | 'hang' | Error)[]) {
  const calls: ServiceRequest[] = [];
  const transport: Transport = async (_service, req) => {
    calls.push(req);
    const next = responses.shift() ?? { status: 200, body: {} };
    if (next === 'hang') return new Promise(() => {});
    if (next instanceof Error) throw next;
    return next;
  };
  return { transport, calls };
}

describe('backoffDelay', () => {
  it('grows exponentially and stays within [exp/2, exp], capped at max', () => {
    expect(backoffDelay(1, 100, 1000, () => 0)).toBe(50);
    expect(backoffDelay(1, 100, 1000, () => 1)).toBe(100);
    expect(backoffDelay(3, 100, 1000, () => 1)).toBe(400);
    expect(backoffDelay(10, 100, 1000, () => 1)).toBe(1000);
  });
});

describe('ServiceClient', () => {
  it('retries a GET on 503 with backoff, then succeeds', async () => {
    const { transport, calls } = scripted({ status: 503, body: {} }, { status: 503, body: {} }, { status: 200, body: { ok: true } });
    const o = opts();
    const client = new ServiceClient('esim', transport, o);
    const res = await client.call({ method: 'GET', path: '/v1/x' });
    expect(res.body).toEqual({ ok: true });
    expect(calls.map((c) => c.headers?.['x-attempt'])).toEqual(['1', '2', '3']);
    expect(o.sleep).toHaveBeenNthCalledWith(1, 100);
    expect(o.sleep).toHaveBeenNthCalledWith(2, 200);
  });

  it('never retries a POST without an idempotency key (no duplicate side effects)', async () => {
    const { transport, calls } = scripted({ status: 503, body: {} });
    const client = new ServiceClient('payments', transport, opts());
    await expect(client.call({ method: 'POST', path: '/v1/charges' })).rejects.toBeInstanceOf(ServiceError);
    expect(calls).toHaveLength(1);
  });

  it('retries a POST that carries an idempotency key and sends the same key each time', async () => {
    const { transport, calls } = scripted({ status: 502, body: {} }, { status: 201, body: { id: 'ch_1' } });
    const client = new ServiceClient('payments', transport, opts());
    const res = await client.call({ method: 'POST', path: '/v1/charges' }, { idempotencyKey: 'order-123' });
    expect(res.status).toBe(201);
    expect(calls.map((c) => c.headers?.['idempotency-key'])).toEqual(['order-123', 'order-123']);
  });

  it('returns business 4xx responses without retrying', async () => {
    const { transport, calls } = scripted({ status: 402, body: { code: 'card_declined' } });
    const client = new ServiceClient('payments', transport, opts());
    const res = await client.call({ method: 'POST', path: '/v1/charges' }, { idempotencyKey: 'k1' });
    expect(res.status).toBe(402);
    expect(calls).toHaveLength(1);
  });

  it('times out each attempt and reports a timeout', async () => {
    const { transport, calls } = scripted('hang', 'hang', 'hang');
    const client = new ServiceClient('inventory', transport, opts({ timeoutMs: 10 }));
    const err = await client.call({ method: 'GET', path: '/slow' }).catch((e) => e);
    expect(err).toBeInstanceOf(ServiceError);
    expect(err.kind).toBe('timeout');
    expect(calls).toHaveLength(3);
    expect(calls[0].signal?.aborted).toBe(true);
  });

  it('treats network errors as retryable', async () => {
    const { transport } = scripted(new Error('ECONNRESET'), { status: 200, body: 'ok' });
    const client = new ServiceClient('porting', transport, opts());
    expect((await client.call({ method: 'GET', path: '/x' })).body).toBe('ok');
  });

  it('opens the circuit after repeated failures and then fails fast without calling the service', async () => {
    const { transport, calls } = scripted(...Array.from({ length: 10 }, () => ({ status: 503, body: {} })));
    const client = new ServiceClient('esim', transport, opts({ retries: 0, failureThreshold: 3 }));
    for (let i = 0; i < 3; i++) await client.call({ method: 'GET', path: '/x' }).catch(() => null);
    expect(client.breaker().snapshot().state).toBe('OPEN');
    const err = await client.call({ method: 'GET', path: '/x' }).catch((e) => e);
    expect(err.kind).toBe('circuit_open');
    expect(calls).toHaveLength(3);
  });

  it('keeps separate breakers per key so a demo outage does not trip the shared one', async () => {
    const { transport } = scripted(...Array.from({ length: 5 }, () => ({ status: 503, body: {} })));
    const client = new ServiceClient('payments', transport, opts({ retries: 0, failureThreshold: 2 }));
    for (let i = 0; i < 2; i++) await client.call({ method: 'GET', path: '/x' }, { breakerKey: 'demo:c1' }).catch(() => null);
    expect(client.breaker('demo:c1').snapshot().state).toBe('OPEN');
    expect(client.breaker('shared').snapshot().state).toBe('CLOSED');
  });

  it('forwards demo faults as a header', async () => {
    const { transport, calls } = scripted({ status: 200, body: {} });
    await new ServiceClient('esim', transport, opts()).call({ method: 'GET', path: '/x' }, { fault: 'FLAKY' });
    expect(calls[0].headers?.['x-demo-fault']).toBe('FLAKY');
  });
});
