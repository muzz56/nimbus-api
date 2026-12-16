import { randomUUID } from 'node:crypto';
import { getConfig } from '../config';
import type { Db } from '../db';
import { demoExpiry, displayEmail } from '../domain/demo';
import { gqlError } from '../errors';
import { keyedHash, opaqueToken } from './crypto';
import { signAccessToken } from './tokens';

/**
 * Refresh tokens are opaque, stored hashed and rotated on every use. Each sign-in starts a
 * token "family"; presenting a token that was already rotated (a sign of theft) revokes
 * the whole family.
 */
export async function issueSession(db: Db, customer: { id: string; email: string; templateEmail?: string | null }, family: string = randomUUID()) {
  const refreshToken = opaqueToken();
  await db.refreshToken.create({
    data: {
      customerId: customer.id,
      tokenHash: keyedHash(refreshToken),
      family,
      expiresAt: new Date(Date.now() + getConfig().refreshTokenTtlSeconds * 1000),
    },
  });
  const access = await signAccessToken(customer.id, displayEmail({ email: customer.email, templateEmail: customer.templateEmail ?? null }));
  return { accessToken: access.token, accessTokenExpiresAt: access.expiresAt, refreshToken };
}

export async function rotateSession(db: Db, presented: string) {
  const row = await db.refreshToken.findUnique({ where: { tokenHash: keyedHash(presented) }, include: { customer: true } });
  if (!row) throw gqlError('UNAUTHENTICATED', 'Your session has ended. Sign in again.');
  if (row.revokedAt) {
    await db.refreshToken.updateMany({ where: { family: row.family, revokedAt: null }, data: { revokedAt: new Date() } });
    throw gqlError('UNAUTHENTICATED', 'This session was already used. For your security, sign in again.', { reason: 'REFRESH_TOKEN_REUSED' });
  }
  if (row.expiresAt < new Date()) throw gqlError('UNAUTHENTICATED', 'Your session has expired. Sign in again.');
  if (row.customer.expiresAt && row.customer.expiresAt < new Date())
    throw gqlError('UNAUTHENTICATED', 'This demo session has ended. Sign in again for a fresh copy.', { reason: 'DEMO_SESSION_EXPIRED' });
  // Conditional update so two concurrent refreshes cannot both succeed.
  const revoked = await db.refreshToken.updateMany({ where: { id: row.id, revokedAt: null }, data: { revokedAt: new Date() } });
  if (revoked.count === 0) throw gqlError('UNAUTHENTICATED', 'Your session has ended. Sign in again.');
  // Demo data stays alive while it is in use: each refresh pushes the expiry back.
  const customer = row.customer.expiresAt
    ? await db.customer.update({ where: { id: row.customer.id }, data: { expiresAt: demoExpiry(row.customer) } })
    : row.customer;
  const session = await issueSession(db, customer, row.family);
  return { ...session, customer };
}

export async function revokeSession(db: Db, presented: string) {
  const row = await db.refreshToken.findUnique({ where: { tokenHash: keyedHash(presented) } });
  if (!row) return false;
  await db.refreshToken.updateMany({ where: { family: row.family, revokedAt: null }, data: { revokedAt: new Date() } });
  return true;
}
