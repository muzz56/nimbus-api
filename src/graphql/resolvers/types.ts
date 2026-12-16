/** Field resolvers for object types. Relations go through per-request DataLoaders. */
import type { Account, Customer, Device, EsimProfile, Order, PaymentMethod, PortRequest, Quote, Subscription } from '@prisma/client';
import { GraphQLScalarType, Kind } from 'graphql';
import { getConfig } from '../../config';
import { displayEmail } from '../../domain/demo';
import { FINANCE_MONTHS, STORES } from '../../domain/fixtures';
import { formatMoney, monthlyDevicePayment, priceActivation, storageLabel, type ActivationDevice, type Line, type SimChoice } from '../../domain/pricing';
import { isTerminalOrder, syncOrder, type OrderDetails } from '../../domain/sync';
import type { GraphQLContext } from '../context';
import { orThrow } from '../results';
import { SERVICE_NAMES } from '../../services';

const DAY = 24 * 60 * 60 * 1000;
const CYCLE_DAYS = 30;

const DateTime = new GraphQLScalarType({
  name: 'DateTime',
  description: 'ISO-8601 timestamp, e.g. 2026-12-15T18:30:00.000Z',
  serialize: (v) => (v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString()),
  parseValue: (v) => new Date(String(v)),
  parseLiteral: (ast) => (ast.kind === Kind.STRING ? new Date(ast.value) : null),
});

const JSONScalar = new GraphQLScalarType({
  name: 'JSON',
  description: 'Arbitrary JSON value',
  serialize: (v) => v,
  parseValue: (v) => v,
});

const resolveType = (obj: { __typename?: string }) => obj.__typename ?? null;

const lineItem = (l: Line) => ({ ...l, detail: l.detail ?? null, monthly: !!l.monthly });

type DeviceColorRow = { id: string; name: string; hex: string; aliases?: string[] };

/** A phone SKU with its catalogue entry: name, colour and storage label. */
async function skuView(ctx: GraphQLContext, skuId: string) {
  const sku = await ctx.adapters.inventory.getSku(skuId);
  const device = (await ctx.loaders.device.load(sku.deviceId))!;
  const color = (device.colors as DeviceColorRow[]).find((c) => c.id === sku.colorId) ?? null;
  return { sku, device, color, label: `${color?.name ?? sku.colorId}, ${storageLabel(sku.storageGb)}` };
}

/** The phone on an activation quote, priced from the inventory service. */
async function quoteDevice(ctx: GraphQLContext, q: Quote) {
  if (!q.deviceSku) return null;
  const v = await skuView(ctx, q.deviceSku);
  const device: ActivationDevice & { sku: string; deviceId: string } = {
    sku: v.sku.sku,
    deviceId: v.device.id,
    name: v.device.name,
    variantLabel: v.label,
    priceCents: v.sku.priceCents,
    financing: q.deviceFinancing,
  };
  return { ...device, view: v };
}

export async function quotePricing(ctx: GraphQLContext, q: Quote) {
  const plan = (await ctx.loaders.plan.load(q.planId))!;
  const promo = q.promoCode ? await ctx.db.promo.findUnique({ where: { code: q.promoCode } }) : null;
  const device = await quoteDevice(ctx, q);
  return { plan, promo, device, breakdown: priceActivation(plan, (q.simOption as SimChoice) ?? null, promo, device) };
}

export function quoteNextStep(q: Quote) {
  if (q.status === 'SUBMITTED') return 'SUBMITTED';
  if (!q.customerId) return 'SIGN_IN';
  if (!q.simOption || (q.simOption === 'HAVE_SIM' && !q.iccid)) return 'SIM';
  if ((q.simOption === 'SHIP' || q.deviceSku) && !q.shippingAddress) return 'SHIPPING';
  if (!q.paymentMethodId) return 'PAYMENT';
  return 'REVIEW';
}

function cycleEnd(s: Subscription) {
  return new Date(s.cycleStart.getTime() + CYCLE_DAYS * DAY);
}

