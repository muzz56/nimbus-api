/** Account management: payment methods, add-ons, funds, vouchers, plan changes, referrals. */
import type { AddOn, Plan } from '@prisma/client';
import { z } from 'zod';
import { displayEmail } from '../../domain/demo';
import { formatMoney } from '../../domain/pricing';
import { notify } from '../../domain/notify';
import { gqlError, notFound } from '../../errors';
import { requireCustomer, type GraphQLContext } from '../context';
import { as, asResult, reject } from '../results';
import { amountCents, email as emailSchema, idempotencyKey, parse, testCard } from '../validation';
import { newOrderNumber } from './activation';

const DAY = 24 * 60 * 60 * 1000;

/** Why an add-on cannot be bought on this plan, or null. Same rules as the frontends. */
export function addOnBlocker(addOn: Pick<AddOn, 'kind'>, plan: Pick<Plan, 'trialDays' | 'hotspotGb' | 'dataGb'>, suspended: boolean): string | null {
  if (suspended) return 'Your service is suspended. Pay your balance to buy add-ons.';
  if (plan.trialDays && addOn.kind !== 'DATA') return 'Not available on the free trial.';
  if (addOn.kind === 'HOTSPOT' && plan.hotspotGb >= 50) return 'Your plan already includes 50 GB of hotspot.';
  if (addOn.kind === 'DATA' && plan.dataGb === null) return 'Your plan already has unlimited data.';
  return null;
}

async function ownAccount(ctx: GraphQLContext) {
  const customer = requireCustomer(ctx);
  const account = await ctx.db.account.findUnique({ where: { customerId: customer.id } });
  if (!account) throw notFound('Account');
  return { customer, account };
}

async function ownSubscription(ctx: GraphQLContext, id: string) {
  const { customer, account } = await ownAccount(ctx);
  const sub = await ctx.db.subscription.findFirst({ where: { id, accountId: account.id } });
  if (!sub) throw notFound('Subscription');
  return { customer, account, sub };
}

