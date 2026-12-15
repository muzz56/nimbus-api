import { describe, expect, it, vi } from 'vitest';
import { createServiceClients } from '../../src/adapters';
import { PaymentsAdapter } from '../../src/adapters/payments';
import { DomainRejection, ServiceError } from '../../src/errors';
import type { Transport } from '../../src/transport/types';

const clientsWith = (transport: Transport) => createServiceClients(transport, { sleep: async () => {} });

describe('PaymentsAdapter error mapping', () => {
  it('maps a 402 decline to a PAYMENT_DECLINED rejection with the decline code', async () => {
    const transport: Transport = async () => ({ status: 402, body: { code: 'card_declined', message: 'Declined', declineCode: 'insufficient_funds' } });
    const adapter = new PaymentsAdapter(clientsWith(transport).payments);
    const err = await adapter.charge({ token: 't', amountCents: 100, description: 'x', idempotencyKey: 'k' }).catch((e) => e);
    expect(err).toBeInstanceOf(DomainRejection);
    expect(err.code).toBe('PAYMENT_DECLINED');
    expect(err.details.declineCode).toBe('insufficient_funds');
  });

  it('maps tokenization 422s to INVALID_CARD with the field', async () => {
    const transport: Transport = async () => ({ status: 422, body: { code: 'expired_card', message: 'Expired', field: 'expiry' } });
    const err = await new PaymentsAdapter(clientsWith(transport).payments).tokenize({ number: '4', expMonth: 1, expYear: 2020, cvc: '1', holderName: 'x' }).catch((e) => e);
    expect(err.code).toBe('INVALID_CARD');
    expect(err.details.field).toBe('expiry');
  });

  it('throws ServiceError after exhausting retries on 5xx', async () => {
    const transport = vi.fn<Transport>(async () => ({ status: 503, body: {} }));
    const err = await new PaymentsAdapter(clientsWith(transport).payments).charge({ token: 't', amountCents: 1, description: 'x', idempotencyKey: 'k' }).catch((e) => e);
    expect(err).toBeInstanceOf(ServiceError);
    expect(err.service).toBe('payments');
    expect(transport).toHaveBeenCalledTimes(3);
  });

  it('treats an unexpected status without a code as a bad response', async () => {
    const transport: Transport = async () => ({ status: 400, body: {} });
    const err = await new PaymentsAdapter(clientsWith(transport).payments).getToken('t').catch((e) => e);
    expect(err).toBeInstanceOf(ServiceError);
    expect(err.kind).toBe('bad_response');
  });

  it('uses a customer-specific breaker when a demo fault is active', async () => {
    const clients = clientsWith(async () => ({ status: 503, body: {} }));
    const adapter = new PaymentsAdapter(clients.payments, { customerId: 'c1', faults: { payments: 'DOWN' } });
    for (let i = 0; i < 3; i++) await adapter.getToken('t').catch(() => null);
    expect(clients.payments.breaker('demo:c1').snapshot().state).toBe('OPEN');
    expect(clients.payments.breaker('shared').snapshot().state).toBe('CLOSED');
  });
});
