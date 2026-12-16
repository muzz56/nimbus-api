/** Phone upgrade: eligibility → device and variant → trade-in quote → financing → order → tracking. */
import { FINANCE_MONTHS, STORES } from '../../domain/fixtures';
import { notify } from '../../domain/notify';
import { priceUpgrade, storageLabel } from '../../domain/pricing';
import { isTerminalOrder, syncOrder, type OrderDetails } from '../../domain/sync';
import { DomainRejection, gqlError, notFound, ServiceError } from '../../errors';
import { requireCustomer, type GraphQLContext } from '../context';
import { as, asResult, orThrow, reject } from '../results';
import { parse, upgradeOrder } from '../validation';
import { newOrderNumber } from './activation';
import { lineFinancing } from './types';

async function eligibility(ctx: GraphQLContext) {
  const customer = requireCustomer(ctx);
  const account = await ctx.db.account.findUnique({ where: { customerId: customer.id }, include: { subscriptions: { where: { status: { in: ['ACTIVE', 'SUSPENDED'] } } } } });
  const sub = account?.subscriptions[0] ?? null;
  const base = { subscriptionId: sub?.id ?? null, currentPlan: sub ? await ctx.loaders.plan.load(sub.planId) : null, devicePaymentsLeft: sub ? (lineFinancing(sub)?.remaining ?? 0) : 0 };
  if (!account || !sub) return { ...base, eligible: false, reason: 'You need an active Nimbus line to upgrade. Activate one first.' };
  if (account.status !== 'ACTIVE' || sub.status !== 'ACTIVE') return { ...base, eligible: false, reason: 'Pay your balance to unlock upgrades.' };
  // Stored status can lag the downstream services (state is pulled on read), so bring each
  // unfinished upgrade up to date before deciding. A delivered order no longer blocks.
  const unfinished = await ctx.db.order.findMany({ where: { customerId: customer.id, type: 'UPGRADE', status: { in: ['PLACED', 'PROCESSING', 'SHIPPED', 'READY_FOR_PICKUP', 'DELIVERED'] } } });
  for (const o of unfinished) {
    const current = await syncOrder(ctx, o);
    if (!isTerminalOrder(current.status)) return { ...base, eligible: false, reason: `You already have an upgrade on the way (order ${current.number}).` };
  }
  return { ...base, eligible: true, reason: null };
}

async function variantInfo(ctx: GraphQLContext, skuId: string) {
  const sku = await ctx.adapters.inventory.getSku(skuId);
  const device = (await ctx.loaders.device.load(sku.deviceId))!;
  const color = (device.colors as { id: string; name: string }[]).find((c) => c.id === sku.colorId);
  return { sku, device, label: `${color?.name ?? sku.colorId}, ${storageLabel(sku.storageGb)}` };
}

async function tradeInCredit(ctx: GraphQLContext, quoteId?: string | null) {
  if (!quoteId) return { creditCents: 0, label: undefined, quote: null };
  try {
    const q = await ctx.adapters.inventory.getTradeInQuote(quoteId);
    const model = await ctx.db.tradeInModel.findUnique({ where: { id: q.modelId } });
    return { creditCents: q.creditCents, label: `${model?.name ?? q.modelId} (${q.condition.toLowerCase()})`, quote: q };
  } catch (e) {
    if (e instanceof DomainRejection) throw reject('NOT_ELIGIBLE', e.code === 'TRADE_IN_EXPIRED' ? 'Your trade-in quote expired. Get a new one.' : 'That trade-in quote is not valid.');
    throw e;
  }
}

export const upgradeQueries = {
  upgradeEligibility: (_: unknown, __: unknown, ctx: GraphQLContext) => eligibility(ctx),

  tradeInQuote: (_: unknown, { input }: { input: { modelId: string; condition: string } }, ctx: GraphQLContext) =>
    asResult(['TradeInQuote', 'NotEligibleError', 'ServiceUnavailableError'], async () => {
      const q = await ctx.adapters.inventory.quoteTradeIn(input.modelId, input.condition);
      const model = await ctx.db.tradeInModel.findUnique({ where: { id: q.modelId } });
      return as('TradeInQuote', { id: q.quoteId, model, condition: q.condition, credit: q.creditCents, expiresAt: new Date(q.expiresAt) });
    }),

  financingQuote: (_: unknown, { input }: { input: { sku: string; downPaymentCents?: number; tradeInQuoteId?: string } }, ctx: GraphQLContext) =>
    orThrow(async () => {
      const { sku, device, label } = await variantInfo(ctx, input.sku);
      const trade = await tradeInCredit(ctx, input.tradeInQuoteId);
      const down = Math.max(0, input.downPaymentCents ?? 0);
      const p = priceUpgrade({ deviceName: device.name, variantLabel: label, priceCents: sku.priceCents, financing: true, downPaymentCents: down, tradeInCreditCents: trade.creditCents, protection: false });
      return {
        sku: sku.sku,
        devicePrice: sku.priceCents,
        downPayment: Math.min(down, sku.priceCents - p.creditCents),
        tradeInCredit: p.creditCents,
        financedAmount: p.financedCents,
        months: FINANCE_MONTHS,
        aprPercent: 0,
        monthlyPayment: p.monthlyDeviceCents,
        dueToday: p.dueTodayCents,
      };
    }),
};

