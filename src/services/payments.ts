/**
 * Mock payments processor. Accepts only published processor test card numbers, so a real
 * card can never be tokenized here. Supports Idempotency-Key on charges and refunds.
 */
import { createService, fault, attempt, header, json, luhnValid, problem, shortId, withIdempotency, type Route } from './kit';

type Behaviour = 'OK' | 'DECLINE' | 'INSUFFICIENT' | 'FLAKY';

export const TEST_CARDS: Record<string, { brand: string; behaviour: Behaviour; label: string }> = {
  '4242424242424242': { brand: 'VISA', behaviour: 'OK', label: 'Visa, succeeds' },
  '4000056655665556': { brand: 'VISA', behaviour: 'OK', label: 'Visa debit, succeeds' },
  '5555555555554444': { brand: 'MASTERCARD', behaviour: 'OK', label: 'Mastercard, succeeds' },
  '2223003122003222': { brand: 'MASTERCARD', behaviour: 'OK', label: 'Mastercard 2-series, succeeds' },
  '378282246310005': { brand: 'AMEX', behaviour: 'OK', label: 'Amex, succeeds' },
  '6011111111111117': { brand: 'DISCOVER', behaviour: 'OK', label: 'Discover, succeeds' },
  '4000000000000002': { brand: 'VISA', behaviour: 'DECLINE', label: 'Visa, always declined' },
  '4000000000009995': { brand: 'VISA', behaviour: 'INSUFFICIENT', label: 'Visa, insufficient funds' },
  '4000000000000119': { brand: 'VISA', behaviour: 'FLAKY', label: 'Visa, processor drops the first response' },
};

const routes: Route[] = [
  [
    'POST',
    /^\/v1\/tokens$/,
    async (req, _p, env) => {
      const b = (req.body ?? {}) as { number?: string; expMonth?: number; expYear?: number; cvc?: string };
      const number = String(b.number ?? '').replace(/\D/g, '');
      if (!luhnValid(number) || number.length < 13) return problem(422, 'invalid_number', 'That card number is not valid.', { field: 'number' });
      const card = TEST_CARDS[number];
      if (!card)
        return problem(422, 'not_test_card', 'Test mode only accepts published test cards, such as 4242 4242 4242 4242.', { field: 'number' });
      const now = new Date(env.now());
      const expMonth = Number(b.expMonth);
      const expYear = Number(b.expYear);
      if (!(expMonth >= 1 && expMonth <= 12) || !(expYear >= 2000))
        return problem(422, 'invalid_expiry', 'Enter a valid expiry date.', { field: 'expiry' });
      if (expYear < now.getFullYear() || (expYear === now.getFullYear() && expMonth < now.getMonth() + 1))
        return problem(422, 'expired_card', 'This card has expired.', { field: 'expiry' });
      const cvcLen = card.brand === 'AMEX' ? 4 : 3;
      if (!new RegExp(`^\\d{${cvcLen}}$`).test(String(b.cvc ?? ''))) return problem(422, 'invalid_cvc', `Enter the ${cvcLen}-digit security code.`, { field: 'cvc' });
      const token = shortId('tok');
      await env.db.svcPaymentToken.create({
        data: { token, brand: card.brand, last4: number.slice(-4), expMonth, expYear, behaviour: card.behaviour },
      });
      return json(201, { token, brand: card.brand, last4: number.slice(-4), expMonth, expYear });
    },
  ],
  [
    'GET',
    /^\/v1\/tokens\/([^/]+)$/,
    async (_req, [token], env) => {
      const t = await env.db.svcPaymentToken.findUnique({ where: { token } });
      if (!t) return problem(404, 'token_not_found', 'That payment token is not valid. Tokenize the card again.', { field: 'token' });
      return json(200, { token: t.token, brand: t.brand, last4: t.last4, expMonth: t.expMonth, expYear: t.expYear });
    },
  ],
  [
    'POST',
    /^\/v1\/charges$/,
    async (req, _p, env) => {
      const key = header(req, 'idempotency-key');
      if (!key) return problem(400, 'idempotency_key_required', 'Charges require an Idempotency-Key header.');
      const replayOrRun = await withIdempotency(env, 'payments:charge', key, async () => {
        const b = (req.body ?? {}) as { token?: string; amountCents?: number; description?: string };
        const amount = Number(b.amountCents);
        if (!Number.isInteger(amount) || amount <= 0) return problem(422, 'invalid_amount', 'Amount must be a positive number of cents.');
        const tok = await env.db.svcPaymentToken.findUnique({ where: { token: String(b.token) } });
        if (!tok) return problem(404, 'token_not_found', 'Unknown payment token.');
        if (fault(req) === 'REJECT' || tok.behaviour === 'DECLINE')
          return problem(402, 'card_declined', 'Your card was declined. Try a different test card.', { declineCode: 'generic_decline' });
        if (tok.behaviour === 'INSUFFICIENT')
          return problem(402, 'card_declined', 'Insufficient funds on this card. Try a different test card.', { declineCode: 'insufficient_funds' });
        const id = shortId('ch');
        await env.db.svcPaymentCharge.create({ data: { id, token: tok.token, amountCents: amount, description: String(b.description ?? '') } });
        return json(201, { id, amountCents: amount, status: 'succeeded' });
      });
      // FLAKY: the charge went through but the first response is "lost". The client retries
      // with the same key and gets the stored result, so the customer is charged once.
      const flakyCard = await isFlakyToken(env, req.body);
      if ((fault(req) === 'FLAKY' || flakyCard) && attempt(req) === 1 && replayOrRun.status === 201)
        return problem(503, 'upstream_timeout', 'Processor response lost (demo fault)');
      return replayOrRun;
    },
  ],
  [
    'POST',
    /^\/v1\/charges\/([^/]+)\/refunds$/,
    async (req, [chargeId], env) => {
      const key = header(req, 'idempotency-key');
      if (!key) return problem(400, 'idempotency_key_required', 'Refunds require an Idempotency-Key header.');
      return withIdempotency(env, 'payments:refund', key, async () => {
        const charge = await env.db.svcPaymentCharge.findUnique({ where: { id: chargeId } });
        if (!charge) return problem(404, 'charge_not_found', 'Unknown charge.');
        const amount = Number((req.body as { amountCents?: number })?.amountCents ?? charge.amountCents - charge.refundedCents);
        if (!Number.isInteger(amount) || amount <= 0 || amount > charge.amountCents - charge.refundedCents)
          return problem(422, 'invalid_refund', 'Refund amount exceeds what is left on the charge.');
        const updated = await env.db.svcPaymentCharge.update({ where: { id: chargeId }, data: { refundedCents: { increment: amount } } });
        return json(201, {
          id: shortId('re'),
          chargeId,
          amountCents: amount,
          refundedCents: updated.refundedCents,
          status: updated.refundedCents >= updated.amountCents ? 'refunded' : 'partially_refunded',
        });
      });
    },
  ],
];

async function isFlakyToken(env: Parameters<Route[2]>[2], body: unknown) {
  const token = (body as { token?: string })?.token;
  if (!token) return false;
  const tok = await env.db.svcPaymentToken.findUnique({ where: { token } });
  return tok?.behaviour === 'FLAKY';
}

export const paymentsService = createService('payments', routes, { customFlaky: [/^\/v1\/charges$/] });
