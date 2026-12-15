import { describe, expect, it } from 'vitest';
import { db, eventually, key, makeApp } from './helpers';

const ORDER = `mutation($i: PlaceUpgradeOrderInput!) { placeUpgradeOrder(input: $i) { __typename ... on Order { id status dueToday { cents } monthly { cents } details } ... on UserError { code message } ... on OutOfStockError { sku } } }`;

describe('phone upgrade', () => {
  const app = makeApp();

  it('checks eligibility, quotes a trade-in, prices financing and places a pickup order', async () => {
    const s = await app.signIn('alex@nimbus.example');
    await app.ok(`mutation { resetDemoData { id } }`, {}, s.token);
    const elig = await app.ok(`{ upgradeEligibility { eligible currentPlan { id } } me { paymentMethods { id } } }`, {}, s.token);
    expect(elig.upgradeEligibility).toEqual({ eligible: true, currentPlan: { id: 'breeze' } });

    const trade = (await app.ok(`{ tradeInQuote(input: { modelId: "vela-4", condition: GOOD }) { __typename ... on TradeInQuote { id credit { cents } model { name } } } }`, {}, s.token)).tradeInQuote;
    expect(trade.credit.cents).toBe(11000);
    const cracked = (await app.ok(`{ tradeInQuote(input: { modelId: "vela-4", condition: CRACKED }) { ... on TradeInQuote { credit { cents } } } }`, {}, s.token)).tradeInQuote;
    expect(cracked.credit.cents).toBe(4400);

    const fin = (await app.ok(`query($t: ID) { financingQuote(input: { sku: "LUMIO-ONE-DUSK-128", downPaymentCents: 5000, tradeInQuoteId: $t }) { financedAmount { cents } monthlyPayment { cents } months aprPercent } }`, { t: trade.id }, s.token)).financingQuote;
    expect(fin).toEqual({ financedAmount: { cents: 33900 }, monthlyPayment: { cents: 1413 }, months: 24, aprPercent: 0 });

    const order = (
      await app.ok(ORDER, {
        i: { sku: 'LUMIO-ONE-DUSK-128', financing: true, downPaymentCents: 5000, tradeInQuoteId: trade.id, protection: true, delivery: { method: 'PICKUP', storeId: 'harbor' }, paymentMethodId: elig.me.paymentMethods[0].id, idempotencyKey: key() },
      }, s.token)
    ).placeUpgradeOrder;
    expect(order.__typename).toBe('Order');
    expect(order.monthly.cents).toBe(1413 + 900);
    expect(order.details.tradeIn).toMatchObject({ modelId: 'vela-4', creditCents: 11000 });

    const second = await app.ok(`{ upgradeEligibility { eligible reason } }`, {}, s.token);
    expect(second.upgradeEligibility.eligible).toBe(false);

    const done = await eventually(
      () => app.ok(`query($id: ID!) { order(id: $id) { status isTerminal events { status } delivery { method store { name } } } }`, { id: order.id }, s.token),
      (r) => r.order.isTerminal,
    );
    expect(done.order.events.map((e: { status: string }) => e.status)).toEqual(['PLACED', 'PROCESSING', 'READY_FOR_PICKUP', 'COMPLETED']);
    expect(done.order.delivery.store.name).toMatch(/Harbor Point/);
  });

  it('returns OutOfStockError for a sold-out variant without charging', async () => {
    const s = await app.signIn('alex@nimbus.example');
    await app.ok(`mutation { resetDemoData { id } }`, {}, s.token);
    const pm = (await app.ok(`{ me { paymentMethods { id } } }`, {}, s.token)).me.paymentMethods[0].id;
    const before = await db.payment.count({ where: { customerId: s.customerId } });
    const r = (await app.ok(ORDER, { i: { sku: 'LUMIO-ONE-PRO-GRAPHITE-1024', financing: false, delivery: { method: 'PICKUP', storeId: 'union' }, paymentMethodId: pm, idempotencyKey: key() } }, s.token)).placeUpgradeOrder;
    expect(r).toMatchObject({ __typename: 'OutOfStockError', sku: 'LUMIO-ONE-PRO-GRAPHITE-1024' });
    expect(await db.payment.count({ where: { customerId: s.customerId } })).toBe(before);
  });

  it('cancels an unshipped order, refunds it and returns the stock', async () => {
    const s = await app.signIn('alex@nimbus.example');
    await app.ok(`mutation { resetDemoData { id } }`, {}, s.token);
    const pm = (await app.ok(`{ me { paymentMethods { id } } }`, {}, s.token)).me.paymentMethods[0].id;
    const sku = 'VELA-5-OCEAN-128';
    const stock = (await db.svcInventorySku.findUniqueOrThrow({ where: { sku } })).stock;
    const order = (await app.ok(ORDER, { i: { sku, financing: false, delivery: { method: 'SHIP', address: { name: 'Alex Moreno', line1: '1200 Alder St', city: 'Seattle', state: 'WA', zip: '98101' } }, paymentMethodId: pm, idempotencyKey: key() } }, s.token)).placeUpgradeOrder;
    expect((await db.svcInventorySku.findUniqueOrThrow({ where: { sku } })).stock).toBe(stock - 1);
    const cancelled = await app.ok(`mutation($id: ID!) { cancelOrder(orderId: $id) { status payment { status refunded { cents } } } }`, { id: order.id }, s.token);
    expect(cancelled.cancelOrder).toEqual({ status: 'CANCELLED', payment: { status: 'REFUNDED', refunded: { cents: order.dueToday.cents } } });
    expect((await db.svcInventorySku.findUniqueOrThrow({ where: { sku } })).stock).toBe(stock);
  });

  it('validates delivery details', async () => {
    const s = await app.signIn('alex@nimbus.example');
    const r = (await app.ok(ORDER, { i: { sku: 'VELA-5-OCEAN-128', financing: false, delivery: { method: 'SHIP' }, paymentMethodId: 'x', idempotencyKey: key() } }, s.token)).placeUpgradeOrder;
    expect(r).toMatchObject({ __typename: 'ValidationError' });
  });

  it('is not available without an active line', async () => {
    const s = await app.signIn();
    const r = await app.ok(`{ upgradeEligibility { eligible reason } }`, {}, s.token);
    expect(r.upgradeEligibility.eligible).toBe(false);
  });
});

