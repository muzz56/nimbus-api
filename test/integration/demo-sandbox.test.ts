import { describe, expect, it } from 'vitest';
import { cleanupExpiredDemoData } from '../../src/domain/demo';
import { db, makeApp } from './helpers';

const ME = `{ me { id email name sandboxExpiresAt account { balance { cents } subscriptions { phoneNumber plan { id } } } } }`;

describe('demo sandboxes', () => {
  const app = makeApp();

  it('gives each sign-in as a seeded demo user a private copy', async () => {
    const a = await app.signIn('alex@nimbus.example');
    const b = await app.signIn('alex@nimbus.example');
    expect(a.customerId).not.toBe(b.customerId);
    expect(a.isNew).toBe(false);

    const meA = (await app.ok(ME, {}, a.token)).me;
    const meB = (await app.ok(ME, {}, b.token)).me;
    // Both look like Alex: same address, name, fixture data.
    for (const me of [meA, meB]) {
      expect(me).toMatchObject({ email: 'alex@nimbus.example', name: 'Alex Moreno', account: { balance: { cents: -1250 }, subscriptions: [{ phoneNumber: '2065550142', plan: { id: 'breeze' } }] } });
      const ttl = new Date(me.sandboxExpiresAt).getTime() - Date.now();
      expect(ttl).toBeGreaterThan(55 * 60_000);
      expect(ttl).toBeLessThanOrEqual(60 * 60_000);
    }

    // A change in one copy is invisible in the other.
    await app.ok(`mutation($c: String!) { redeemVoucher(code: $c) { __typename } }`, { c: 'GIFT25' }, a.token);
    expect((await app.ok(ME, {}, a.token)).me.account.balance.cents).toBe(-3750);
    expect((await app.ok(ME, {}, b.token)).me.account.balance.cents).toBe(-1250);

    // The seeded template itself is untouched.
    const template = await db.customer.findUniqueOrThrow({ where: { email: 'alex@nimbus.example' }, include: { account: true } });
    expect(template.account?.balanceCents).toBe(-1250);
    expect(template.expiresAt).toBeNull();
  });

  it('accepts each visitor’s own code when several ask for the same demo address', async () => {
    const ask = (ip: string) => app.gql(`mutation { requestSignInCode(email: "jo@nimbus.example") { demoCode } }`, {}, undefined, { 'x-forwarded-for': ip });
    const first = (await ask('10.9.0.1')).data.requestSignInCode.demoCode;
    const second = (await ask('10.9.0.2')).data.requestSignInCode.demoCode;
    const verify = `mutation($c: String!) { verifySignInCode(email: "jo@nimbus.example", code: $c) { __typename ... on AuthPayload { customer { id } } } }`;
    const r1 = (await app.ok(verify, { c: first })).verifySignInCode;
    const r2 = (await app.ok(verify, { c: second })).verifySignInCode;
    expect(r1.__typename).toBe('AuthPayload');
    expect(r2.__typename).toBe('AuthPayload');
    expect(r1.customer.id).not.toBe(r2.customer.id);
    // Codes stay single use.
    expect((await app.ok(verify, { c: first })).verifySignInCode.__typename).toBe('InvalidSignInCodeError');
  });

  it('keeps the strict sign-in quota for real addresses but not for public demo buttons', async () => {
    const ask = (email: string) => app.gql(`mutation($e: String!) { requestSignInCode(email: $e) { email } }`, { e: email }, undefined, { 'x-forwarded-for': '10.9.1.1' });
    for (let i = 0; i < 12; i++) expect((await ask('sam@nimbus.example')).errors).toBeUndefined();
    const real = 'someone.real@test.example';
    for (let i = 0; i < 5; i++) expect((await ask(real)).errors).toBeUndefined();
    const blocked = await ask(real);
    expect(blocked.errors?.[0].extensions?.code).toBe('RATE_LIMITED');
  });

  it('refuses sign-in to a sandbox address directly', async () => {
    const r = await app.gql(`mutation { requestSignInCode(email: "alex+abcdef123456@sandbox.invalid") { email } }`);
    expect(r.errors?.[0].extensions?.code).toBe('BAD_USER_INPUT');
  });

  it('extends a sandbox on refresh, ends it on expiry and cleans it up', async () => {
    const s = await app.signIn('alex@nimbus.example');
    await db.customer.update({ where: { id: s.customerId }, data: { expiresAt: new Date(Date.now() + 5 * 60_000) } });
    const refreshed = await app.ok(`mutation($r: String!) { refreshSession(refreshToken: $r) { refreshToken customer { sandboxExpiresAt } } }`, { r: s.refreshToken });
    expect(new Date(refreshed.refreshSession.customer.sandboxExpiresAt).getTime() - Date.now()).toBeGreaterThan(55 * 60_000);

    // A SIM card held by the sandbox goes back to the pool when it is cleaned up.
    const sim = await db.simCard.findFirstOrThrow({ where: { status: 'AVAILABLE', iccid: { startsWith: '89999' } }, orderBy: { iccid: 'desc' } });
    await db.simCard.update({ where: { iccid: sim.iccid }, data: { status: 'ACTIVE', customerId: s.customerId } });

    await db.customer.update({ where: { id: s.customerId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await app.ok(`{ me { id } }`, {}, s.token)).me).toBeNull();
    const r = await app.gql(`mutation($r: String!) { refreshSession(refreshToken: $r) { accessToken } }`, { r: refreshed.refreshSession.refreshToken });
    expect(r.errors?.[0].extensions).toMatchObject({ code: 'UNAUTHENTICATED', reason: 'DEMO_SESSION_EXPIRED' });

    await cleanupExpiredDemoData(db, 1000);
    expect(await db.customer.findUnique({ where: { id: s.customerId } })).toBeNull();
    expect(await db.simCard.findUniqueOrThrow({ where: { iccid: sim.iccid } })).toMatchObject({ status: 'AVAILABLE', customerId: null });
  });

  it('gives other @nimbus.example accounts a day, renewed on each sign-in', async () => {
    const email = `visitor-${Date.now()}@nimbus.example`;
    const first = await app.signIn(email);
    expect(first.isNew).toBe(true);
    const c = await db.customer.findUniqueOrThrow({ where: { id: first.customerId } });
    expect(c.expiresAt!.getTime() - Date.now()).toBeGreaterThan(23 * 3_600_000);
    const again = await app.signIn(email);
    expect(again.customerId).toBe(first.customerId);
    expect(again.isNew).toBe(false);
  });

  it('lists free demo SIM cards', async () => {
    const r = await app.ok(`{ demoSims(first: 3) }`);
    expect(r.demoSims).toHaveLength(3);
    for (const iccid of r.demoSims) expect((await app.ok(`query($i: String!) { checkSim(iccid: $i) { available } }`, { i: iccid })).checkSim.available).toBe(true);
  });
});
