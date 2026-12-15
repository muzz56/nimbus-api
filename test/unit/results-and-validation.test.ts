import { GraphQLError } from 'graphql';
import { describe, expect, it } from 'vitest';
import { DomainRejection, ServiceError } from '../../src/errors';
import { asResult } from '../../src/graphql/results';
import { address, iccid, parse, phoneNumber, testCard } from '../../src/graphql/validation';
import { isAllowedOrigin } from '../../src/plugins/cors';

describe('asResult', () => {
  it('turns a decline into a PaymentDeclinedError union member', async () => {
    const r = await asResult(['Order', 'PaymentDeclinedError'], async () => {
      throw new DomainRejection('PAYMENT_DECLINED', 'Declined', { declineCode: 'generic_decline' });
    });
    expect(r).toMatchObject({ __typename: 'PaymentDeclinedError', declineCode: 'generic_decline' });
  });

  it('turns a downstream outage into ServiceUnavailableError with retry advice', async () => {
    const r = await asResult(['ServiceUnavailableError'], async () => {
      throw new ServiceError('esim', 'circuit_open', 'open', 12_000);
    });
    expect(r).toMatchObject({ __typename: 'ServiceUnavailableError', service: 'ESIM', retryAfterSeconds: 12 });
  });

  it('throws a GraphQLError when the failure is not part of this union', async () => {
    const err = await asResult(['Quote'], async () => {
      throw new ServiceError('payments', 'timeout', 't');
    }).catch((e) => e);
    expect(err).toBeInstanceOf(GraphQLError);
    expect(err.extensions.code).toBe('SERVICE_UNAVAILABLE');
  });

  it('lets unexpected errors through untouched (Yoga masks them)', async () => {
    await expect(asResult(['Quote'], async () => Promise.reject(new TypeError('bug')))).rejects.toBeInstanceOf(TypeError);
  });
});

describe('zod inputs', () => {
  it('normalises phone numbers and rejects short ones', () => {
    expect(parse(phoneNumber, '+1 (206) 555-0142')).toEqual({ ok: true, data: '2065550142' });
    expect(parse(phoneNumber, '555-0142').ok).toBe(false);
  });

  it('checks ICCID shape', () => {
    expect(parse(iccid, '8999 9000 0000 0000 0015').ok).toBe(true);
    expect(parse(iccid, '1234').ok).toBe(false);
  });

  it('reports one issue per bad address field', () => {
    const r = parse(address, { name: 'J', line1: '1', city: 'Seattle', state: 'XX', zip: '9' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.issues.map((i) => i.field).sort()).toEqual(['line1', 'name', 'state', 'zip']);
  });

  it('accepts two-digit card years', () => {
    const r = parse(testCard, { number: '4242 4242 4242 4242', expMonth: 12, expYear: 30, cvc: '123', holderName: 'Jo Park' });
    expect(r.ok && r.data.expYear).toBe(2030);
  });
});

describe('CORS allow-list', () => {
  it('allows the two frontends and localhost, nothing else', () => {
    expect(isAllowedOrigin('https://muzz56.github.io')).toBe(true);
    expect(isAllowedOrigin('https://muzz56.vercel.app')).toBe(true);
    expect(isAllowedOrigin('http://localhost:5173')).toBe(true);
    expect(isAllowedOrigin('http://127.0.0.1:8081')).toBe(true);
    expect(isAllowedOrigin('https://evil.example')).toBe(false);
    expect(isAllowedOrigin('https://muzz56.github.io.evil.example')).toBe(false);
    expect(isAllowedOrigin(null)).toBe(false);
  });
});