describe('number port-in', () => {
  const app = makeApp();
  const SUBMIT = `mutation($i: SubmitPortRequestInput!) { submitPortRequest(input: $i) { __typename ... on PortRequest { id status } ... on UserError { code message } ... on NotEligibleError { reason } } }`;
  const STATUS = `query($id: ID!) { portRequest(id: $id) { status isTerminal rejectionReason } }`;
  const input = (o: object = {}) => ({ kind: 'MOBILE', phoneNumber: '(512) 555-0188', provider: 'Pinecone Mobile', accountNumber: 'PM-48213', pin: '4821', holderName: 'Jo Park', idempotencyKey: key(), ...o });

  it('checks eligibility up front', async () => {
    const r = await app.ok(`{ ok: portEligibility(phoneNumber: "5125550188") { eligible } no: portEligibility(phoneNumber: "5125550000") { eligible reason } }`);
    expect(r.ok.eligible).toBe(true);
    expect(r.no).toMatchObject({ eligible: false });
  });

  it('moves a mobile number through every step to COMPLETED', async () => {
    const s = await app.signIn();
    const port = (await app.ok(SUBMIT, { i: input() }, s.token)).submitPortRequest;
    expect(port).toMatchObject({ __typename: 'PortRequest', status: 'SUBMITTED' });
    const done = await eventually(() => app.ok(STATUS, { id: port.id }, s.token), (r) => r.portRequest.isTerminal);
    expect(done.portRequest.status).toBe('COMPLETED');
    const stored = await db.portRequest.findUniqueOrThrow({ where: { id: port.id } });
    expect(stored.accountNumber).toBe('••••8213');
  });

  it('rejects a wrong transfer PIN with a reason', async () => {
    const s = await app.signIn();
    const port = (await app.ok(SUBMIT, { i: input({ pin: '0000', phoneNumber: '5125550189' }) }, s.token)).submitPortRequest;
    const done = await eventually(() => app.ok(STATUS, { id: port.id }, s.token), (r) => r.portRequest.isTerminal);
    expect(done.portRequest).toMatchObject({ status: 'REJECTED', rejectionReason: expect.stringMatching(/PIN/) });
  });

  it('refuses ineligible numbers and bad input', async () => {
    const s = await app.signIn();
    expect((await app.ok(SUBMIT, { i: input({ phoneNumber: '5125550000' }) }, s.token)).submitPortRequest.__typename).toBe('NotEligibleError');
    expect((await app.ok(SUBMIT, { i: input({ phoneNumber: '2065550142' }) }, s.token)).submitPortRequest.reason).toMatch(/already with Nimbus/);
    const bad = (await app.ok(SUBMIT, { i: input({ pin: '12', phoneNumber: '123' }) }, s.token)).submitPortRequest;
    expect(bad.__typename).toBe('ValidationError');
  });
});
