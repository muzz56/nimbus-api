/**
 * Activation checkout: plan → sign in → SIM choice → shipping → payment → submit.
 * The quote is the resumable state. Every successful step extends its expiry; an expired
 * quote returns QuoteExpiredError and can be renewed (re-priced) with renewQuote.
 */
import type { Quote } from '@prisma/client';
import { getConfig } from '../../config';
import { isFictionalNumber, isPhoneNumberFree, provisionEsim, syncEsim, syncOrder, type OrderDetails } from '../../domain/sync';
import { FINANCE_MONTHS } from '../../domain/fixtures';
import { monthlyDevicePayment } from '../../domain/pricing';
import { notify } from '../../domain/notify';
import { promoBlocker, type SimChoice } from '../../domain/pricing';
import { DomainRejection, gqlError, ServiceError } from '../../errors';
import { luhnValid } from '../../services/kit';
import { requireCustomer, type GraphQLContext } from '../context';
import { as, asResult, reject } from '../results';
import { address as addressSchema, iccid as iccidSchema, idempotencyKey, parse, phoneNumber as phoneNumberSchema } from '../validation';
import { quoteNextStep, quotePricing } from './types';

/** Thrown inside the order transaction when a concurrent submit already placed this quote's order. */
class QuoteAlreadySubmitted extends Error {}

/** Validates a number picked from availableNumbers: fictional range and not taken. */
async function chosenNumber(ctx: GraphQLContext, raw: string, quoteId?: string) {
  const parsed = parse(phoneNumberSchema, raw);
  if (!parsed.ok) throw reject('VALIDATION', parsed.error.issues[0]?.message ?? 'Enter a 10-digit phone number.', { field: 'phoneNumber' });
  if (!isFictionalNumber(parsed.data)) throw reject('VALIDATION', 'Choose one of the numbers from availableNumbers.', { field: 'phoneNumber' });
  if (!(await isPhoneNumberFree(ctx, parsed.data, quoteId))) throw reject('NOT_ELIGIBLE', 'Someone just took that number. Pick another one.');
  return parsed.data;
}

/** Checks a phone SKU for an activation quote. Old colour ids resolve to the current SKU. */
async function quoteDeviceSku(ctx: GraphQLContext, raw: string) {
  try {
    const sku = await ctx.adapters.inventory.getSku(raw.trim().toUpperCase());
    if (sku.stock <= 0) throw reject('NOT_ELIGIBLE', 'That phone is out of stock in this colour and size.');
    return sku.sku;
  } catch (e) {
    if (e instanceof DomainRejection && e.code === 'NOT_FOUND') throw reject('VALIDATION', 'Choose one of our phones.', { field: 'deviceSku' });
    throw e;
  }
}

const QUOTE_RESULT = ['Quote', 'ValidationError', 'QuoteExpiredError', 'NotEligibleError', 'InvalidCodeError'];
const ORDER_RESULT = ['Order', 'PaymentDeclinedError', 'QuoteExpiredError', 'ValidationError', 'NotEligibleError', 'OutOfStockError', 'ServiceUnavailableError'];

const expiry = () => new Date(Date.now() + getConfig().quoteTtlMinutes * 60 * 1000);

export async function newOrderNumber(ctx: Pick<GraphQLContext, 'db'>) {
  for (;;) {
    const n = `NB-${Math.floor(100000 + Math.random() * 900000)}`;
    if (!(await ctx.db.order.findUnique({ where: { number: n } }))) return n;
  }
}

/** Loads a quote the caller may change, claiming an anonymous quote on first signed-in use. */
async function editableQuote(ctx: GraphQLContext, quoteId: string, { allowExpired = false } = {}): Promise<Quote> {
  const customer = requireCustomer(ctx);
  let q = await ctx.db.quote.findUnique({ where: { id: quoteId } });
  if (!q || (q.customerId && q.customerId !== customer.id)) throw reject('NOT_FOUND', 'Quote was not found.');
  if (!q.customerId) q = await ctx.db.quote.update({ where: { id: q.id }, data: { customerId: customer.id } });
  if (q.status === 'SUBMITTED') throw reject('NOT_ELIGIBLE', 'This order was already placed.', { orderId: q.orderId });
  if (!allowExpired && (q.status === 'EXPIRED' || q.expiresAt < new Date())) {
    if (q.status !== 'EXPIRED') await ctx.db.quote.update({ where: { id: q.id }, data: { status: 'EXPIRED' } });
    throw reject('QUOTE_EXPIRED', 'Your checkout expired after a period of inactivity. Renew it to pick up where you left off.', {
      quoteId: q.id,
      expiredAt: q.expiresAt,
    });
  }
  return q;
}

