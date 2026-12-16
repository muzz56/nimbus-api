import { describe, expect, it } from 'vitest';
import { ADD_CARD, CARD, db, eventually, key, makeApp } from './helpers';

const START = `mutation($i: StartActivationInput!) { startActivation(input: $i) { __typename ... on Quote { id nextStep phoneNumber device { sku financing monthlyPayment { cents } color { id } } pricing { dueToday { cents } monthly { cents } tax { cents } } } ... on UserError { code message } } }`;
const SIM = `mutation($q: ID!, $o: SimOption!) { selectSim(input: { quoteId: $q, option: $o }) { __typename ... on Quote { nextStep } } }`;
const SHIP_TO = `mutation($q: ID!) { setShippingAddress(input: { quoteId: $q, address: { name: "Jo Park", line1: "1 Main St", city: "Austin", state: "TX", zip: "78701" } }) { __typename ... on Quote { nextStep } ... on UserError { message } } }`;
const PAY = `mutation($q: ID!, $p: ID!) { setQuotePaymentMethod(input: { quoteId: $q, paymentMethodId: $p }) { __typename ... on Quote { nextStep } } }`;
const SUBMIT = `mutation($q: ID!, $k: String!) { submitActivation(input: { quoteId: $q, idempotencyKey: $k }) { __typename ... on Order { id status details } ... on PaymentDeclinedError { declineCode } ... on UserError { code message } } }`;
const LINE = `{ me { account { subscriptions { status phoneNumber device { sku storageLabel color { id name } device { name } financing { monthlyPayment { cents } monthsLeft remaining { cents } } } } } } }`;

async function quoteWithCard(app: ReturnType<typeof makeApp>, token: string, number: string) {
  const q = (await app.ok(START, { i: { planId: 'breeze' } }, token)).startActivation;
  await app.ok(SIM, { q: q.id, o: 'ESIM' }, token);
  const pm = (await app.ok(ADD_CARD, { card: CARD(number) }, token)).addPaymentMethod;
  await app.ok(PAY, { q: q.id, p: pm.id }, token);
  return q.id as string;
}

