import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { getConfig } from '../config';

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Codes and refresh tokens are stored as keyed hashes, never in plain text. */
export const keyedHash = (s: string) => createHmac('sha256', getConfig().jwtSecret).update(s).digest('hex');

export const safeEqual = (a: string, b: string) => {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
};

export const sixDigitCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');
export const opaqueToken = () => randomBytes(32).toString('base64url');