export const upgradeMutations = {
  placeUpgradeOrder: (_: unknown, { input }: { input: unknown }, ctx: GraphQLContext) =>
    asResult(['Order', 'PaymentDeclinedError', 'QuoteExpiredError', 'ValidationError', 'NotEligibleError', 'OutOfStockError', 'ServiceUnavailableError'], async () => {
      const customer = requireCustomer(ctx);
      const parsed = parse(upgradeOrder, input);
      if (!parsed.ok) return parsed.error;
      const i = parsed.data;

      const existing = await ctx.db.order.findUnique({ where: { customerId_idempotencyKey: { customerId: customer.id, idempotencyKey: i.idempotencyKey } } });
      if (existing) return as('Order', await syncOrder(ctx, existing));

      const elig = await eligibility(ctx);
      if (!elig.eligible) throw reject('NOT_ELIGIBLE', elig.reason!);
      const pm = await ctx.db.paymentMethod.findFirst({ where: { id: i.paymentMethodId, customerId: customer.id } });
      if (!pm) throw reject('VALIDATION', 'Choose one of your saved cards.', { field: 'paymentMethodId' });
      if (i.delivery.method === 'PICKUP' && !STORES.some((s) => s.id === i.delivery.storeId)) throw reject('VALIDATION', 'Choose a store.', { field: 'delivery.storeId' });
      const newPlan = i.planId ? await ctx.loaders.plan.load(i.planId) : null;
      if (i.planId && (!newPlan || newPlan.trialDays)) throw reject('VALIDATION', 'Choose a monthly plan.', { field: 'planId' });

      const { sku, device, label } = await variantInfo(ctx, i.sku);
      if (sku.stock <= 0) throw reject('OUT_OF_STOCK', 'That phone is out of stock in this colour and size.', { sku: sku.sku });
      if (i.financing && i.downPaymentCents > sku.priceCents) throw reject('VALIDATION', 'The down payment cannot be more than the phone costs.', { field: 'downPaymentCents' });
      const trade = await tradeInCredit(ctx, i.tradeInQuoteId);
      const price = priceUpgrade({
        deviceName: device.name,
        variantLabel: label,
        priceCents: sku.priceCents,
        financing: i.financing,
        downPaymentCents: i.downPaymentCents,
        tradeInCreditCents: trade.creditCents,
        tradeInLabel: trade.label,
        protection: i.protection,
        newPlan: newPlan && newPlan.id !== elig.subscriptionId ? newPlan : null,
      });

      // Saga: reserve stock → charge → record. Each step is idempotent; failures undo earlier steps.
      try {
        await ctx.adapters.inventory.reserve(sku.sku, `reserve:${customer.id}:${i.idempotencyKey}`);
      } catch (e) {
        if (e instanceof DomainRejection && e.code === 'OUT_OF_STOCK') throw reject('OUT_OF_STOCK', e.message, { sku: sku.sku });
        throw e;
      }
      let chargeId: string | null = null;
      try {
        if (price.dueTodayCents > 0)
          chargeId = (await ctx.adapters.payments.charge({ token: pm.token, amountCents: price.dueTodayCents, description: `Upgrade: ${device.name}`, idempotencyKey: `upgrade:${customer.id}:${i.idempotencyKey}` })).id;
      } catch (e) {
        await ctx.adapters.inventory.release(sku.sku).catch(() => null);
        throw e;
      }

      const account = await ctx.db.account.findUniqueOrThrow({ where: { customerId: customer.id } });
      const number = await newOrderNumber(ctx);
      const details: OrderDetails = {
        sku: sku.sku,
        deviceId: device.id,
        financing: i.financing,
        financedCents: price.financedCents,
        months: i.financing ? FINANCE_MONTHS : 0,
        monthlyDeviceCents: price.monthlyDeviceCents,
        tradeIn: trade.quote ? { modelId: trade.quote.modelId, condition: trade.quote.condition, creditCents: trade.quote.creditCents } : null,
        protection: i.protection,
        planId: newPlan?.id ?? null,
        subscriptionId: elig.subscriptionId!,
        storeId: i.delivery.method === 'PICKUP' ? i.delivery.storeId! : undefined,
      };
      let order;
      try {
        order = await ctx.db.$transaction(async (tx) => {
          const payment = chargeId
            ? await tx.payment.create({ data: { customerId: customer.id, paymentMethodId: pm.id, amountCents: price.dueTodayCents, status: 'SUCCEEDED', providerChargeId: chargeId, description: `Order ${number}` } })
            : null;
          if (payment)
            await tx.transaction.create({ data: { accountId: account.id, kind: 'DEVICE', amountCents: price.dueTodayCents, description: `${device.name} (${label})`, method: `${pm.brand} •••• ${pm.last4}`, paymentId: payment.id } });
          if (newPlan && elig.subscriptionId) await tx.subscription.update({ where: { id: elig.subscriptionId }, data: { pendingPlanId: newPlan.id } });
          return tx.order.create({
            data: {
              number,
              customerId: customer.id,
              type: 'UPGRADE',
              status: 'PROCESSING',
              lines: price.lines as object[],
              dueTodayCents: price.dueTodayCents,
              monthlyCents: price.monthlyCents,
              taxCents: price.taxCents,
              discountCents: price.discountCents,
              idempotencyKey: i.idempotencyKey,
              paymentId: payment?.id,
              delivery: i.delivery.method === 'SHIP' ? { method: 'SHIP', address: i.delivery.address } : { method: 'PICKUP', storeId: i.delivery.storeId },
              details: details as object,
              events: { create: [{ status: 'PLACED', note: 'Order placed', at: new Date() }, { status: 'PROCESSING', note: 'Preparing your phone', at: new Date(Date.now() + 1) }] },
            },
          });
        });
      } catch (err) {
        if (chargeId) await ctx.adapters.payments.refund({ chargeId, idempotencyKey: `refund:upgrade:${customer.id}:${i.idempotencyKey}` }).catch(() => null);
        await ctx.adapters.inventory.release(sku.sku).catch(() => null);
        throw err;
      }

      try {
        const s = await ctx.adapters.inventory.createShipment(details.storeId ? 'PICKUP' : 'DEVICE', `ship:${order.id}`);
        order = await ctx.db.order.update({ where: { id: order.id }, data: { shipmentId: s.shipmentId } });
      } catch (err) {
        if (!(err instanceof ServiceError)) throw err; // syncOrder retries with the same key
      }
      await notify(ctx, customer, { title: 'Upgrade order confirmed', body: `Order ${order.number}: your ${device.name} is being prepared.`, template: 'upgrade_placed' });
      ctx.log.info({ event: 'upgrade_placed', orderId: order.id, sku: sku.sku, financing: i.financing }, 'upgrade order placed');
      return as('Order', order);
    }),

  cancelOrder: async (_: unknown, { orderId }: { orderId: string }, ctx: GraphQLContext) => {
    const customer = requireCustomer(ctx);
    let order = await ctx.db.order.findFirst({ where: { id: orderId, customerId: customer.id } });
    if (!order) throw notFound('Order');
    order = await syncOrder(ctx, order);
    if (order.type === 'ADD_ON' || isTerminalOrder(order.status) || !['PLACED', 'PROCESSING'].includes(order.status))
      throw gqlError('CONFLICT', 'This order can no longer be cancelled.', { status: order.status });

    const payment = order.paymentId ? await ctx.db.payment.findUnique({ where: { id: order.paymentId } }) : null;
    if (payment && payment.status === 'SUCCEEDED') {
      await orThrow(() => ctx.adapters.payments.refund({ chargeId: payment.providerChargeId, idempotencyKey: `refund:${order!.id}` }));
    }
    const details = order.details as OrderDetails;
    const account = await ctx.db.account.findUniqueOrThrow({ where: { customerId: customer.id } });
    const won = await ctx.db.order.updateMany({ where: { id: order.id, status: order.status }, data: { status: 'CANCELLED' } });
    if (won.count === 1) {
      await ctx.db.$transaction([
        ctx.db.orderEvent.create({ data: { orderId: order.id, status: 'CANCELLED', note: payment ? 'Cancelled and refunded' : 'Cancelled', at: new Date() } }),
        ...(payment
          ? [
              ctx.db.payment.update({ where: { id: payment.id }, data: { status: 'REFUNDED', refundedCents: payment.amountCents } }),
              ctx.db.transaction.create({ data: { accountId: account.id, kind: 'REFUND', amountCents: -payment.amountCents, description: `Refund for order ${order.number}`, method: 'Original card', paymentId: payment.id } }),
            ]
          : []),
        ...(order.type === 'ACTIVATION' && details.subscriptionId
          ? [ctx.db.subscription.updateMany({ where: { id: details.subscriptionId, status: 'PENDING_ACTIVATION' }, data: { status: 'CANCELLED' } })]
          : []),
        ...(order.type === 'UPGRADE' && details.subscriptionId ? [ctx.db.subscription.updateMany({ where: { id: details.subscriptionId }, data: { pendingPlanId: null } })] : []),
      ]);
      if (order.type === 'UPGRADE' && details.sku) await ctx.adapters.inventory.release(details.sku).catch(() => null);
      ctx.pubsub.publish('order:changed', order.id, { at: Date.now() });
    }
    return ctx.db.order.findUniqueOrThrow({ where: { id: order.id } });
  },
};
