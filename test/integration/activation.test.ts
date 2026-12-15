import { describe, expect, it } from 'vitest';
import { ADD_CARD, CARD, db, eventually, key, makeApp } from './helpers';

const START = `mutation($p: ID!, $promo: String) { startActivation(input: { planId: $p, promoCode: $promo }) { __typename ... on Quote { id nextStep status } ... on UserError { code message } } }`;
const SIM = `mutation($q: ID!, $o: SimOption!, $i: String) { selectSim(input: { quoteId: $q, option: $o, iccid: $i }) { __typename ... on Quote { nextStep pricing { dueToday { cents } lines { label amount { cents } } } } ... on ValidationError { issues { field message } } ... on NotEligibleError { reason } ... on QuoteExpiredError { quoteId } } }`;
const PAY = `mutation($q: ID!, $p: ID!) { setQuotePaymentMethod(input: { quoteId: $q, paymentMethodId: $p }) { __typename ... on Quote { nextStep } } }`;
const SUBMIT = `mutation($q: ID!, $k: String!) { submitActivation(input: { quoteId: $q, idempotencyKey: $k }) { __typename ... on Order { id number status dueToday { cents } esimProfile { id status } } ... on UserError { code message } ... on PaymentDeclinedError { declineCode } ... on ServiceUnavailableError { service retryAfterSeconds } } }`;
const ORDER = `query($id: ID!) { order(id: $id) { status isTerminal events { status } tracking { carrier trackingNumber } esimProfile { status activationCode } } me { account { subscriptions { status phoneNumber simType } } } }`;

async function readyQuote(app: ReturnType<typeof makeApp>, token: string, sim: 'ESIM' | 'SHIP' | 'HAVE_SIM' = 'ESIM', card = CARD()) {
  const q = (await app.ok(START, { p: 'breeze' }, token)).startActivation;
  await app.ok(SIM, { q: q.id, o: sim, i: sim === 'HAVE_SIM' ? '89999000000000000015' : null }, token);
  if (sim === 'SHIP')
    await app.ok(`mutation($q: ID!) { setShippingAddress(input: { quoteId: $q, address: { name: "Jo Park", line1: "1 Main St", city: "Austin", state: "TX", zip: "78701" } }) { __typename } }`, { q: q.id }, token);
  const pm = (await app.ok(ADD_CARD, { card }, token)).addPaymentMethod;
  await app.ok(PAY, { q: q.id, p: pm.id }, token);
  return q.id as string;
}

