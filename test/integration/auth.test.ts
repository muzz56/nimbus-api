import { describe, expect, it } from 'vitest';
import { db, makeApp } from './helpers';

describe('email + one-time code sign-in', () => {
  const app = makeApp();

  it('signs up a new customer and returns JWT access + refresh tokens', async () => {
    const s = await app.signIn('new.person@test.example');
    expect(s.isNew).toBe(true);
    const me = await app.ok(`{ me { email name account { accountNumber balance { cents } } } }`, {}, s.token);
    expect(me.me).toMatchObject({ email: 'new.person@test.example', name: 'New Person', account: { balance: { cents: 0 } } });
  });

  it('counts wrong codes down, then locks the challenge', async () => {
    const email = 'wrong.code@test.example';
    await app.ok(`mutation($e: String!) { requestSignInCode(email: $e) { expiresAt } }`, { e: email });
    const verify = `mutation($e: String!) { verifySignInCode(email: $e, code: "000001") { __typename ... on InvalidSignInCodeError { code attemptsLeft } } }`;
    const first = await app.ok(verify, { e: email });
    expect(first.verifySignInCode).toEqual({ __typename: 'InvalidSignInCodeError', code: 'CODE_INCORRECT', attemptsLeft: 4 });
    for (let i = 0; i < 4; i++) await app.ok(verify, { e: email });
    const locked = await app.ok(verify, { e: email });
    expect(locked.verifySignInCode.code).toBe('CODE_EXPIRED');
  });

  it('stores codes hashed, never in plain text', async () => {
    const r = await app.ok(`mutation { requestSignInCode(email: "hash.check@test.example") { demoCode } }`);
    const row = await db.otpChallenge.findFirst({ where: { email: 'hash.check@test.example' } });
    expect(row?.codeHash).not.toContain(r.requestSignInCode.demoCode);
    expect(row?.codeHash).toHaveLength(64);
  });

  it('rotates refresh tokens and revokes the family when an old one is reused', async () => {
    const s = await app.signIn();
    const refresh = `mutation($r: String!) { refreshSession(refreshToken: $r) { accessToken refreshToken } }`;
    const next = await app.ok(refresh, { r: s.refreshToken });
    expect(next.refreshSession.refreshToken).not.toBe(s.refreshToken);
    const reuse = await app.gql(refresh, { r: s.refreshToken });
    expect(reuse.errors?.[0].extensions?.reason).toBe('REFRESH_TOKEN_REUSED');
    const afterTheft = await app.gql(refresh, { r: next.refreshSession.refreshToken });
    expect(afterTheft.errors?.[0].extensions?.code).toBe('UNAUTHENTICATED');
  });

  it('rejects forged or missing tokens', async () => {
    const r = await app.gql(`{ me { id } }`, {}, 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.bad');
    expect(r.data.me).toBeNull();
    const m = await app.gql(`mutation { resetDemoData { id } }`);
    expect(m.errors?.[0].extensions?.code).toBe('UNAUTHENTICATED');
  });

  it('limits sign-in code requests per email', async () => {
    const q = `mutation { requestSignInCode(email: "limited@test.example") { expiresAt } }`;
    for (let i = 0; i < 5; i++) expect((await app.gql(q)).errors).toBeUndefined();
    const sixth = await app.gql(q);
    expect(sixth.errors?.[0].extensions).toMatchObject({ code: 'RATE_LIMITED' });
  });

  it('signs in seeded demo users with their fixture data', async () => {
    const s = await app.signIn('alex@nimbus.example');
    await app.ok(`mutation { resetDemoData { id } }`, {}, s.token);
    const me = await app.ok(`{ me { name isDemo account { autopay subscriptions { phoneNumber plan { id } } } } }`, {}, s.token);
    expect(me.me).toMatchObject({ name: 'Alex Moreno', isDemo: true, account: { autopay: true, subscriptions: [{ phoneNumber: '2065550142', plan: { id: 'breeze' } }] } });
  });
});