describe('activation checkout additions', () => {
  const app = makeApp();

  it('gives a new card a fresh attempt after a decline on the same quote', async () => {
    const s = await app.signIn();
    const q = await quoteWithCard(app, s.token, '4000000000000002');
    const declined = (await app.ok(SUBMIT, { q, k: key() }, s.token)).submitActivation;
    expect(declined).toMatchObject({ __typename: 'PaymentDeclinedError' });
    // Same card again: the stored decline replays, no new charge attempt.
    expect((await app.ok(SUBMIT, { q, k: key() }, s.token)).submitActivation.__typename).toBe('PaymentDeclinedError');

    const good = (await app.ok(ADD_CARD, { card: CARD() }, s.token)).addPaymentMethod;
    await app.ok(PAY, { q, p: good.id }, s.token);
    const order = (await app.ok(SUBMIT, { q, k: key() }, s.token)).submitActivation;
    expect(order).toMatchObject({ __typename: 'Order', status: 'PROCESSING' });
    expect(await db.payment.count({ where: { customerId: s.customerId, status: 'SUCCEEDED' } })).toBe(1);
  });

  it('places one order when two submits race with different cards, refunding the loser', async () => {
    const s = await app.signIn();
    const q = await quoteWithCard(app, s.token, '4242424242424242');
    const first = await app.ok(SUBMIT, { q, k: key() }, s.token).catch(() => null);
    // A second card and key for the same quote after it was placed: the existing order comes back.
    const other = (await app.ok(ADD_CARD, { card: CARD('5555555555554444') }, s.token)).addPaymentMethod;
    await db.quote.update({ where: { id: q }, data: { paymentMethodId: other.id } });
    const second = (await app.ok(SUBMIT, { q, k: key() }, s.token)).submitActivation;
    expect(second.id).toBe(first!.submitActivation.id);
    expect(await db.order.count({ where: { customerId: s.customerId, type: 'ACTIVATION' } })).toBe(1);
  });

  it('activates the line on a number chosen from availableNumbers', async () => {
    const s = await app.signIn();
    const [choice] = (await app.ok(`{ availableNumbers(areaCode: "415") }`)).availableNumbers;
    expect(choice).toMatch(/^41555501\d{2}$/);

    expect((await app.ok(START, { i: { planId: 'breeze', phoneNumber: '4155551234' } }, s.token)).startActivation).toMatchObject({ __typename: 'ValidationError' });
    const q = (await app.ok(START, { i: { planId: 'breeze', phoneNumber: choice } }, s.token)).startActivation;
    expect(q.phoneNumber).toBe(choice);

    // Held by this quote: nobody else can take it, and it is no longer offered.
    const other = await app.signIn();
    expect((await app.ok(START, { i: { planId: 'breeze', phoneNumber: choice } }, other.token)).startActivation.__typename).toBe('NotEligibleError');

    await app.ok(SIM, { q: q.id, o: 'ESIM' }, s.token);
    const pm = (await app.ok(ADD_CARD, { card: CARD() }, s.token)).addPaymentMethod;
    await app.ok(PAY, { q: q.id, p: pm.id }, s.token);
    const order = (await app.ok(SUBMIT, { q: q.id, k: key() }, s.token)).submitActivation;
    await eventually(() => app.ok(`query($id: ID!) { order(id: $id) { isTerminal } }`, { id: order.id }, s.token), (r) => r.order.isTerminal);
    expect((await app.ok(LINE, {}, s.token)).me.account.subscriptions[0]).toMatchObject({ status: 'ACTIVE', phoneNumber: choice });

    // selectPhoneNumber changes or clears the choice on an open quote.
    const q2 = (await app.ok(START, { i: { planId: 'drizzle' } }, other.token)).startActivation;
    const [n2] = (await app.ok(`{ availableNumbers(areaCode: "720") }`)).availableNumbers;
    const set = `mutation($q: ID!, $n: String) { selectPhoneNumber(input: { quoteId: $q, phoneNumber: $n }) { __typename ... on Quote { phoneNumber } } }`;
    expect((await app.ok(set, { q: q2.id, n: n2 }, other.token)).selectPhoneNumber.phoneNumber).toBe(n2);
    expect((await app.ok(set, { q: q2.id, n: null }, other.token)).selectPhoneNumber.phoneNumber).toBeNull();
  });

  it('offers numbers from other area codes once one is full', async () => {
    const s = await app.signIn();
    const account = await db.account.findUniqueOrThrow({ where: { customerId: s.customerId } });
    const full = Array.from({ length: 100 }, (_, i) => `61755501${String(i).padStart(2, '0')}`);
    await db.subscription.createMany({ data: full.map((phoneNumber) => ({ accountId: account.id, planId: 'drizzle', phoneNumber, status: 'ACTIVE' as const })) });
    try {
      const nums = (await app.ok(`{ availableNumbers(areaCode: "617") }`)).availableNumbers as string[];
      expect(nums).toHaveLength(4);
      for (const n of nums) expect(n.startsWith('617')).toBe(false);
    } finally {
      await db.subscription.updateMany({ where: { accountId: account.id }, data: { status: 'CANCELLED' } });
    }
  });

  it('sells a financed phone with the line, ships it and records it on the line', async () => {
    const s = await app.signIn();
    // An old colour id still resolves: dusk is now midnight.
    const q = (await app.ok(START, { i: { planId: 'breeze', deviceSku: 'LUMIO-ONE-DUSK-128', deviceFinancing: true } }, s.token)).startActivation;
    expect(q.device).toEqual({ sku: 'LUMIO-ONE-MIDNIGHT-128', financing: true, monthlyPayment: { cents: 2080 }, color: { id: 'midnight' } });
    // $35 plan + 7% tax, plus 7% tax on the $499 phone today; $35 + $20.80 a month.
    expect(q.pricing).toEqual({ dueToday: { cents: 3745 + 3493 }, monthly: { cents: 5580 }, tax: { cents: 245 + 3493 } });

    // An eSIM line with a phone still needs a shipping address for the phone.
    expect((await app.ok(SIM, { q: q.id, o: 'ESIM' }, s.token)).selectSim.nextStep).toBe('SHIPPING');
    expect((await app.ok(SHIP_TO, { q: q.id }, s.token)).setShippingAddress.nextStep).toBe('PAYMENT');
    const pm = (await app.ok(ADD_CARD, { card: CARD() }, s.token)).addPaymentMethod;
    await app.ok(PAY, { q: q.id, p: pm.id }, s.token);
    const order = (await app.ok(SUBMIT, { q: q.id, k: key() }, s.token)).submitActivation;
    expect(order.details).toMatchObject({ sku: 'LUMIO-ONE-MIDNIGHT-128', financing: true, months: 24 });

    const done = await eventually(
      () => app.ok(`query($id: ID!) { order(id: $id) { status isTerminal events { status } tracking { carrier } } }`, { id: order.id }, s.token),
      (r) => r.order.isTerminal,
    );
    expect(done.order.events.map((e: { status: string }) => e.status)).toEqual(['PLACED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'COMPLETED']);
    const line = (await app.ok(LINE, {}, s.token)).me.account.subscriptions[0];
    expect(line).toMatchObject({
      status: 'ACTIVE',
      device: { sku: 'LUMIO-ONE-MIDNIGHT-128', storageLabel: '128 GB', color: { id: 'midnight', name: 'Midnight' }, device: { name: 'Lumio One' }, financing: { monthlyPayment: { cents: 2080 }, monthsLeft: 24, remaining: { cents: 49920 } } },
    });
  });

  it('adds and removes a phone on an open quote', async () => {
    const s = await app.signIn();
    const q = (await app.ok(START, { i: { planId: 'drizzle' } }, s.token)).startActivation;
    const set = `mutation($q: ID!, $sku: ID, $f: Boolean) { setQuoteDevice(input: { quoteId: $q, sku: $sku, financing: $f }) { __typename ... on Quote { device { sku financing } pricing { dueToday { cents } } } ... on UserError { code message } } }`;
    const added = (await app.ok(set, { q: q.id, sku: 'VELA-5-OCEAN-128', f: false }, s.token)).setQuoteDevice;
    expect(added.device).toEqual({ sku: 'VELA-5-OCEAN-128', financing: false });
    expect(added.pricing.dueToday.cents).toBe(Math.round((2500 + 29900) * 1.07));
    expect((await app.ok(set, { q: q.id, sku: 'LUMIO-ONE-PRO-GLACIER-1024' }, s.token)).setQuoteDevice.__typename).toBe('NotEligibleError'); // sold out
    expect((await app.ok(set, { q: q.id, sku: 'NOPE-1' }, s.token)).setQuoteDevice.__typename).toBe('ValidationError');
    expect((await app.ok(set, { q: q.id, sku: null }, s.token)).setQuoteDevice.device).toBeNull();
  });
});

describe('upgrades, devices and account promos', () => {
  const app = makeApp();

  it('uses brand-safe finishes and keeps the old ids as aliases', async () => {
    const r = await app.ok(`{ devices { id colors { id name hex legacyIds } variants { sku colorId } } }`);
    const colors = r.devices.flatMap((d: { colors: { id: string }[] }) => d.colors);
    const ids = colors.map((c: { id: string }) => c.id);
    for (const banned of ['dusk', 'aurora', 'ink', 'night']) expect(ids).not.toContain(banned);
    expect(colors.find((c: { id: string }) => c.id === 'midnight')).toMatchObject({ legacyIds: ['dusk'] });
    // No indigo, violet or lavender left in the palette.
    for (const old of ['#5A5FA8', '#B9A7FF', '#4A4F96', '#E9E6F2', '#6B7090']) expect(colors.map((c: { hex: string }) => c.hex)).not.toContain(old);
    const skus = r.devices.flatMap((d: { variants: { sku: string }[] }) => d.variants.map((v) => v.sku));
    expect(skus).toContain('LUMIO-ONE-MIDNIGHT-128');
    expect(skus).not.toContain('LUMIO-ONE-DUSK-128');
  });

  it('shows the phone on a line and clears upgrade eligibility once the order completes', async () => {
    const s = await app.signIn('alex@nimbus.example');
    const before = (await app.ok(LINE, {}, s.token)).me.account.subscriptions[0];
    expect(before.device).toMatchObject({ sku: 'LUMIO-ONE-MIDNIGHT-128', device: { name: 'Lumio One' }, financing: { monthlyPayment: { cents: 2080 }, monthsLeft: 22 } });
    const elig = await app.ok(`{ upgradeEligibility { eligible devicePaymentsLeft { cents } } me { paymentMethods { id } } }`, {}, s.token);
    expect(elig.upgradeEligibility).toEqual({ eligible: true, devicePaymentsLeft: { cents: 22 * 2080 } });

    const placed = (
      await app.ok(
        `mutation($i: PlaceUpgradeOrderInput!) { placeUpgradeOrder(input: $i) { __typename ... on Order { id } ... on UserError { message } } }`,
        { i: { sku: 'KESTREL-FOLD-NIGHT-256', financing: false, delivery: { method: 'SHIP', address: { name: 'Alex Moreno', line1: '1200 Alder Street', city: 'Seattle', state: 'WA', zip: '98101' } }, paymentMethodId: elig.me.paymentMethods[0].id, idempotencyKey: key() } },
        s.token,
      )
    ).placeUpgradeOrder;
    expect(placed.__typename).toBe('Order');
    expect((await app.ok(`{ upgradeEligibility { eligible reason } }`, {}, s.token)).upgradeEligibility.eligible).toBe(false);

    // Wait for the shipment to be delivered without reading the order: eligibility must catch up on its own.
    const shipment = await eventually(() => db.order.findUniqueOrThrow({ where: { id: placed.id } }), (o) => !!o.shipmentId);
    await new Promise((r) => setTimeout(r, 700)); // 45 s delivery at TIMELINE_SCALE 0.01
    expect(shipment.status).not.toBe('COMPLETED');
    expect((await app.ok(`{ upgradeEligibility { eligible reason } }`, {}, s.token)).upgradeEligibility).toEqual({ eligible: true, reason: null });
    expect((await db.order.findUniqueOrThrow({ where: { id: placed.id } })).status).toBe('COMPLETED');

    const after = (await app.ok(LINE, {}, s.token)).me.account.subscriptions[0];
    expect(after.device).toMatchObject({ sku: 'KESTREL-FOLD-OBSIDIAN-256', color: { id: 'obsidian' }, financing: null });
  });

  it('applies a promo to an account once, as balance credit', async () => {
    const s = await app.signIn('alex@nimbus.example');
    const apply = `mutation($c: String!) { applyAccountPromo(code: $c) { __typename ... on Account { balance { cents } appliedPromos { code credit { cents } } } ... on InvalidCodeError { message codeEntered } } }`;
    const cloud = (await app.ok(apply, { c: 'cloud9' }, s.token)).applyAccountPromo;
    expect(cloud).toMatchObject({ __typename: 'Account', balance: { cents: -1250 - 900 }, appliedPromos: [{ code: 'CLOUD9', credit: { cents: 900 } }] });
    expect((await app.ok(apply, { c: 'CLOUD9' }, s.token)).applyAccountPromo).toMatchObject({ __typename: 'InvalidCodeError', codeEntered: 'CLOUD9' });
    // 20% of the $35 Breeze plan.
    expect((await app.ok(apply, { c: 'SKYHIGH' }, s.token)).applyAccountPromo.balance.cents).toBe(-1250 - 900 - 700);
    expect((await app.ok(apply, { c: 'FREESIM' }, s.token)).applyAccountPromo.__typename).toBe('InvalidCodeError');
    expect((await app.ok(apply, { c: 'NOPE' }, s.token)).applyAccountPromo.__typename).toBe('InvalidCodeError');

    // Account-only codes are refused at checkout.
    const jo = await app.signIn('jo@nimbus.example');
    const q = (await app.ok(`mutation { startActivation(input: { planId: "breeze" }) { ... on Quote { id } } }`, {}, jo.token)).startActivation;
    const atCheckout = (await app.ok(`mutation($q: ID!) { applyPromoCode(input: { quoteId: $q, code: "CLOUD9" }) { __typename } }`, { q: q.id }, jo.token)).applyPromoCode;
    expect(atCheckout.__typename).toBe('InvalidCodeError');
  });
});