describe('activation checkout', () => {
  const app = makeApp();

  it('runs plan → sign-in → eSIM → payment → order → installed eSIM → active line', async () => {
    const anon = (await app.ok(START, { p: 'breeze', promo: 'WELCOME10' })).startActivation;
    expect(anon.nextStep).toBe('SIGN_IN');
    const s = await app.signIn();
    const sim = (await app.ok(SIM, { q: anon.id, o: 'ESIM' }, s.token)).selectSim;
    expect(sim.nextStep).toBe('PAYMENT');
    expect(sim.pricing.dueToday.cents).toBe(2675); // $35 - $10 + 7% tax
    const pm = (await app.ok(ADD_CARD, { card: CARD() }, s.token)).addPaymentMethod;
    expect((await app.ok(PAY, { q: anon.id, p: pm.id }, s.token)).setQuotePaymentMethod.nextStep).toBe('REVIEW');

    const order = (await app.ok(SUBMIT, { q: anon.id, k: key() }, s.token)).submitActivation;
    expect(order).toMatchObject({ __typename: 'Order', status: 'PROCESSING', dueToday: { cents: 2675 }, esimProfile: { status: 'REQUESTED' } });

    const done = await eventually(() => app.ok(ORDER, { id: order.id }, s.token), (r) => r.order.isTerminal);
    expect(done.order.status).toBe('COMPLETED');
    expect(done.order.esimProfile.status).toBe('INSTALLED');
    expect(done.order.esimProfile.activationCode).toMatch(/^LPA:1\$/);
    // Fields in one query resolve in parallel, so read the line after the order finished.
    const line = (await app.ok(`{ me { account { subscriptions { status phoneNumber simType } } } }`, {}, s.token)).me.account.subscriptions[0];
    expect(line).toMatchObject({ status: 'ACTIVE', simType: 'ESIM' });
    expect(line.phoneNumber).toMatch(/^\d{3}5550\d{3}$/);
    const notes = await app.ok(`{ me { notifications { title } } }`, {}, s.token);
    expect(notes.me.notifications.map((n: { title: string }) => n.title)).toEqual(expect.arrayContaining(['Order received', 'Your eSIM is ready', 'Welcome to Nimbus']));
  });

  it('is idempotent: the same key returns the same order and charges once', async () => {
    const s = await app.signIn();
    const q = await readyQuote(app, s.token);
    const k = key();
    const [a, b] = await Promise.all([app.ok(SUBMIT, { q, k }, s.token), app.ok(SUBMIT, { q, k }, s.token)].map((p) => p.catch(() => null)));
    const c = await app.ok(SUBMIT, { q, k }, s.token);
    const ids = [a, b].filter(Boolean).map((r) => r!.submitActivation.id);
    expect(new Set([...ids, c.submitActivation.id]).size).toBe(1);
    expect(await db.payment.count({ where: { customerId: s.customerId } })).toBe(1);
  });

  it('ships a SIM card and tracks the shipment to delivery', async () => {
    const s = await app.signIn();
    const q = await readyQuote(app, s.token, 'SHIP');
    const order = (await app.ok(SUBMIT, { q, k: key() }, s.token)).submitActivation;
    expect(order.dueToday.cents).toBe(4280); // $35 + $5 SIM + tax
    const done = await eventually(() => app.ok(ORDER, { id: order.id }, s.token), (r) => r.order.isTerminal);
    expect(done.order.events.map((e: { status: string }) => e.status)).toEqual(['PLACED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'COMPLETED']);
    expect(done.order.tracking.carrier).toBe('Cumulus Courier');
  });

  it('validates the shipping address field by field', async () => {
    const s = await app.signIn();
    const q = (await app.ok(START, { p: 'drizzle' }, s.token)).startActivation;
    await app.ok(SIM, { q: q.id, o: 'SHIP' }, s.token);
    const r = await app.ok(
      `mutation($q: ID!) { setShippingAddress(input: { quoteId: $q, address: { name: "J", line1: "x", city: "A", state: "ZZ", zip: "1" } }) { __typename ... on ValidationError { issues { field } } } }`,
      { q: q.id },
      s.token,
    );
    expect(r.setShippingAddress.__typename).toBe('ValidationError');
    expect(r.setShippingAddress.issues.map((i: { field: string }) => i.field).sort()).toEqual(['city', 'line1', 'name', 'state', 'zip']);
  });

  it('rejects a mistyped SIM number and a SIM in use elsewhere', async () => {
    const s = await app.signIn();
    const q = (await app.ok(START, { p: 'breeze' }, s.token)).startActivation;
    const typo = (await app.ok(SIM, { q: q.id, o: 'HAVE_SIM', i: '89999000000000000016' }, s.token)).selectSim;
    expect(typo).toMatchObject({ __typename: 'ValidationError', issues: [{ field: 'iccid' }] });
    await db.simCard.update({ where: { iccid: '89999000000000000023' }, data: { status: 'ACTIVE', customerId: (await db.customer.findFirstOrThrow({ where: { email: 'alex@nimbus.example' } })).id } });
    const taken = (await app.ok(SIM, { q: q.id, o: 'HAVE_SIM', i: '89999000000000000023' }, s.token)).selectSim;
    expect(taken.__typename).toBe('NotEligibleError');
  });

  it('returns PaymentDeclinedError for a declining test card and keeps the quote open', async () => {
    const s = await app.signIn();
    const q = await readyQuote(app, s.token, 'ESIM', CARD('4000000000000002'));
    const r = (await app.ok(SUBMIT, { q, k: key() }, s.token)).submitActivation;
    expect(r).toMatchObject({ __typename: 'PaymentDeclinedError', code: 'PAYMENT_DECLINED', declineCode: 'generic_decline' });
    const quote = await app.ok(`query($id: ID!) { quote(id: $id) { status nextStep } }`, { id: q }, s.token);
    expect(quote.quote).toEqual({ status: 'OPEN', nextStep: 'REVIEW' });
  });

  it('refuses non-test card numbers', async () => {
    const s = await app.signIn();
    const r = (await app.ok(ADD_CARD, { card: CARD('4111111111111111') }, s.token)).addPaymentMethod;
    expect(r.__typename).toBe('ValidationError');
    expect(r.message).toMatch(/test cards/);
  });

  it('expires idle quotes and lets the customer renew them', async () => {
    const s = await app.signIn();
    const q = (await app.ok(START, { p: 'gale' }, s.token)).startActivation;
    await db.quote.update({ where: { id: q.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const expired = (await app.ok(SIM, { q: q.id, o: 'ESIM' }, s.token)).selectSim;
    expect(expired).toMatchObject({ __typename: 'QuoteExpiredError', quoteId: q.id });
    const renewed = await app.ok(`mutation($q: ID!) { renewQuote(quoteId: $q) { __typename ... on Quote { status secondsUntilExpiry } } }`, { q: q.id }, s.token);
    expect(renewed.renewQuote.status).toBe('OPEN');
    expect(renewed.renewQuote.secondsUntilExpiry).toBeGreaterThan(1700);
    const resumed = await app.ok(`{ me { openQuote { id plan { id } } } }`, {}, s.token);
    expect(resumed.me.openQuote).toEqual({ id: q.id, plan: { id: 'gale' } });
  });

  it("does not let another customer touch someone else's quote", async () => {
    const a = await app.signIn();
    const b = await app.signIn();
    const q = (await app.ok(START, { p: 'breeze' }, a.token)).startActivation;
    const r = await app.gql(SIM, { q: q.id, o: 'ESIM' }, b.token);
    expect(r.errors?.[0].extensions?.code).toBe('NOT_FOUND');
    expect((await app.ok(`query($id: ID!) { quote(id: $id) { id } }`, { id: q.id }, b.token)).quote).toBeNull();
  });

  it('a lost payment response is retried with the same key and charged once (FLAKY fault)', async () => {
    const s = await app.signIn();
    await app.ok(`mutation { setServiceFault(service: PAYMENTS, mode: FLAKY) { mode } }`, {}, s.token);
    const q = await readyQuote(app, s.token);
    const before = await db.svcPaymentCharge.count();
    const r = (await app.ok(SUBMIT, { q, k: key() }, s.token)).submitActivation;
    expect(r.__typename).toBe('Order');
    expect(await db.svcPaymentCharge.count()).toBe(before + 1);
    const charges = app.calls.filter((c) => c.service === 'payments' && c.path === '/v1/charges');
    expect(charges.length).toBeGreaterThanOrEqual(2);
  });

  it('maps a payments outage to ServiceUnavailableError and opens that customer’s breaker', async () => {
    const s = await app.signIn();
    const q = await readyQuote(app, s.token);
    await app.ok(`mutation { setServiceFault(service: PAYMENTS, mode: DOWN) { mode } }`, {}, s.token);
    const first = (await app.ok(SUBMIT, { q, k: key() }, s.token)).submitActivation;
    expect(first).toMatchObject({ __typename: 'ServiceUnavailableError', service: 'PAYMENTS' });
    await app.ok(SUBMIT, { q, k: key() }, s.token);
    const health = await app.ok(`{ serviceHealth { service breaker } }`, {}, s.token);
    expect(health.serviceHealth.find((h: { service: string }) => h.service === 'PAYMENTS').breaker).toBe('OPEN');
    // Other customers still use the shared, closed breaker.
    const other = await app.signIn();
    const theirs = await app.ok(`{ serviceHealth { service breaker } }`, {}, other.token);
    expect(theirs.serviceHealth.find((h: { service: string }) => h.service === 'PAYMENTS').breaker).toBe('CLOSED');
    await app.ok(`mutation { setServiceFault(service: PAYMENTS, mode: NONE) { mode } }`, {}, s.token);
  });

  it('self-heals: an eSIM outage at order time is retried on the next read', async () => {
    const s = await app.signIn();
    const q = await readyQuote(app, s.token);
    await app.ok(`mutation { setServiceFault(service: ESIM, mode: DOWN) { mode } }`, {}, s.token);
    const order = (await app.ok(SUBMIT, { q, k: key() }, s.token)).submitActivation;
    expect(order).toMatchObject({ __typename: 'Order', esimProfile: null });
    await app.ok(`mutation { setServiceFault(service: ESIM, mode: NONE) { mode } }`, {}, s.token);
    const done = await eventually(() => app.ok(ORDER, { id: order.id }, s.token), (r) => r.order.isTerminal);
    expect(done.order.esimProfile.status).toBe('INSTALLED');
  });

  it('reports a failed eSIM download and installs it on retry', async () => {
    const s = await app.signIn();
    const q = await readyQuote(app, s.token);
    await app.ok(`mutation { setServiceFault(service: ESIM, mode: REJECT) { mode } }`, {}, s.token);
    const order = (await app.ok(SUBMIT, { q, k: key() }, s.token)).submitActivation;
    const failed = await eventually(() => app.ok(ORDER, { id: order.id }, s.token), (r) => r.order.esimProfile?.status === 'FAILED');
    expect(failed.order.status).toBe('PROCESSING');
    await app.ok(`mutation { setServiceFault(service: ESIM, mode: NONE) { mode } }`, {}, s.token);
    const retry = await app.ok(`mutation($o: ID!) { retryEsimInstall(orderId: $o) { __typename ... on EsimProfile { status } } }`, { o: order.id }, s.token);
    expect(retry.retryEsimInstall).toEqual({ __typename: 'EsimProfile', status: 'REQUESTED' });
    const done = await eventually(() => app.ok(ORDER, { id: order.id }, s.token), (r) => r.order.isTerminal);
    expect(done.order.status).toBe('COMPLETED');
  });
});
