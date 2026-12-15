/**
 * HS256 access tokens on node:crypto. One algorithm with one key doesn't need a JWT
 * library, and the popular ones are ESM-only, which Vercel's CommonJS runtime can't require.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { getConfig } from '../config';

const ISSUER = 'nimbus-api';
const AUDIENCE = 'nimbus-clients';
const HEADER = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
/** Allowed clock difference, in seconds, when checking exp and iat. */
const LEEWAY = 5;

export interface AccessClaims {
  sub: string;
  email: string;
}

function b64url(input: string | Buffer) {
  return Buffer.from(input).toString('base64url');
}

function sign(data: string) {
  return createHmac('sha256', getConfig().jwtSecret).update(data).digest();
}

export async function signAccessToken(customerId: string, email: string) {
  const ttl = getConfig().accessTokenTtlSeconds;
  const now = Math.floor(Date.now() / 1000);
  const exp = now + ttl;
  const payload = b64url(JSON.stringify({ sub: customerId, email, typ: 'access', iss: ISSUER, aud: AUDIENCE, iat: now, exp }));
  const token = `${HEADER}.${payload}.${sign(`${HEADER}.${payload}`).toString('base64url')}`;
  return { token, expiresAt: new Date(exp * 1000) };
}

/** Returns the claims, or null for a missing, malformed, expired or forged token. */
export async function verifyAccessToken(token: string): Promise<AccessClaims | null> {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, payload, signature] = parts;
    // Only our own header is accepted, so alg=none and algorithm confusion can't get in.
    if (header !== HEADER) return null;
    const expected = sign(`${header}.${payload}`);
    const given = Buffer.from(signature, 'base64url');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    const now = Math.floor(Date.now() / 1000);
    if (claims.typ !== 'access' || typeof claims.sub !== 'string') return null;
    if (claims.iss !== ISSUER || claims.aud !== AUDIENCE) return null;
    if (typeof claims.exp !== 'number' || claims.exp + LEEWAY <= now) return null;
    if (typeof claims.iat === 'number' && claims.iat - LEEWAY > now) return null;
    return { sub: claims.sub, email: String(claims.email) };
  } catch {
    return null;
  }
}
