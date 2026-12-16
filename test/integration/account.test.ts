import { describe, expect, it } from 'vitest';
import { ADD_CARD, CARD, db, key, makeApp } from './helpers';

describe('account management', () => {
  const app = makeApp();

  it('shows usage against the allowance, including add-ons', async () => {
    const s = await app.signIn('alex@nimbus.example');
    await app.ok(`mutation { resetDemoData { id } }`, {}, s.token);
    const me = await app.ok(`{ me { account { balance { cents } transactions(first: 3) { edges { node { kind amount { cents } } } pageInfo { hasNextPage } } subscriptions { daysLeftInCycle usage { data { used allowance percentUsed } minutes { allowance } } usageHistory(days: 7) { date dataGb } addOns { addOn { id } } } } } }`, {}, s.token);
    const sub = me.me.account.subscriptions[0];
    expect(me.me.account.balance.cents).toBe(-1250);
    expect(sub.usage.data.allowance).toBe(45); // 40 GB plan + 5 GB add-on
    expect(sub.usage.data.used).toBeGreaterThan(0);
    expect(sub.usage.minutes.allowance).toBeNull();
    expect(sub.usageHistory.length).toBeGreaterThanOrEqual(7);
    expect(sub.addOns).toEqual([{ addOn: { id: 'data-5' } }]);
    expect(me.me.account.transactions.pageInfo.hasNextPage).toBe(true);
  });

  it('buys an add-on with the balance and blocks one the plan already covers', async () => {
    const s = await app.signIn('alex@nimbus.example');
    await app.ok(`mutation { resetDemoData { id } }`, {}, s.token);
    const subId = (await app.ok(`{ me { account { subscriptions { id } } } }`, {}, s.token)).me.account.subscriptions[0].id;
    const buy = `mutation($s: ID!, $a: ID!, $p: PayWith, $k: String!) { purchaseAddOn(input: { subscriptionId: $s, addOnId: $a, payWith: $p, idempotencyKey: $k }) { __typename ... on Order { type status dueToday { cents } } ... on UserError { message } } }`;
    const ok = (await app.ok(buy, { s: subId, a: 'roam-day', p: 'BALANCE', k: key() }, s.token)).purchaseAddOn;
    expect(ok).toEqual({ __typename: 'Order', type: 'ADD_ON', status: 'COMPLETED', dueToday: { cents: 749 } });
    const bal = await app.ok(`{ me { account { balance { cents } } } }`, {}, s.token);
    expect(bal.me.account.balance.cents).toBe(-1250 + 749);
    const tooMuch = (await app.ok(buy, { s: subId, a: 'data-15', p: 'BALANCE', k: key() }, s.token)).purchaseAddOn;
    expect(tooMuch.__typename).toBe('ValidationError');
  });

  it('redeems a single-use voucher exactly once across customers', async () => {
    await db.voucher.create({ data: { code: 'ONEOFF5', amountCents: 500 } });
    const s = await app.signIn();
    const redeem = `mutation($c: String!) { redeemVoucher(code: $c) { __typename ... on Account { balance { cents } } ... on InvalidCodeError { message } } }`;
    const first = (await app.ok(redeem, { c: 'one-off-5' }, s.token)).redeemVoucher;
    expect(first).toEqual({ __typename: 'Account', balance: { cents: -500 } });
    const other = await app.signIn();
    expect((await app.ok(redeem, { c: 'ONEOFF5' }, other.token)).redeemVoucher.__typename).toBe('InvalidCodeError');
  });

  it('lets every customer redeem a demo voucher once', async () => {
    const redeem = `mutation($c: String!) { redeemVoucher(code: $c) { __typename ... on Account { balance { cents } } ... on InvalidCodeError { message } } }`;
    const a = await app.signIn();
    const b = await app.signIn();
    expect((await app.ok(redeem, { c: 'gift-10' }, a.token)).redeemVoucher).toEqual({ __typename: 'Account', balance: { cents: -1000 } });
    expect((await app.ok(redeem, { c: 'GIFT10' }, b.token)).redeemVoucher).toEqual({ __typename: 'Account', balance: { cents: -1000 } });
    const again = (await app.ok(redeem, { c: 'GIFT10' }, a.token)).redeemVoucher;
    expect(again).toMatchObject({ __typename: 'InvalidCodeError', message: 'You have already used this voucher.' });
  });

  it('a declined card cannot clear a balance; a new card can, and service resumes', async () => {
    const s = await app.signIn('sam@nimbus.example');
    await app.ok(`mutation { resetDemoData { id } }`, {}, s.token);
    const declined = (await app.ok(`{ me { paymentMethods { id last4 } account { status } } }`, {}, s.token)).me;
    expect(declined.account.status).toBe('PAYMENT_DUE');
    const add = `mutation($p: ID!, $k: String!) { addFunds(input: { amountCents: 3500, paymentMethodId: $p, idempotencyKey: $k }) { __typename ... on Payment { amount { cents } status } ... on PaymentDeclinedError { declineCode } } }`;
    expect((await app.ok(add, { p: declined.paymentMethods[0].id, k: key() }, s.token)).addFunds.__typename).toBe('PaymentDeclinedError');
    const card = (await app.ok(ADD_CARD, { card: CARD('5555555555554444') }, s.token)).addPaymentMethod;
    const k = key();
    expect((await app.ok(add, { p: card.id, k }, s.token)).addFunds).toEqual({ __typename: 'Payment', amount: { cents: 3500 }, status: 'SUCCEEDED' });
    expect((await app.ok(add, { p: card.id, k }, s.token)).addFunds.__typename).toBe('Payment'); // idempotent retry
    const after = await app.ok(`{ me { account { status balance { cents } subscriptions { status } } } }`, {}, s.token);
    expect(after.me.account).toEqual({ status: 'ACTIVE', balance: { cents: 0 }, subscriptions: [{ status: 'ACTIVE' }] });
  });

  it('schedules a plan change for next cycle and can cancel it', async () => {
    const s = await app.signIn('alex@nimbus.example');
    await app.ok(`mutation { resetDemoData { id } }`, {}, s.token);
    const subId = (await app.ok(`{ me { account { subscriptions { id } } } }`, {}, s.token)).me.account.subscriptions[0].id;
    const r = await app.ok(`mutation($s: ID!) { changePlan(input: { subscriptionId: $s, planId: "storm", timing: NEXT_CYCLE }) { plan { id } pendingPlan { id } } }`, { s: subId }, s.token);
    expect(r.changePlan).toEqual({ plan: { id: 'breeze' }, pendingPlan: { id: 'storm' } });
    const c = await app.ok(`mutation($s: ID!) { cancelPendingPlanChange(subscriptionId: $s) { pendingPlan { id } } }`, { s: subId }, s.token);
    expect(c.cancelPendingPlanChange.pendingPlan).toBeNull();
  });

  it('toggles auto-pay and refuses to enable it without a card', async () => {
    const s = await app.signIn();
    const off = await app.gql(`mutation { setAutopay(enabled: true) { autopay } }`, {}, s.token);
    expect(off.errors?.[0].extensions?.code).toBe('BAD_USER_INPUT');
    await app.ok(ADD_CARD, { card: CARD() }, s.token);
    expect((await app.ok(`mutation { setAutopay(enabled: true) { autopay } }`, {}, s.token)).setAutopay.autopay).toBe(true);
  });

  it('credits the referrer when an invited friend signs up', async () => {
    const referrer = await app.signIn();
    await app.ok(`mutation { inviteFriend(email: "friend.one@test.example") { status } }`, {}, referrer.token);
    await app.signIn('friend.one@test.example');
    const r = await app.ok(`{ me { referral { invited joined creditEarned { cents } } account { balance { cents } } } }`, {}, referrer.token);
    expect(r.me.referral).toEqual({ invited: 1, joined: 1, creditEarned: { cents: 2500 } });
    expect(r.me.account.balance.cents).toBe(-2500);
  });

  it('resetDemoData restores the fixture', async () => {
    const s = await app.signIn('alex@nimbus.example');
    await app.ok(`mutation { redeemVoucher(code: "GIFT25") { __typename } }`, {}, s.token);
    await app.ok(`mutation { resetDemoData { id } }`, {}, s.token);
    const r = await app.ok(`{ me { account { balance { cents } } notifications { title } } }`, {}, s.token);
    expect(r.me.account.balance.cents).toBe(-1250);
  });
});
