import { jwtVerify, SignJWT } from 'jose';
import { getConfig } from '../config';

const ISSUER = 'nimbus-api';
const AUDIENCE = 'nimbus-clients';

const key = () => new TextEncoder().encode(getConfig().jwtSecret);

export interface AccessClaims {
  sub: string;
  email: string;
}

export async function signAccessToken(customerId: string, email: string) {
  const ttl = getConfig().accessTokenTtlSeconds;
  const expiresAt = new Date(Date.now() + ttl * 1000);
  const token = await new SignJWT({ email, typ: 'access' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(customerId)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
    .sign(key());
  return { token, expiresAt };
}

/** Returns the claims, or null for a missing, expired or forged token. */
export async function verifyAccessToken(token: string): Promise<AccessClaims | null> {
  try {
    const { payload } = await jwtVerify(token, key(), { issuer: ISSUER, audience: AUDIENCE, algorithms: ['HS256'] });
    if (payload.typ !== 'access' || typeof payload.sub !== 'string') return null;
    return { sub: payload.sub, email: String(payload.email) };
  } catch {
    return null;
  }
}
