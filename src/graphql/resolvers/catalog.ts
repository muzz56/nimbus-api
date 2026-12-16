import { AREA_CODES, DEMO_USERS, LANDLINE_PROVIDERS, MOBILE_PROVIDERS, STORES } from '../../domain/fixtures';
import { promoBlocker, type SimChoice } from '../../domain/pricing';
import { freePhoneNumbers } from '../../domain/sync';
import { gqlError } from '../../errors';
import { luhnValid } from '../../services/kit';
import { TEST_CARDS } from '../../services/payments';
import type { GraphQLContext } from '../context';
import { orThrow } from '../results';
import { iccid as iccidSchema, phoneNumber } from '../validation';
import { getConfig } from '../../config';

export const catalogQueries = {
  plans: (_: unknown, __: unknown, ctx: GraphQLContext) => ctx.db.plan.findMany({ where: { active: true }, orderBy: { sortOrder: 'asc' } }),
  plan: (_: unknown, { id }: { id: string }, ctx: GraphQLContext) => ctx.loaders.plan.load(id),
  addOns: (_: unknown, __: unknown, ctx: GraphQLContext) => ctx.db.addOn.findMany({ orderBy: { sortOrder: 'asc' } }),
  devices: (_: unknown, { maker }: { maker?: string }, ctx: GraphQLContext) =>
    ctx.db.device.findMany({ where: maker ? { maker } : {}, orderBy: { sortOrder: 'asc' } }),
  device: (_: unknown, { id }: { id: string }, ctx: GraphQLContext) => ctx.loaders.device.load(id),
  tradeInModels: (_: unknown, __: unknown, ctx: GraphQLContext) => ctx.db.tradeInModel.findMany({ orderBy: { name: 'asc' } }),
  stores: () => STORES,
  mobileProviders: () => MOBILE_PROVIDERS,
  landlineProviders: () => LANDLINE_PROVIDERS,
  demoUsers: () => (getConfig().demoMode ? DEMO_USERS.map(({ email, name, description }) => ({ email, name, description })) : []),
  testCards: () => Object.entries(TEST_CARDS).map(([number, c]) => ({ number, label: c.label })),

  checkDevice: (_: unknown, { imei }: { imei: string }, ctx: GraphQLContext) => {
    const digits = imei.replace(/\D/g, '');
    if (!/^\d{15}$/.test(digits) || !luhnValid(digits)) throw gqlError('BAD_USER_INPUT', 'IMEIs are 15 digits. Dial *#06# to see yours.', { field: 'imei' });
    return orThrow(async () => {
      const r = await ctx.adapters.inventory.checkImei(digits);
      return { imei: r.imei, model: r.model, compatible: r.compatible, esimCapable: r.esim, reason: r.reason };
    });
  },

  checkSim: async (_: unknown, { iccid }: { iccid: string }, ctx: GraphQLContext) => {
    const parsed = iccidSchema.safeParse(iccid);
    const digits = iccid.replace(/\D/g, '');
    if (!parsed.success) return { iccid: digits, valid: false, available: false, message: parsed.error.issues[0].message };
    if (!luhnValid(parsed.data)) return { iccid: digits, valid: false, available: false, message: 'Check the SIM number: one of the digits looks wrong.' };
    const card = await ctx.db.simCard.findUnique({ where: { iccid: parsed.data } });
    const mine = card?.customerId && card.customerId === ctx.customer?.id;
    const available = !card || card.status === 'AVAILABLE' || !!mine;
    return { iccid: parsed.data, valid: true, available, message: available ? null : 'This SIM is already in use on another account.' };
  },

  checkPromo: async (_: unknown, { code, quoteId }: { code: string; quoteId?: string }, ctx: GraphQLContext) => {
    const normalized = code.trim().toUpperCase();
    const promo = await ctx.db.promo.findUnique({ where: { code: normalized } });
    if (!promo) return { code: normalized, valid: false, label: null, reason: 'That code is not valid. Try WELCOME10, HALFOFF, FREESIM or VOUCHER25.' };
    if (quoteId) {
      const q = await ctx.db.quote.findUnique({ where: { id: quoteId } });
      if (q && (!q.customerId || q.customerId === ctx.customer?.id)) {
        const plan = (await ctx.loaders.plan.load(q.planId))!;
        const reason = promoBlocker(promo, plan, (q.simOption as SimChoice) ?? null);
        if (reason) return { code: normalized, valid: false, label: promo.label, reason };
      }
    }
    return { code: normalized, valid: true, label: promo.label, reason: null };
  },

  availableNumbers: async (_: unknown, { areaCode }: { areaCode: string }, ctx: GraphQLContext) => {
    const ac = AREA_CODES.includes(areaCode) ? areaCode : AREA_CODES[0];
    // Four free numbers, from other area codes if this one is full.
    return freePhoneNumbers(ctx, ac, 4);
  },

  demoSims: async (_: unknown, { first }: { first?: number }, ctx: GraphQLContext) => {
    const cards = await ctx.db.simCard.findMany({
      where: { status: 'AVAILABLE', iccid: { startsWith: '89999' } },
      orderBy: { iccid: 'asc' },
      take: Math.min(Math.max(first ?? 5, 1), 20),
      select: { iccid: true },
    });
    return cards.map((c) => c.iccid);
  },

  portEligibility: async (_: unknown, args: { phoneNumber: string; kind: string }, ctx: GraphQLContext) => {
    const parsed = phoneNumber.safeParse(args.phoneNumber);
    if (!parsed.success) return { phoneNumber: args.phoneNumber, eligible: false, reason: parsed.error.issues[0].message };
    const already = await ctx.db.subscription.findFirst({ where: { phoneNumber: parsed.data, status: { in: ['ACTIVE', 'SUSPENDED'] } } });
    if (already) return { phoneNumber: parsed.data, eligible: false, reason: 'This number is already with Nimbus.' };
    const r = await orThrow(() => ctx.adapters.porting.checkEligibility(parsed.data, args.kind));
    return { phoneNumber: parsed.data, ...r };
  },
};
