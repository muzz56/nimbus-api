import { Adapter } from './base';

export interface CardInput {
  number: string;
  expMonth: number;
  expYear: number;
  cvc: string;
  holderName: string;
}
export interface CardToken {
  token: string;
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
}
export interface Charge {
  id: string;
  amountCents: number;
  status: string;
}
export interface Refund {
  id: string;
  chargeId: string;
  amountCents: number;
  refundedCents: number;
  status: 'refunded' | 'partially_refunded';
}

export class PaymentsAdapter extends Adapter {
  /** Card → token. The gateway forwards the card and never stores the number. */
  async tokenize(card: CardInput): Promise<CardToken> {
    // Tokenising is retried only via the safe flag: it creates nothing chargeable.
    const res = await this.send<CardToken>({ method: 'POST', path: '/v1/tokens', body: card }, { safe: true });
    return this.unwrap(res, { invalid_number: 'INVALID_CARD', not_test_card: 'INVALID_CARD', expired_card: 'INVALID_CARD', invalid_cvc: 'INVALID_CARD', invalid_expiry: 'INVALID_CARD' });
  }

  async getToken(token: string): Promise<CardToken> {
    const res = await this.send<CardToken>({ method: 'GET', path: `/v1/tokens/${encodeURIComponent(token)}` });
    return this.unwrap(res, { token_not_found: 'INVALID_CARD' });
  }

  async charge(input: { token: string; amountCents: number; description: string; idempotencyKey: string }): Promise<Charge> {
    const res = await this.send<Charge>(
      { method: 'POST', path: '/v1/charges', body: { token: input.token, amountCents: input.amountCents, description: input.description } },
      { idempotencyKey: input.idempotencyKey },
    );
    return this.unwrap(res, { card_declined: 'PAYMENT_DECLINED', token_not_found: 'PAYMENT_DECLINED' });
  }

  async refund(input: { chargeId: string; amountCents?: number; idempotencyKey: string }): Promise<Refund> {
    const res = await this.send<Refund>(
      { method: 'POST', path: `/v1/charges/${encodeURIComponent(input.chargeId)}/refunds`, body: { amountCents: input.amountCents } },
      { idempotencyKey: input.idempotencyKey },
    );
    return this.unwrap(res);
  }
}
