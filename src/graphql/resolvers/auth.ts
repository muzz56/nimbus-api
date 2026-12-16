import { getConfig } from '../../config';
import { keyedHash, safeEqual, sixDigitCode } from '../../auth/crypto';
import { issueSession, revokeSession, rotateSession } from '../../auth/session';
import { cleanupExpiredDemoData, createEmptyAccount, createSandbox, demoExpiry, isDemoEmail, isSandboxEmail, resetCustomerData } from '../../domain/demo';
import { DEMO_USERS } from '../../domain/fixtures';
import { gqlError } from '../../errors';
import type { GraphQLContext } from '../context';
import { as } from '../results';
import { email as emailSchema, parse } from '../validation';

const nameFromEmail = (email: string) =>
  email
    .split('@')[0]
    .replace(/[._+-]+/g, ' ')
    .replace(/\d+/g, '')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase()) || 'Nimbus member';

const referralCodeFor = (name: string) =>
  `${name.split(' ')[0].toUpperCase().replace(/[^A-Z]/g, '').slice(0, 6) || 'NIMBUS'}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

async function enforce(ctx: GraphQLContext, key: string, limit: number, windowSeconds: number) {
  const r = await ctx.rateLimiter.hit(key, limit, windowSeconds);
  if (!r.allowed)
    throw gqlError('RATE_LIMITED', 'Too many sign-in attempts. Please wait and try again.', {
      retryAfterSeconds: Math.max(1, Math.ceil((r.resetAt.getTime() - Date.now()) / 1000)),
    });
}

export const authMutations = {
  requestSignInCode: async (_: unknown, args: { email: string }, ctx: GraphQLContext) => {
    const parsed = parse(emailSchema, args.email);
    if (!parsed.ok) throw gqlError('BAD_USER_INPUT', parsed.error.message, { field: 'email' });
    const email = parsed.data;
    if (isSandboxEmail(email)) throw gqlError('BAD_USER_INPUT', 'Enter a valid email address.', { field: 'email' });
    const { signInLimit, otpTtlSeconds, demoMode } = getConfig();
    if (demoMode && isDemoEmail(email)) {
      // Public demo buttons: many visitors share alex@nimbus.example, so no per-email quota.
      await enforce(ctx, `otp:demo-ip:${ctx.ip}`, signInLimit.demoPerIp, signInLimit.windowSeconds);
    } else {
      await enforce(ctx, `otp:email:${email}`, signInLimit.perEmail, signInLimit.windowSeconds);
      await enforce(ctx, `otp:ip:${ctx.ip}`, signInLimit.perIp, signInLimit.windowSeconds);
    }

    const code = sixDigitCode();
    const expiresAt = new Date(Date.now() + otpTtlSeconds * 1000);
    await ctx.db.otpChallenge.create({ data: { email, codeHash: keyedHash(`${email}:${code}`), expiresAt } });
    try {
      await ctx.adapters.notifications.notify({ channel: 'EMAIL', recipient: email, template: 'sign_in_code', data: { code } });
    } catch (err) {
      ctx.log.warn({ err: (err as Error).message }, 'sign-in code email failed');
      if (!demoMode) throw gqlError('SERVICE_UNAVAILABLE', 'We could not send your code. Please try again.', { service: 'NOTIFICATIONS' });
    }
    ctx.log.info({ event: 'otp_requested' }, 'sign-in code requested');
    return { email, expiresAt, demoCode: demoMode ? code : null };
  },

  verifySignInCode: async (_: unknown, args: { email: string; code: string; name?: string }, ctx: GraphQLContext) => {
    const parsed = parse(emailSchema, args.email);
    if (!parsed.ok) return parsed.error;
    const email = parsed.data;
    if (isSandboxEmail(email)) return as('InvalidSignInCodeError', { code: 'CODE_EXPIRED', message: 'That code has expired. Request a new one.', attemptsLeft: 0 });
    const code = args.code.replace(/\D/g, '');
    const { otpMaxAttempts, demoMode } = getConfig();
    const demo = demoMode && isDemoEmail(email);
    const live = { email, consumedAt: null, expiresAt: { gt: new Date() } };

    // Several visitors can request codes for alex@nimbus.example at once: each one's own code
    // must work, so demo addresses match any live code. Real addresses use only the newest.
    let challenge = demo ? await ctx.db.otpChallenge.findFirst({ where: { ...live, codeHash: keyedHash(`${email}:${code}`), attempts: { lt: otpMaxAttempts } } }) : null;
    challenge ??= await ctx.db.otpChallenge.findFirst({ where: live, orderBy: { createdAt: 'desc' } });
    if (!challenge || challenge.attempts >= otpMaxAttempts)
      return as('InvalidSignInCodeError', { code: 'CODE_EXPIRED', message: 'That code has expired. Request a new one.', attemptsLeft: 0 });

    if (!safeEqual(challenge.codeHash, keyedHash(`${email}:${code}`))) {
      const updated = await ctx.db.otpChallenge.update({ where: { id: challenge.id }, data: { attempts: { increment: 1 } } });
      const attemptsLeft = Math.max(0, otpMaxAttempts - updated.attempts);
      return as('InvalidSignInCodeError', {
        code: attemptsLeft ? 'CODE_INCORRECT' : 'CODE_EXPIRED',
        message: attemptsLeft ? `That code is not right. ${attemptsLeft} ${attemptsLeft === 1 ? 'try' : 'tries'} left.` : 'Too many wrong codes. Request a new one.',
        attemptsLeft,
      });
    }

    // Single use, even under concurrent verification.
    const consumed = await ctx.db.otpChallenge.updateMany({ where: { id: challenge.id, consumedAt: null }, data: { consumedAt: new Date() } });
    if (consumed.count === 0) return as('InvalidSignInCodeError', { code: 'CODE_EXPIRED', message: 'That code was already used. Request a new one.', attemptsLeft: 0 });

    if (demo) await cleanupExpiredDemoData(ctx.db).catch((err) => ctx.log.warn({ err: (err as Error).message }, 'demo cleanup failed'));

    // A seeded demo user: every sign-in gets its own sandbox copy, deleted an hour after last use.
    const fixture = demo ? DEMO_USERS.find((u) => u.email === email) : undefined;
    if (fixture) {
      const sandbox = await createSandbox(ctx.db, fixture);
      const session = await issueSession(ctx.db, sandbox);
      ctx.log.info({ event: 'signed_in', customerId: sandbox.id, sandboxOf: email }, 'demo sandbox created');
      return as('AuthPayload', { ...session, customer: sandbox, isNewCustomer: false });
    }

    let customer = await ctx.db.customer.findUnique({ where: { email } });
    const isNewCustomer = !customer;
    if (!customer) {
      const name = args.name?.trim().slice(0, 80) || nameFromEmail(email);
      const seeded = DEMO_USERS.find((u) => u.email === email);
      customer = await ctx.db.customer.create({
        data: { email, name, referralCode: seeded?.referralCode ?? referralCodeFor(name), isDemo: !!seeded || demo, expiresAt: demo ? demoExpiry({ templateEmail: null }) : null },
      });
      if (seeded) customer = await resetCustomerData(ctx.db, customer);
      else await createEmptyAccount(ctx.db, customer.id);
      await creditReferrer(ctx, email);
    } else if (customer.expiresAt) {
      customer = await ctx.db.customer.update({ where: { id: customer.id }, data: { expiresAt: demoExpiry(customer) } });
    }
    const session = await issueSession(ctx.db, customer);
    ctx.log.info({ event: 'signed_in', customerId: customer.id, isNewCustomer }, 'customer signed in');
    return as('AuthPayload', { ...session, customer, isNewCustomer });
  },

  refreshSession: async (_: unknown, args: { refreshToken: string }, ctx: GraphQLContext) => {
    const s = await rotateSession(ctx.db, args.refreshToken);
    return { ...s, isNewCustomer: false };
  },

  signOut: (_: unknown, args: { refreshToken: string }, ctx: GraphQLContext) => revokeSession(ctx.db, args.refreshToken),
};

/** If someone invited this email, mark the referral and credit the referrer $25. */
async function creditReferrer(ctx: GraphQLContext, email: string) {
  const referral = await ctx.db.referral.findFirst({ where: { refereeEmail: email, status: 'INVITED' } });
  if (!referral) return;
  const account = await ctx.db.account.findUnique({ where: { customerId: referral.referrerId } });
  await ctx.db.$transaction([
    ctx.db.referral.update({ where: { id: referral.id }, data: { status: 'REWARDED' } }),
    ...(account
      ? [
          ctx.db.account.update({ where: { id: account.id }, data: { balanceCents: { decrement: 2500 } } }),
          ctx.db.transaction.create({ data: { accountId: account.id, kind: 'REFERRAL_CREDIT', amountCents: -2500, description: 'Referral credit: a friend joined', method: 'Credit' } }),
        ]
      : []),
  ]);
}