export const accountMutations = {
  addPaymentMethod: (_: unknown, { input }: { input: { token?: string; card?: unknown; makeDefault?: boolean } }, ctx: GraphQLContext) =>
    asResult(['PaymentMethod', 'ValidationError', 'ServiceUnavailableError'], async () => {
      const customer = requireCustomer(ctx);
      let card: { token: string; brand: string; last4: string; expMonth: number; expYear: number; holderName: string };
      if (input.card) {
        const parsed = parse(testCard, input.card);
        if (!parsed.ok) return parsed.error;
        const tok = await ctx.adapters.payments.tokenize(parsed.data);
        card = { ...tok, holderName: parsed.data.holderName };
      } else if (input.token) {
        // Token from direct client-side tokenization: ask the payments service what it is.
        const meta = await ctx.adapters.payments.getToken(input.token);
        card = { ...meta, holderName: customer.name };
      } else {
        throw reject('VALIDATION', 'Provide a card or a token.', { field: 'card' });
      }
      const existing = await ctx.db.paymentMethod.findUnique({ where: { token: card.token } });
      if (existing && existing.customerId !== customer.id) throw reject('VALIDATION', 'That payment token is not valid.', { field: 'token' });
      const count = await ctx.db.paymentMethod.count({ where: { customerId: customer.id } });
      const makeDefault = input.makeDefault !== false || count === 0;
      const pm = await ctx.db.$transaction(async (tx) => {
        if (makeDefault) await tx.paymentMethod.updateMany({ where: { customerId: customer.id }, data: { isDefault: false } });
        return tx.paymentMethod.upsert({
          where: { token: card.token },
          create: { customerId: customer.id, ...card, isDefault: makeDefault },
          update: { isDefault: makeDefault },
        });
      });
      return as('PaymentMethod', pm);
    }),

  setDefaultPaymentMethod: async (_: unknown, { id }: { id: string }, ctx: GraphQLContext) => {
    const customer = requireCustomer(ctx);
    const pm = await ctx.db.paymentMethod.findFirst({ where: { id, customerId: customer.id } });
    if (!pm) throw notFound('Payment method');
    await ctx.db.$transaction([
      ctx.db.paymentMethod.updateMany({ where: { customerId: customer.id }, data: { isDefault: false } }),
      ctx.db.paymentMethod.update({ where: { id }, data: { isDefault: true } }),
    ]);
    return { ...pm, isDefault: true };
  },

  removePaymentMethod: async (_: unknown, { id }: { id: string }, ctx: GraphQLContext) => {
    const { customer, account } = await ownAccount(ctx);
    const pm = await ctx.db.paymentMethod.findFirst({ where: { id, customerId: customer.id } });
    if (!pm) throw notFound('Payment method');
    const others = await ctx.db.paymentMethod.count({ where: { customerId: customer.id, id: { not: id } } });
    if (account.autopay && others === 0) throw gqlError('CONFLICT', 'Turn off auto-pay or add another card before removing your only card.');
    await ctx.db.paymentMethod.delete({ where: { id } });
    if (pm.isDefault) {
      const next = await ctx.db.paymentMethod.findFirst({ where: { customerId: customer.id }, orderBy: { createdAt: 'desc' } });
      if (next) await ctx.db.paymentMethod.update({ where: { id: next.id }, data: { isDefault: true } });
    }
    return true;
  },

  setAutopay: async (_: unknown, args: { enabled: boolean; paymentMethodId?: string }, ctx: GraphQLContext) => {
    const { customer, account } = await ownAccount(ctx);
    if (args.enabled) {
      const pm = args.paymentMethodId
        ? await ctx.db.paymentMethod.findFirst({ where: { id: args.paymentMethodId, customerId: customer.id } })
        : await ctx.db.paymentMethod.findFirst({ where: { customerId: customer.id, isDefault: true } });
      if (!pm) throw gqlError('BAD_USER_INPUT', 'Add a card before turning on auto-pay.', { field: 'paymentMethodId' });
      if (!pm.isDefault) await accountMutations.setDefaultPaymentMethod(_, { id: pm.id }, ctx);
    }
    return ctx.db.account.update({ where: { id: account.id }, data: { autopay: args.enabled } });
  },

  addFunds: (_: unknown, { input }: { input: { amountCents: number; paymentMethodId: string; idempotencyKey: string } }, ctx: GraphQLContext) =>
    asResult(['Payment', 'PaymentDeclinedError', 'ValidationError', 'ServiceUnavailableError'], async () => {
      const { customer, account } = await ownAccount(ctx);
      const parsed = parse(z.object({ amountCents, paymentMethodId: z.string(), idempotencyKey }), input);
      if (!parsed.ok) return parsed.error;
      const pm = await ctx.db.paymentMethod.findFirst({ where: { id: input.paymentMethodId, customerId: customer.id } });
      if (!pm) throw reject('VALIDATION', 'Choose one of your saved cards.', { field: 'paymentMethodId' });
      const providerKey = `funds:${customer.id}:${parsed.data.idempotencyKey}`;
      const prior = await ctx.db.payment.findUnique({ where: { customerId_idempotencyKey: { customerId: customer.id, idempotencyKey: parsed.data.idempotencyKey } } });
      if (prior) return as('Payment', prior);

      const charge = await ctx.adapters.payments.charge({ token: pm.token, amountCents: input.amountCents, description: 'Add funds', idempotencyKey: providerKey });
      const payment = await ctx.db.$transaction(async (tx) => {
        const p = await tx.payment.create({
          data: { customerId: customer.id, paymentMethodId: pm.id, amountCents: input.amountCents, status: 'SUCCEEDED', providerChargeId: charge.id, description: 'Added funds', idempotencyKey: parsed.data.idempotencyKey },
        });
        const updated = await tx.account.update({ where: { id: account.id }, data: { balanceCents: { decrement: input.amountCents } } });
        if (updated.status === 'PAYMENT_DUE' && updated.balanceCents <= 0) {
          await tx.account.update({ where: { id: account.id }, data: { status: 'ACTIVE' } });
          await tx.subscription.updateMany({ where: { accountId: account.id, status: 'SUSPENDED' }, data: { status: 'ACTIVE' } });
        }
        await tx.transaction.create({ data: { accountId: account.id, kind: 'TOP_UP', amountCents: -input.amountCents, description: 'Added funds', method: `${pm.brand} •••• ${pm.last4}`, paymentId: p.id } });
        return p;
      });
      await notify(ctx, customer, { title: 'Funds added', body: `${formatMoney(input.amountCents)} was added to your balance.`, template: 'funds_added' });
      return as('Payment', payment);
    }),

  redeemVoucher: (_: unknown, { code }: { code: string }, ctx: GraphQLContext) =>
    asResult(['Account', 'InvalidCodeError', 'ValidationError'], async () => {
      const { customer, account } = await ownAccount(ctx);
      const normalized = code.replace(/[\s-]/g, '').toUpperCase();
      if (normalized.length < 4) throw reject('VALIDATION', 'Enter your voucher code.', { field: 'code' });
      const limit = await ctx.rateLimiter.hit(`voucher:${customer.id}`, 10, 600);
      if (!limit.allowed) throw gqlError('RATE_LIMITED', 'Too many voucher attempts. Try again in a few minutes.', { retryAfterSeconds: 600 });
      const voucher = await ctx.db.voucher.findUnique({ where: { code: normalized } });
      if (!voucher || (voucher.expiresAt && voucher.expiresAt < new Date()))
        throw reject('INVALID_CODE', 'That voucher code is not valid. Try GIFT10 or GIFT25.', { codeEntered: normalized });
      if (voucher.perCustomer) {
        // Demo codes: once per customer, so every visitor's sandbox can try GIFT10.
        const first = await ctx.db.voucherRedemption.createMany({ data: [{ voucherId: voucher.id, customerId: customer.id }], skipDuplicates: true });
        if (first.count === 0) throw reject('INVALID_CODE', 'You have already used this voucher.', { codeEntered: normalized });
      } else {
        const claimed = await ctx.db.voucher.updateMany({ where: { id: voucher.id, redeemedAt: null }, data: { redeemedAt: new Date(), redeemedBy: customer.id } });
        if (claimed.count === 0) throw reject('INVALID_CODE', 'That voucher has already been used.', { codeEntered: normalized });
      }
      const [updated] = await ctx.db.$transaction([
        ctx.db.account.update({ where: { id: account.id }, data: { balanceCents: { decrement: voucher.amountCents } } }),
        ctx.db.transaction.create({ data: { accountId: account.id, kind: 'VOUCHER', amountCents: -voucher.amountCents, description: `Voucher ${normalized.slice(0, 4)}…`, method: 'Voucher' } }),
      ]);
      return as('Account', updated);
    }),

  applyAccountPromo: (_: unknown, { code }: { code: string }, ctx: GraphQLContext) =>
    asResult(['Account', 'InvalidCodeError', 'ValidationError'], async () => {
      const { customer, account } = await ownAccount(ctx);
      const normalized = code.trim().toUpperCase();
      if (normalized.length < 3) throw reject('VALIDATION', 'Enter a promo code.', { field: 'code' });
      const limit = await ctx.rateLimiter.hit(`promo:${customer.id}`, 10, 600);
      if (!limit.allowed) throw gqlError('RATE_LIMITED', 'Too many promo attempts. Try again in a few minutes.', { retryAfterSeconds: 600 });
      const promo = await ctx.db.promo.findUnique({ where: { code: normalized } });
      if (!promo || (promo.expiresAt && promo.expiresAt < new Date()))
        throw reject('INVALID_CODE', 'That code is not valid. Try CLOUD9, SKYHIGH or WELCOME10.', { codeEntered: normalized });

      // Account codes become a credit on the balance, used by the next renewal or add-on.
      let creditCents = 0;
      if (promo.kind === 'AMOUNT' || promo.kind === 'VOUCHER') creditCents = promo.value;
      if (promo.kind === 'PERCENT') {
        const sub = await ctx.db.subscription.findFirst({ where: { accountId: account.id, status: { in: ['ACTIVE', 'SUSPENDED'] } }, orderBy: { createdAt: 'asc' } });
        if (!sub) throw reject('INVALID_CODE', `${promo.code} needs an active line: it takes a share of your plan price.`, { codeEntered: normalized });
        const plan = (await ctx.loaders.plan.load(sub.planId))!;
        creditCents = Math.round((plan.priceCents * promo.value) / 100);
      }
      if (creditCents <= 0) throw reject('INVALID_CODE', `${promo.code} only works at checkout, when we ship you a SIM card.`, { codeEntered: normalized });

      const first = await ctx.db.accountPromo.createMany({ data: [{ accountId: account.id, code: promo.code, creditCents }], skipDuplicates: true });
      if (first.count === 0) throw reject('INVALID_CODE', `You have already used ${promo.code} on this account.`, { codeEntered: normalized });
      const [updated] = await ctx.db.$transaction([
        ctx.db.account.update({ where: { id: account.id }, data: { balanceCents: { decrement: creditCents } } }),
        ctx.db.transaction.create({ data: { accountId: account.id, kind: 'PROMO_CREDIT', amountCents: -creditCents, description: `${promo.label} (${promo.code})`, method: 'Promo' } }),
      ]);
      await notify(ctx, customer, { title: 'Promo applied', body: `${formatMoney(creditCents)} credit from ${promo.code} is on your balance.`, template: 'promo_applied' });
      return as('Account', updated);
    }),

  purchaseAddOn: (_: unknown, { input }: { input: { subscriptionId: string; addOnId: string; payWith: 'BALANCE' | 'CARD'; idempotencyKey: string } }, ctx: GraphQLContext) =>
    asResult(['Order', 'PaymentDeclinedError', 'ValidationError', 'NotEligibleError', 'ServiceUnavailableError'], async () => {
      const key = parse(idempotencyKey, input.idempotencyKey);
      if (!key.ok) return key.error;
      const { customer, account, sub } = await ownSubscription(ctx, input.subscriptionId);
      const existing = await ctx.db.order.findUnique({ where: { customerId_idempotencyKey: { customerId: customer.id, idempotencyKey: key.data } } });
      if (existing) return as('Order', existing);

      const [addOn, plan] = await Promise.all([ctx.loaders.addOn.load(input.addOnId), ctx.loaders.plan.load(sub.planId)]);
      if (!addOn) throw reject('VALIDATION', 'Choose an add-on.', { field: 'addOnId' });
      const blocker = addOnBlocker(addOn, plan!, account.status !== 'ACTIVE' || sub.status !== 'ACTIVE');
      if (blocker) throw reject('NOT_ELIGIBLE', blocker);

      const total = addOn.priceCents + Math.round(addOn.priceCents * 0.07);
      let paymentId: string | null = null;
      let method = 'Balance';
      if (input.payWith === 'BALANCE') {
        if (-account.balanceCents < total) throw reject('VALIDATION', `Your balance is ${formatMoney(-account.balanceCents)}. Add funds or pay by card.`, { field: 'payWith' });
      } else {
        const pm = await ctx.db.paymentMethod.findFirst({ where: { customerId: customer.id, isDefault: true } });
        if (!pm) throw reject('VALIDATION', 'Add a card first.', { field: 'payWith' });
        const charge = await ctx.adapters.payments.charge({ token: pm.token, amountCents: total, description: addOn.name, idempotencyKey: `addon:${customer.id}:${key.data}` });
        const p = await ctx.db.payment.create({ data: { customerId: customer.id, paymentMethodId: pm.id, amountCents: total, status: 'SUCCEEDED', providerChargeId: charge.id, description: addOn.name } });
        paymentId = p.id;
        method = `${pm.brand} •••• ${pm.last4}`;
      }

      const order = await ctx.db.$transaction(async (tx) => {
        await tx.subscriptionAddOn.create({ data: { subscriptionId: sub.id, addOnId: addOn.id, expiresAt: new Date(sub.cycleStart.getTime() + 30 * DAY) } });
        if (input.payWith === 'BALANCE') await tx.account.update({ where: { id: account.id }, data: { balanceCents: { increment: total } } });
        await tx.transaction.create({ data: { accountId: account.id, kind: 'ADD_ON', amountCents: total, description: addOn.name, method, paymentId } });
        return tx.order.create({
          data: {
            number: await newOrderNumber(ctx),
            customerId: customer.id,
            type: 'ADD_ON',
            status: 'COMPLETED',
            lines: [{ label: addOn.name, detail: addOn.description, amountCents: addOn.priceCents, monthly: false }],
            dueTodayCents: total,
            monthlyCents: 0,
            taxCents: total - addOn.priceCents,
            idempotencyKey: key.data,
            paymentId,
            details: { addOnId: addOn.id, subscriptionId: sub.id, payWith: input.payWith },
            events: { create: [{ status: 'PLACED', note: 'Order placed', at: new Date() }, { status: 'COMPLETED', note: `${addOn.name} added to your line`, at: new Date(Date.now() + 1) }] },
          },
        });
      });
      ctx.loaders.addOnsBySubscription.clear(sub.id);
      return as('Order', order);
    }),

  changePlan: async (_: unknown, { input }: { input: { subscriptionId: string; planId: string; timing: 'NOW' | 'NEXT_CYCLE' } }, ctx: GraphQLContext) => {
    const { account, sub } = await ownSubscription(ctx, input.subscriptionId);
    const plan = await ctx.loaders.plan.load(input.planId);
    if (!plan || plan.trialDays) throw gqlError('BAD_USER_INPUT', 'Choose a monthly plan.', { field: 'planId' });
    if (plan.id === sub.planId) throw gqlError('BAD_USER_INPUT', 'You are already on this plan.', { field: 'planId' });
    if (sub.status !== 'ACTIVE') throw gqlError('CONFLICT', 'Your line must be active to change plans.');
    if (input.timing === 'NEXT_CYCLE') return ctx.db.subscription.update({ where: { id: sub.id }, data: { pendingPlanId: plan.id } });

    const current = (await ctx.loaders.plan.load(sub.planId))!;
    const difference = plan.priceCents - current.priceCents;
    const [updated] = await ctx.db.$transaction([
      ctx.db.subscription.update({ where: { id: sub.id }, data: { planId: plan.id, pendingPlanId: null } }),
      ...(difference > 0
        ? [
            ctx.db.account.update({ where: { id: account.id }, data: { balanceCents: { increment: difference } } }),
            ctx.db.transaction.create({ data: { accountId: account.id, kind: 'PLAN_CHARGE' as const, amountCents: difference, description: `Plan change: ${current.name} → ${plan.name}`, method: 'Balance' } }),
          ]
        : []),
    ]);
    return updated;
  },

  cancelPendingPlanChange: async (_: unknown, { subscriptionId }: { subscriptionId: string }, ctx: GraphQLContext) => {
    const { sub } = await ownSubscription(ctx, subscriptionId);
    return ctx.db.subscription.update({ where: { id: sub.id }, data: { pendingPlanId: null } });
  },

  inviteFriend: async (_: unknown, { email }: { email: string }, ctx: GraphQLContext) => {
    const customer = requireCustomer(ctx);
    const parsed = parse(emailSchema, email);
    if (!parsed.ok) throw gqlError('BAD_USER_INPUT', parsed.error.message, { field: 'email' });
    if (parsed.data === displayEmail(customer)) throw gqlError('BAD_USER_INPUT', 'You cannot refer yourself.', { field: 'email' });
    const exists = await ctx.db.customer.findUnique({ where: { email: parsed.data } });
    const referral = await ctx.db.referral.upsert({
      where: { referrerId_refereeEmail: { referrerId: customer.id, refereeEmail: parsed.data } },
      create: { referrerId: customer.id, refereeEmail: parsed.data, status: exists ? 'JOINED' : 'INVITED' },
      update: {},
    });
    await ctx.adapters.notifications
      .notify({ channel: 'EMAIL', recipient: parsed.data, template: 'referral_invite', data: { from: customer.name, code: customer.referralCode } })
      .catch(() => null);
    return { ...referral, email: referral.refereeEmail };
  },

  markNotificationsRead: async (_: unknown, { ids }: { ids?: string[] }, ctx: GraphQLContext) => {
    const customer = requireCustomer(ctx);
    const r = await ctx.db.notification.updateMany({ where: { customerId: customer.id, readAt: null, ...(ids ? { id: { in: ids } } : {}) }, data: { readAt: new Date() } });
    return r.count;
  },

  updateProfile: async (_: unknown, { input }: { input: { name?: string; phone?: string } }, ctx: GraphQLContext) => {
    const customer = requireCustomer(ctx);
    const parsed = parse(z.object({ name: z.string().trim().min(2).max(80).optional(), phone: z.string().regex(/^\+?[\d\s()-]{10,20}$/, 'Enter a valid phone number.').optional() }), input);
    if (!parsed.ok) throw gqlError('BAD_USER_INPUT', parsed.error.message, { issues: parsed.error.issues });
    return ctx.db.customer.update({ where: { id: customer.id }, data: parsed.data });
  },
};
