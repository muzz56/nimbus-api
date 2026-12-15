import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getConfig } from '../../src/config';
import { signAccessToken, verifyAccessToken } from '../../src/auth/tokens';

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const hmac = (data: string, secret = getConfig().jwtSecret) => createHmac('sha256', secret).update(data).digest('base64url');

/** Builds a token by hand so each claim can be broken on purpose. */
function forge(header: object, claims: object, secret?: string) {
  const body = `${b64(header)}.${b64(claims)}`;
  return `${body}.${hmac(body, secret)}`;
}

const now = () => Math.floor(Date.now() / 1000);
const good = () => ({ sub: 'cus_1', email: 'jo@nimbus.example', typ: 'access', iss: 'nimbus-api', aud: 'nimbus-clients', iat: now(), exp: now() + 60 });
const HS256 = { alg: 'HS256', typ: 'JWT' };

describe('access tokens', () => {
  afterEach(() => vi.useRealTimers());

  it('round-trips the subject and email', async () => {
    const { token, expiresAt } = await signAccessToken('cus_1', 'jo@nimbus.example');
    expect(token.split('.')).toHaveLength(3);
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(await verifyAccessToken(token)).toEqual({ sub: 'cus_1', email: 'jo@nimbus.example' });
  });

  it('accepts a hand-built token with the same claims', async () => {
    expect(await verifyAccessToken(forge(HS256, good()))).toEqual({ sub: 'cus_1', email: 'jo@nimbus.example' });
  });

  it('rejects a tampered payload', async () => {
    const { token } = await signAccessToken('cus_1', 'jo@nimbus.example');
    const [h, , s] = token.split('.');
    expect(await verifyAccessToken(`${h}.${b64({ ...good(), sub: 'cus_2' })}.${s}`)).toBeNull();
  });

  it('rejects the wrong key, alg=none and other headers', async () => {
    expect(await verifyAccessToken(forge(HS256, good(), 'not-the-secret'))).toBeNull();
    expect(await verifyAccessToken(`${b64({ alg: 'none', typ: 'JWT' })}.${b64(good())}.`)).toBeNull();
    expect(await verifyAccessToken(forge({ alg: 'HS512', typ: 'JWT' }, good()))).toBeNull();
  });

  it('rejects expired tokens, wrong issuer or audience, and refresh-type tokens', async () => {
    expect(await verifyAccessToken(forge(HS256, { ...good(), exp: now() - 10 }))).toBeNull();
    expect(await verifyAccessToken(forge(HS256, { ...good(), iss: 'someone-else' }))).toBeNull();
    expect(await verifyAccessToken(forge(HS256, { ...good(), aud: 'other' }))).toBeNull();
    expect(await verifyAccessToken(forge(HS256, { ...good(), typ: 'refresh' }))).toBeNull();
    expect(await verifyAccessToken(forge(HS256, { ...good(), exp: undefined }))).toBeNull();
  });

  it('expires after the configured lifetime', async () => {
    vi.useFakeTimers();
    const { token } = await signAccessToken('cus_1', 'jo@nimbus.example');
    vi.advanceTimersByTime((getConfig().accessTokenTtlSeconds + 10) * 1000);
    expect(await verifyAccessToken(token)).toBeNull();
  });

  it('rejects junk', async () => {
    for (const junk of ['', 'a.b', 'a.b.c', '...', 'x'.repeat(500)]) expect(await verifyAccessToken(junk)).toBeNull();
  });
});