const meter = (used: number, allowance: number | null, unit: string) => ({
  used: Math.round(used * 100) / 100,
  allowance,
  unit,
  percentUsed: allowance ? Math.min(100, Math.round((used / allowance) * 1000) / 10) : allowance === 0 ? 100 : null,
});

export const typeResolvers = {
  DateTime,
  JSON: JSONScalar,

  UserError: { __resolveType: resolveType },
  VerifySignInResult: { __resolveType: resolveType },
  PaymentMethodResult: { __resolveType: resolveType },
  PaymentResult: { __resolveType: resolveType },
  EsimResult: { __resolveType: resolveType },
  QuoteResult: { __resolveType: resolveType },
  OrderResult: { __resolveType: resolveType },
  TradeInQuoteResult: { __resolveType: resolveType },
  PortRequestResult: { __resolveType: resolveType },
  VoucherResult: { __resolveType: resolveType },
  AccountPromoResult: { __resolveType: resolveType },

  Money: {
    cents: (c: number) => c,
    amount: (c: number) => c / 100,
    formatted: (c: number) => formatMoney(c),
    currency: () => 'USD',
  },

  LineItem: { amount: (l: Line) => l.amountCents },

  Plan: {
    price: (p: { priceCents: number }) => p.priceCents,
    isTrial: (p: { trialDays: number | null }) => !!p.trialDays,
  },
  AddOn: { price: (a: { priceCents: number }) => a.priceCents },

  DeviceColor: { legacyIds: (c: DeviceColorRow) => c.aliases ?? [] },

  Device: {
    colors: (d: Device) => d.colors,
    variants: (d: Device, _: unknown, ctx: GraphQLContext) => orThrow(() => ctx.loaders.skusByDevice.load(d.id)),
    fromPrice: async (d: Device, _: unknown, ctx: GraphQLContext) => {
      const skus = await orThrow(() => ctx.loaders.skusByDevice.load(d.id));
      return skus.length ? Math.min(...skus.map((s) => s.priceCents)) : null;
    },
  },
  DeviceVariant: {
    price: (s: { priceCents: number }) => s.priceCents,
    inStock: (s: { stock: number }) => s.stock > 0,
    storageLabel: (s: { storageGb: number }) => storageLabel(s.storageGb),
  },

  Customer: {
    email: (c: Customer) => displayEmail(c),
    sandboxExpiresAt: (c: Customer) => c.expiresAt,
    account: (c: Customer, _: unknown, ctx: GraphQLContext) => ctx.db.account.findUnique({ where: { customerId: c.id } }),
    paymentMethods: (c: Customer, _: unknown, ctx: GraphQLContext) =>
      ctx.db.paymentMethod.findMany({ where: { customerId: c.id }, orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }] }),
    orders: async (c: Customer, args: { first: number; after?: string; type?: Order['type'] }, ctx: GraphQLContext) => {
      const take = Math.min(Math.max(args.first ?? 20, 1), 50);
      const rows = await ctx.db.order.findMany({
        where: { customerId: c.id, ...(args.type ? { type: args.type } : {}) },
        orderBy: [{ placedAt: 'desc' }, { id: 'desc' }],
        take: take + 1,
        ...(args.after ? { cursor: { id: args.after }, skip: 1 } : {}),
      });
      const page = await Promise.all(rows.slice(0, take).map((o) => syncOrder(ctx, o)));
      return {
        edges: page.map((node) => ({ cursor: node.id, node })),
        pageInfo: { hasNextPage: rows.length > take, endCursor: page.at(-1)?.id ?? null },
      };
    },
    portRequests: (c: Customer, _: unknown, ctx: GraphQLContext) => ctx.db.portRequest.findMany({ where: { customerId: c.id }, orderBy: { createdAt: 'desc' } }),
    esimProfiles: (c: Customer, _: unknown, ctx: GraphQLContext) => ctx.db.esimProfile.findMany({ where: { customerId: c.id }, orderBy: { createdAt: 'desc' } }),
    notifications: (c: Customer, args: { unreadOnly: boolean; first: number }, ctx: GraphQLContext) =>
      ctx.db.notification.findMany({
        where: { customerId: c.id, ...(args.unreadOnly ? { readAt: null } : {}) },
        orderBy: { createdAt: 'desc' },
        take: Math.min(args.first ?? 20, 100),
      }),
    unreadNotificationCount: (c: Customer, _: unknown, ctx: GraphQLContext) => ctx.db.notification.count({ where: { customerId: c.id, readAt: null } }),
    referral: async (c: Customer, _: unknown, ctx: GraphQLContext) => {
      const referrals = await ctx.db.referral.findMany({ where: { referrerId: c.id }, orderBy: { createdAt: 'desc' } });
      const rewarded = referrals.filter((r) => r.status === 'REWARDED').length;
      return {
        code: c.referralCode,
        shareUrl: `https://muzz56.github.io/activate-demo/?ref=${encodeURIComponent(c.referralCode)}`,
        invited: referrals.length,
        joined: referrals.filter((r) => r.status !== 'INVITED').length,
        creditEarned: rewarded * 2500,
        referrals: referrals.map((r) => ({ ...r, email: r.refereeEmail })),
      };
    },
    openQuote: (c: Customer, _: unknown, ctx: GraphQLContext) =>
      ctx.db.quote.findFirst({ where: { customerId: c.id, status: 'OPEN', expiresAt: { gt: new Date() } }, orderBy: { updatedAt: 'desc' } }),
    demoFaults: (c: Customer) => {
      const faults = (c.demoFaults ?? {}) as Record<string, string>;
      return SERVICE_NAMES.filter((s) => faults[s] && faults[s] !== 'NONE').map((s) => ({ service: s.toUpperCase(), mode: faults[s] }));
    },
  },

  Account: {
    balance: (a: Account) => a.balanceCents,
    appliedPromos: async (a: Account, _: unknown, ctx: GraphQLContext) => {
      const rows = await ctx.db.accountPromo.findMany({ where: { accountId: a.id }, orderBy: { createdAt: 'desc' } });
      const promos = await ctx.db.promo.findMany({ where: { code: { in: rows.map((r) => r.code) } } });
      return rows.map((r) => ({ code: r.code, label: promos.find((p) => p.code === r.code)?.label ?? r.code, credit: r.creditCents, appliedAt: r.createdAt }));
    },
    subscriptions: (a: Account, _: unknown, ctx: GraphQLContext) => ctx.loaders.subscriptionsByAccount.load(a.id),
    transactions: async (a: Account, args: { first: number; after?: string }, ctx: GraphQLContext) => {
      const take = Math.min(Math.max(args.first ?? 20, 1), 100);
      const rows = await ctx.db.transaction.findMany({
        where: { accountId: a.id },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: take + 1,
        ...(args.after ? { cursor: { id: args.after }, skip: 1 } : {}),
      });
      const page = rows.slice(0, take);
      return { edges: page.map((node) => ({ cursor: node.id, node })), pageInfo: { hasNextPage: rows.length > take, endCursor: page.at(-1)?.id ?? null } };
    },
  },

  Transaction: { amount: (t: { amountCents: number }) => t.amountCents },

  AppliedPromo: { credit: (p: { credit: number }) => p.credit },

  Subscription: {
    device: async (s: Subscription, _: unknown, ctx: GraphQLContext) => {
      if (!s.deviceSku) return null;
      const v = await skuView(ctx, s.deviceSku).catch(() => null); // best-effort: the line still resolves
      if (!v) return null;
      return { sku: v.sku.sku, device: v.device, color: v.color, storageGb: v.sku.storageGb, since: s.deviceSince, financing: lineFinancing(s) };
    },
    plan: (s: Subscription, _: unknown, ctx: GraphQLContext) => ctx.loaders.plan.load(s.planId),
    pendingPlan: (s: Subscription, _: unknown, ctx: GraphQLContext) => (s.pendingPlanId ? ctx.loaders.plan.load(s.pendingPlanId) : null),
    cycleEnd,
    daysLeftInCycle: (s: Subscription) => Math.max(0, Math.ceil((cycleEnd(s).getTime() - Date.now()) / DAY)),
    addOns: (s: Subscription, _: unknown, ctx: GraphQLContext) => ctx.loaders.addOnsBySubscription.load(s.id),
    usage: async (s: Subscription, _: unknown, ctx: GraphQLContext) => {
      const [plan, owned, agg] = await Promise.all([
        ctx.loaders.plan.load(s.planId),
        ctx.loaders.addOnsBySubscription.load(s.id),
        ctx.db.usageRecord.aggregate({ where: { subscriptionId: s.id, date: { gte: s.cycleStart } }, _sum: { dataMb: true, minutes: true, texts: true, hotspotMb: true } }),
      ]);
      const addOns = await Promise.all(owned.map((o) => ctx.loaders.addOn.load(o.addOnId)));
      const extra = (kind: string) => addOns.filter((a) => a?.kind === kind).reduce((n, a) => n + (a?.amount ?? 0), 0);
      return {
        data: meter((agg._sum.dataMb ?? 0) / 1024, plan!.dataGb === null ? null : plan!.dataGb + extra('DATA'), 'GB'),
        minutes: meter(agg._sum.minutes ?? 0, plan!.minutes, 'min'),
        texts: meter(agg._sum.texts ?? 0, plan!.texts, 'texts'),
        hotspot: meter((agg._sum.hotspotMb ?? 0) / 1024, plan!.hotspotGb + extra('HOTSPOT'), 'GB'),
      };
    },
    usageHistory: async (s: Subscription, args: { days: number }, ctx: GraphQLContext) => {
      const n = Math.min(Math.max(args.days ?? 30, 1), 90);
      const rows = await ctx.db.usageRecord.findMany({
        where: { subscriptionId: s.id, date: { gte: new Date(Date.now() - n * DAY) } },
        orderBy: { date: 'asc' },
      });
      return rows.map((r) => ({ date: r.date.toISOString().slice(0, 10), dataGb: Math.round((r.dataMb / 1024) * 100) / 100, minutes: r.minutes, texts: r.texts }));
    },
  },

  OwnedAddOn: { addOn: (o: { addOnId: string }, _: unknown, ctx: GraphQLContext) => ctx.loaders.addOn.load(o.addOnId) },

  PaymentMethod: {},
  Payment: {
    amount: (p: { amountCents: number }) => p.amountCents,
    refunded: (p: { refundedCents: number }) => p.refundedCents,
    paymentMethod: (p: { paymentMethodId: string | null }, _: unknown, ctx: GraphQLContext) => (p.paymentMethodId ? ctx.loaders.paymentMethod.load(p.paymentMethodId) : null),
  },

  EsimProfile: {
    isTerminal: (e: EsimProfile) => e.status === 'INSTALLED' || e.status === 'FAILED',
    progress: (e: EsimProfile) => ({ REQUESTED: 10, DOWNLOADING: 55, INSTALLED: 100, FAILED: 100 })[e.status],
  },

  PortRequest: {
    isTerminal: (p: PortRequest) => p.status === 'COMPLETED' || p.status === 'REJECTED',
  },

  LineDevice: { storageLabel: (d: { storageGb: number }) => storageLabel(d.storageGb) },
  DeviceFinancing: {},

  Quote: {
    device: async (q: Quote, _: unknown, ctx: GraphQLContext) => {
      const d = await orThrow(() => quoteDevice(ctx, q));
      if (!d) return null;
      return {
        sku: d.sku,
        device: d.view.device,
        color: d.view.color,
        storageGb: d.view.sku.storageGb,
        storageLabel: storageLabel(d.view.sku.storageGb),
        price: d.priceCents,
        financing: d.financing,
        monthlyPayment: d.financing ? monthlyDevicePayment(d.priceCents) : null,
        months: d.financing ? FINANCE_MONTHS : null,
      };
    },
    plan: (q: Quote, _: unknown, ctx: GraphQLContext) => ctx.loaders.plan.load(q.planId),
    paymentMethod: async (q: Quote, _: unknown, ctx: GraphQLContext) => (q.paymentMethodId ? ctx.loaders.paymentMethod.load(q.paymentMethodId) : null),
    promoLabel: async (q: Quote, _: unknown, ctx: GraphQLContext) => (q.promoCode ? (await ctx.db.promo.findUnique({ where: { code: q.promoCode } }))?.label ?? null : null),
    pricing: async (q: Quote, _: unknown, ctx: GraphQLContext) => {
      const { breakdown: b } = await orThrow(() => quotePricing(ctx, q));
      return {
        lines: b.lines.map(lineItem),
        subtotal: b.subtotalCents,
        discount: b.discountCents,
        tax: b.taxCents,
        dueToday: b.dueTodayCents,
        monthly: b.monthlyCents,
        balanceCredit: b.balanceCreditCents,
      };
    },
    nextStep: quoteNextStep,
    status: (q: Quote) => (q.status === 'OPEN' && q.expiresAt < new Date() ? 'EXPIRED' : q.status),
    secondsUntilExpiry: (q: Quote) => (q.status === 'OPEN' ? Math.max(0, Math.floor((q.expiresAt.getTime() - Date.now()) / 1000)) : 0),
    order: async (q: Quote, _: unknown, ctx: GraphQLContext) => {
      if (!q.orderId) return null;
      const o = await ctx.db.order.findUnique({ where: { id: q.orderId } });
      return o ? syncOrder(ctx, o) : null;
    },
  },

  Order: {
    isTerminal: (o: Order) => isTerminalOrder(o.status),
    lines: (o: Order) => (o.lines as unknown as Line[]).map(lineItem),
    dueToday: (o: Order) => o.dueTodayCents,
    monthly: (o: Order) => o.monthlyCents,
    tax: (o: Order) => o.taxCents,
    discount: (o: Order) => o.discountCents,
    events: (o: Order, _: unknown, ctx: GraphQLContext) => ctx.loaders.eventsByOrder.load(o.id),
    esimProfile: (o: Order, _: unknown, ctx: GraphQLContext) => ctx.loaders.esimByOrder.load(o.id),
    payment: (o: Order, _: unknown, ctx: GraphQLContext) => (o.paymentId ? ctx.loaders.payment.load(o.paymentId) : null),
    canCancel: (o: Order) => ['PLACED', 'PROCESSING'].includes(o.status) && o.type !== 'ADD_ON',
    delivery: (o: Order) => {
      const d = o.delivery as { method: string; address?: object; storeId?: string } | null;
      if (!d) return null;
      return { method: d.method, address: d.address ?? null, store: STORES.find((s) => s.id === d.storeId) ?? null };
    },
    tracking: async (o: Order, _: unknown, ctx: GraphQLContext) => {
      if (!o.shipmentId) return null;
      try {
        const s = await ctx.adapters.inventory.getShipment(o.shipmentId);
        return { carrier: s.carrier, trackingNumber: s.trackingNumber, status: s.status };
      } catch {
        return null; // tracking is best-effort; the order itself still resolves
      }
    },
    details: (o: Order) => {
      const { subscriptionId: _s, esimAttempt: _e, ...rest } = o.details as OrderDetails;
      return rest;
    },
  },

  Notification: { read: (n: { readAt: Date | null }) => !!n.readAt },

  Health: {},
  ServiceHealth: {},
};

export const demoModeOnly = () => getConfig().demoMode;

/** Months of 0% APR payments left on a line's phone, from when it arrived. */
export function lineFinancing(s: Pick<Subscription, 'deviceMonthlyCents' | 'deviceMonths' | 'deviceSince'>) {
  if (!s.deviceMonthlyCents || !s.deviceMonths || !s.deviceSince) return null;
  const paid = Math.min(s.deviceMonths, Math.floor((Date.now() - s.deviceSince.getTime()) / (CYCLE_DAYS * DAY)));
  const monthsLeft = s.deviceMonths - paid;
  return { monthlyPayment: s.deviceMonthlyCents, monthsLeft, remaining: monthsLeft * s.deviceMonthlyCents };
}