const touch = (ctx: GraphQLContext, id: string, data: Partial<Quote> & Record<string, unknown>) =>
  ctx.db.quote.update({ where: { id }, data: { ...data, expiresAt: expiry() } as never }).then((q) => as('Quote', q));

export const activationQueries = {
  quote: async (_: unknown, { id }: { id: string }, ctx: GraphQLContext) => {
    const q = await ctx.db.quote.findUnique({ where: { id } });
    if (!q || (q.customerId && q.customerId !== ctx.customer?.id)) return null;
    return q;
  },
};

export const activationMutations = {
  startActivation: (
    _: unknown,
    { input }: { input: { planId: string; promoCode?: string; phoneNumber?: string | null; deviceSku?: string | null; deviceFinancing?: boolean | null } },
    ctx: GraphQLContext,
  ) =>
    asResult(QUOTE_RESULT, async () => {
      const plan = await ctx.loaders.plan.load(input.planId);
      if (!plan || !plan.active) throw reject('VALIDATION', 'Choose one of our plans.', { field: 'planId' });
      if (ctx.customer) {
        const account = await ctx.db.account.findUnique({ where: { customerId: ctx.customer.id }, include: { subscriptions: true } });
        if (account?.subscriptions.some((s) => s.status === 'ACTIVE' || s.status === 'PENDING_ACTIVATION'))
          throw reject('NOT_ELIGIBLE', 'You already have an active Nimbus line. Manage it from your account.');
      }
      const promo = input.promoCode ? await ctx.db.promo.findUnique({ where: { code: input.promoCode.trim().toUpperCase() } }) : null;
      const phoneNumber = input.phoneNumber ? await chosenNumber(ctx, input.phoneNumber) : null;
      const deviceSku = input.deviceSku ? await quoteDeviceSku(ctx, input.deviceSku) : null;
      return as(
        'Quote',
        await ctx.db.quote.create({
          data: {
            planId: plan.id,
            customerId: ctx.customer?.id ?? null,
            promoCode: promo && !promoBlocker(promo, plan, null) ? promo.code : null,
            phoneNumber,
            deviceSku,
            deviceFinancing: !!deviceSku && !!input.deviceFinancing,
            expiresAt: expiry(),
          },
        }),
      );
    }),

  selectSim: (_: unknown, { input }: { input: { quoteId: string; option: SimChoice; iccid?: string } }, ctx: GraphQLContext) =>
    asResult(QUOTE_RESULT, async () => {
      const q = await editableQuote(ctx, input.quoteId);
      let iccid: string | null = null;
      if (input.option === 'HAVE_SIM') {
        const parsed = parse(iccidSchema, input.iccid ?? '');
        if (!parsed.ok) throw reject('VALIDATION', parsed.error.message, { field: 'iccid' });
        if (!luhnValid(parsed.data)) throw reject('VALIDATION', 'Check the SIM number: one of the digits looks wrong.', { field: 'iccid' });
        const card = await ctx.db.simCard.findUnique({ where: { iccid: parsed.data } });
        if (card && card.status !== 'AVAILABLE' && card.customerId !== ctx.customer!.id)
          throw reject('NOT_ELIGIBLE', 'This SIM is already in use on another account.');
        iccid = parsed.data;
      }
      let promoCode = q.promoCode;
      if (promoCode) {
        // A FREESIM code stops applying if the customer switches away from a shipped SIM.
        const promo = await ctx.db.promo.findUnique({ where: { code: promoCode } });
        const plan = (await ctx.loaders.plan.load(q.planId))!;
        if (promo && promoBlocker(promo, plan, input.option)) promoCode = null;
      }
      // A phone on the quote ships too, so its address stays.
      return touch(ctx, q.id, { simOption: input.option, iccid, promoCode, ...(input.option !== 'SHIP' && !q.deviceSku ? { shippingAddress: null } : {}) } as never);
    }),

  setShippingAddress: (_: unknown, { input }: { input: { quoteId: string; address: unknown } }, ctx: GraphQLContext) =>
    asResult(QUOTE_RESULT, async () => {
      const q = await editableQuote(ctx, input.quoteId);
      if (q.simOption !== 'SHIP' && !q.deviceSku) throw reject('VALIDATION', 'Choose "Ship me a SIM card" or add a phone before adding a shipping address.', { field: 'simOption' });
      const parsed = parse(addressSchema, input.address);
      if (!parsed.ok) return parsed.error;
      return touch(ctx, q.id, { shippingAddress: parsed.data } as never);
    }),

  applyPromoCode: (_: unknown, { input }: { input: { quoteId: string; code: string } }, ctx: GraphQLContext) =>
    asResult(QUOTE_RESULT, async () => {
      const q = await editableQuote(ctx, input.quoteId);
      const code = input.code.trim().toUpperCase();
      const promo = await ctx.db.promo.findUnique({ where: { code } });
      if (!promo) throw reject('INVALID_CODE', 'That code is not valid. Try WELCOME10, HALFOFF, FREESIM or VOUCHER25.', { codeEntered: code });
      const plan = (await ctx.loaders.plan.load(q.planId))!;
      const blocker = promoBlocker(promo, plan, (q.simOption as SimChoice) ?? null);
      if (blocker) throw reject('INVALID_CODE', blocker, { codeEntered: code });
      return touch(ctx, q.id, { promoCode: promo.code });
    }),

  removePromoCode: (_: unknown, { quoteId }: { quoteId: string }, ctx: GraphQLContext) =>
    asResult(QUOTE_RESULT, async () => touch(ctx, (await editableQuote(ctx, quoteId)).id, { promoCode: null })),

  setQuotePaymentMethod: (_: unknown, { input }: { input: { quoteId: string; paymentMethodId: string } }, ctx: GraphQLContext) =>
    asResult(QUOTE_RESULT, async () => {
      const q = await editableQuote(ctx, input.quoteId);
      const pm = await ctx.db.paymentMethod.findFirst({ where: { id: input.paymentMethodId, customerId: ctx.customer!.id } });
      if (!pm) throw reject('VALIDATION', 'Choose one of your saved cards.', { field: 'paymentMethodId' });
      return touch(ctx, q.id, { paymentMethodId: pm.id });
    }),

  selectPhoneNumber: (_: unknown, { input }: { input: { quoteId: string; phoneNumber?: string | null } }, ctx: GraphQLContext) =>
    asResult(QUOTE_RESULT, async () => {
      const q = await editableQuote(ctx, input.quoteId);
      const phoneNumber = input.phoneNumber ? await chosenNumber(ctx, input.phoneNumber, q.id) : null;
      return touch(ctx, q.id, { phoneNumber });
    }),

  setQuoteDevice: (_: unknown, { input }: { input: { quoteId: string; sku?: string | null; financing?: boolean | null } }, ctx: GraphQLContext) =>
    asResult(QUOTE_RESULT, async () => {
      const q = await editableQuote(ctx, input.quoteId);
      if (!input.sku) return touch(ctx, q.id, { deviceSku: null, deviceFinancing: false, ...(q.simOption !== 'SHIP' ? { shippingAddress: null } : {}) } as never);
      const deviceSku = await quoteDeviceSku(ctx, input.sku);
      return touch(ctx, q.id, { deviceSku, deviceFinancing: !!input.financing });
    }),

  renewQuote: (_: unknown, { quoteId }: { quoteId: string }, ctx: GraphQLContext) =>
    asResult(QUOTE_RESULT, async () => {
      const q = await editableQuote(ctx, quoteId, { allowExpired: true });
      return touch(ctx, q.id, { status: 'OPEN' });
    }),

  submitActivation: (_: unknown, { input }: { input: { quoteId: string; idempotencyKey: string } }, ctx: GraphQLContext) =>
    asResult(ORDER_RESULT, async () => {
      const customer = requireCustomer(ctx);
      const key = parse(idempotencyKey, input.idempotencyKey);
      if (!key.ok) return key.error;

      // Same key again (a retry after a dropped response): return the order we already placed.
      const existing = await ctx.db.order.findUnique({ where: { customerId_idempotencyKey: { customerId: customer.id, idempotencyKey: key.data } } });
      if (existing) return as('Order', await syncOrder(ctx, existing));
      const already = await ctx.db.quote.findFirst({ where: { id: input.quoteId, customerId: customer.id, status: 'SUBMITTED' } });
      if (already?.orderId) return as('Order', await syncOrder(ctx, await ctx.db.order.findUniqueOrThrow({ where: { id: already.orderId } })));

      const q = await editableQuote(ctx, input.quoteId);
      const step = quoteNextStep(q);
      if (step !== 'REVIEW') throw reject('VALIDATION', `Finish the ${step.toLowerCase()} step first.`, { field: step.toLowerCase() });
      const { plan, promo, breakdown, device } = await quotePricing(ctx, q);
      const pm = (await ctx.loaders.paymentMethod.load(q.paymentMethodId!))!;
      const account = await ctx.db.account.findUniqueOrThrow({ where: { customerId: customer.id } });
      if (q.phoneNumber && !(await isPhoneNumberFree(ctx, q.phoneNumber, q.id)))
        throw reject('VALIDATION', 'Someone just took the number you chose. Pick another one.', { field: 'phoneNumber' });

      // 1. Reserve the phone, if there is one. Keyed by quote, so a retry never takes two.
      if (device) {
        try {
          await ctx.adapters.inventory.reserve(device.sku, `reserve:activation:${q.id}`);
        } catch (e) {
          if (e instanceof DomainRejection && e.code === 'OUT_OF_STOCK') throw reject('OUT_OF_STOCK', e.message, { sku: device.sku });
          throw e;
        }
      }

      // 2. Charge. The provider key is the quote plus the card: a retry with the same card can
      //    never charge twice, and after a decline a different card gets a fresh attempt
      //    instead of the stored decline. One order per quote is enforced in step 3.
      const providerKey = `activation:${q.id}:${pm.id}`;
      let chargeId: string | null = null;
      if (breakdown.dueTodayCents > 0) {
        const charge = await ctx.adapters.payments.charge({
          token: pm.token,
          amountCents: breakdown.dueTodayCents,
          description: `Nimbus activation, ${plan.name}${device ? ` and ${device.name}` : ''}`,
          idempotencyKey: providerKey,
        });
        chargeId = charge.id;
      }

      // 3. Record everything in one transaction; refund if that fails (compensation).
      const number = await newOrderNumber(ctx);
      const method = `${pm.brand} •••• ${pm.last4}`;
      let order;
      try {
        order = await ctx.db.$transaction(async (tx) => {
          const sub = await tx.subscription.create({ data: { accountId: account.id, planId: plan.id, simType: q.simOption, status: 'PENDING_ACTIVATION', phoneNumber: q.phoneNumber } });
          const payment = chargeId
            ? await tx.payment.create({
                data: { customerId: customer.id, paymentMethodId: pm.id, amountCents: breakdown.dueTodayCents, status: 'SUCCEEDED', providerChargeId: chargeId, description: `Order ${number}` },
              })
            : null;
          const details: OrderDetails = {
            simOption: q.simOption as SimChoice,
            subscriptionId: sub.id,
            planId: plan.id,
            promoCode: promo?.code ?? null,
            esimAttempt: 1,
            iccid: q.iccid,
            phoneNumber: q.phoneNumber,
            ...(device
              ? {
                  sku: device.sku,
                  deviceId: device.deviceId,
                  financing: device.financing,
                  months: device.financing ? FINANCE_MONTHS : 0,
                  monthlyDeviceCents: device.financing ? monthlyDevicePayment(device.priceCents) : 0,
                }
              : {}),
          };
          const created = await tx.order.create({
            data: {
              number,
              customerId: customer.id,
              type: 'ACTIVATION',
              status: 'PROCESSING',
              lines: breakdown.lines as object[],
              dueTodayCents: breakdown.dueTodayCents,
              monthlyCents: breakdown.monthlyCents,
              taxCents: breakdown.taxCents,
              discountCents: breakdown.discountCents,
              idempotencyKey: key.data,
              paymentId: payment?.id,
              delivery: q.simOption === 'SHIP' || device ? { method: 'SHIP', address: q.shippingAddress } : { method: 'NONE' },
              details: details as object,
              events: {
                create: [
                  { status: 'PLACED', note: 'Order placed', at: new Date() },
                  { status: 'PROCESSING', note: q.simOption === 'ESIM' ? 'Preparing your eSIM' : 'We are getting your order ready', at: new Date(Date.now() + 1) },
                ],
              },
            },
          });
          if (payment)
            await tx.transaction.create({
              data: { accountId: account.id, kind: 'PLAN_CHARGE', amountCents: breakdown.dueTodayCents, description: `Activation: ${plan.name} plan${device ? ` and ${device.name}` : ''}`, method, paymentId: payment.id },
            });
          if (breakdown.balanceCreditCents > 0) {
            await tx.account.update({ where: { id: account.id }, data: { balanceCents: { decrement: breakdown.balanceCreditCents } } });
            await tx.transaction.create({ data: { accountId: account.id, kind: 'PROMO_CREDIT', amountCents: -breakdown.balanceCreditCents, description: promo!.label, method: 'Promo' } });
          }
          if (q.simOption === 'HAVE_SIM' && q.iccid)
            await tx.simCard.upsert({ where: { iccid: q.iccid }, create: { iccid: q.iccid, status: 'ASSIGNED', customerId: customer.id }, update: { status: 'ASSIGNED', customerId: customer.id } });
          if (pm && !account.autopay) await tx.account.update({ where: { id: account.id }, data: { autopay: true } });
          // Conditional, so two concurrent submits (say, with two different cards) place one order.
          const claimed = await tx.quote.updateMany({ where: { id: q.id, status: 'OPEN' }, data: { status: 'SUBMITTED', orderId: created.id } });
          if (claimed.count === 0) throw new QuoteAlreadySubmitted();
          return created;
        });
      } catch (err) {
        if (chargeId) await ctx.adapters.payments.refund({ chargeId, idempotencyKey: `refund:${providerKey}` }).catch(() => null);
        if (err instanceof QuoteAlreadySubmitted) {
          const placed = await ctx.db.quote.findUniqueOrThrow({ where: { id: q.id } });
          return as('Order', await syncOrder(ctx, await ctx.db.order.findUniqueOrThrow({ where: { id: placed.orderId! } })));
        }
        throw err;
      }

      // 4. Kick off fulfilment. If a service is down the order still stands: syncOrder
      //    retries with the same idempotency key on the next read.
      try {
        if (q.simOption === 'ESIM') await provisionEsim(ctx, order, 1);
        if (q.simOption === 'SHIP' || device) {
          const s = await ctx.adapters.inventory.createShipment(device ? 'DEVICE' : 'SIM', `ship:${order.id}`);
          order = await ctx.db.order.update({ where: { id: order.id }, data: { shipmentId: s.shipmentId } });
        }
      } catch (err) {
        if (!(err instanceof ServiceError)) throw err;
        ctx.log.warn({ orderId: order.id, err: err.message }, 'fulfilment deferred; will retry on next read');
      }

      await notify(ctx, customer, { title: 'Order received', body: `Thanks! Order ${order.number} is confirmed.`, template: 'order_placed', data: { orderNumber: order.number } });
      ctx.log.info({ event: 'activation_submitted', orderId: order.id, sim: q.simOption, dueToday: breakdown.dueTodayCents }, 'activation order placed');
      ctx.pubsub.publish('order:changed', order.id, { at: Date.now() });
      return as('Order', order);
    }),

  retryEsimInstall: (_: unknown, { orderId }: { orderId: string }, ctx: GraphQLContext) =>
    asResult(['EsimProfile', 'ServiceUnavailableError', 'NotEligibleError'], async () => {
      const customer = requireCustomer(ctx);
      const order = await ctx.db.order.findFirst({ where: { id: orderId, customerId: customer.id, type: 'ACTIVATION' } });
      if (!order) throw gqlError('NOT_FOUND', 'Order was not found.');
      const details = order.details as OrderDetails;
      if (details.simOption !== 'ESIM') throw reject('NOT_ELIGIBLE', 'This order does not use an eSIM.');
      let current = await ctx.db.esimProfile.findFirst({ where: { orderId }, orderBy: { createdAt: 'desc' } });
      if (current) current = await syncEsim(ctx, current);
      if (current && current.status !== 'FAILED') throw reject('NOT_ELIGIBLE', current.status === 'INSTALLED' ? 'Your eSIM is already installed.' : 'Your eSIM is still downloading.');
      const attempt = (details.esimAttempt ?? 1) + 1;
      await ctx.db.order.update({ where: { id: order.id }, data: { details: { ...details, esimAttempt: attempt } } });
      const profile = await provisionEsim(ctx, { ...order, details: { ...details, esimAttempt: attempt } }, attempt);
      ctx.pubsub.publish('order:changed', order.id, { at: Date.now() });
      return as('EsimProfile', profile);
    }),
};
