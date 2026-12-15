/** Resolver unit tests with a fake context: no database, no services. */
import { describe, expect, it, vi } from 'vitest';
import { createLoaders } from '../../src/graphql/loaders';
import { addOnBlocker } from '../../src/graphql/resolvers/account';
import { catalogQueries } from '../../src/graphql/resolvers/catalog';
import { typeResolvers, quoteNextStep } from '../../src/graphql/resolvers/types';

const fakeCtx = (over: Record<string, unknown> = {}) => ({ customer: null, ...over }) as never;

describe('addOnBlocker', () => {
  const plan = { trialDays: null, hotspotGb: 10, dataGb: 40 };
  it('blocks add-ons when suspended, on the trial, or when the plan already covers it', () => {
    expect(addOnBlocker({ kind: 'DATA' }, plan, true)).toMatch(/suspended/);
    expect(addOnBlocker({ kind: 'ROAM' }, { ...plan, trialDays: 30 }, false)).toMatch(/trial/);
    expect(addOnBlocker({ kind: 'DATA' }, { ...plan, dataGb: null }, false)).toMatch(/unlimited/);
    expect(addOnBlocker({ kind: 'HOTSPOT' }, { ...plan, hotspotGb: 50 }, false)).toMatch(/50 GB/);
    expect(addOnBlocker({ kind: 'INTL' }, plan, false)).toBeNull();
  });
});

describe('quoteNextStep', () => {
  const q = (o: object) => ({ status: 'OPEN', customerId: 'c', simOption: null, iccid: null, shippingAddress: null, paymentMethodId: null, ...o }) as never;
  it('walks the checkout steps in order', () => {
    expect(quoteNextStep(q({ customerId: null }))).toBe('SIGN_IN');
    expect(quoteNextStep(q({}))).toBe('SIM');
    expect(quoteNextStep(q({ simOption: 'HAVE_SIM' }))).toBe('SIM');
    expect(quoteNextStep(q({ simOption: 'SHIP' }))).toBe('SHIPPING');
    expect(quoteNextStep(q({ simOption: 'ESIM' }))).toBe('PAYMENT');
    expect(quoteNextStep(q({ simOption: 'ESIM', paymentMethodId: 'pm' }))).toBe('REVIEW');
  });
});

describe('Query.checkSim', () => {
  it('rejects a bad check digit without touching the database', async () => {
    const db = { simCard: { findUnique: vi.fn() } };
    const r = await catalogQueries.checkSim({}, { iccid: '89999000000000000016' }, fakeCtx({ db }));
    expect(r).toMatchObject({ valid: false });
    expect(db.simCard.findUnique).not.toHaveBeenCalled();
  });

  it('reports a SIM assigned to someone else as unavailable', async () => {
    const db = { simCard: { findUnique: vi.fn(async () => ({ status: 'ACTIVE', customerId: 'someone' })) } };
    const r = await catalogQueries.checkSim({}, { iccid: '89999000000000000015' }, fakeCtx({ db, customer: { id: 'me' } }));
    expect(r).toMatchObject({ valid: true, available: false });
  });
});

describe('Money and usage field resolvers', () => {
  it('formats money from cents', () => {
    expect(typeResolvers.Money.formatted(123456)).toBe('$1,234.56');
    expect(typeResolvers.Money.formatted(-1250)).toBe('-$12.50');
    expect(typeResolvers.Money.amount(3500)).toBe(35);
  });

  it('adds data add-ons to the allowance and reports percent used', async () => {
    const plans = [{ id: 'breeze', dataGb: 40, minutes: null, texts: null, hotspotGb: 10 }];
    const db = {
      plan: { findMany: vi.fn(async () => plans) },
      addOn: { findMany: vi.fn(async () => [{ id: 'data-5', kind: 'DATA', amount: 5 }]) },
      subscriptionAddOn: { findMany: vi.fn(async () => [{ subscriptionId: 's1', addOnId: 'data-5' }]) },
      usageRecord: { aggregate: vi.fn(async () => ({ _sum: { dataMb: 9216, minutes: 120, texts: 50, hotspotMb: 0 } })) },
    };
    const ctx = { db, loaders: createLoaders(db as never, () => ({}) as never) };
    const usage = await typeResolvers.Subscription.usage({ id: 's1', planId: 'breeze', cycleStart: new Date() } as never, {}, ctx as never);
    expect(usage.data).toEqual({ used: 9, allowance: 45, unit: 'GB', percentUsed: 20 });
    expect(usage.minutes.allowance).toBeNull();
  });
});

describe('DataLoader batching (no N+1)', () => {
  it('loads many plans with one query', async () => {
    const db = { plan: { findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.map((id) => ({ id }))) } };
    const loaders = createLoaders(db as never, () => ({}) as never);
    const plans = await Promise.all(['a', 'b', 'c', 'a'].map((id) => loaders.plan.load(id)));
    expect(plans.map((p) => p?.id)).toEqual(['a', 'b', 'c', 'a']);
    expect(db.plan.findMany).toHaveBeenCalledTimes(1);
  });

  it('turns every Device.variants in a query into one inventory call', async () => {
    const getSkus = vi.fn(async (ids: readonly string[]) => ids.map((deviceId) => ({ sku: `${deviceId}-1`, deviceId })));
    const loaders = createLoaders({} as never, () => ({ inventory: { getSkus } }) as never);
    const ctx = { loaders };
    await Promise.all(['d1', 'd2', 'd3'].map((id) => typeResolvers.Device.variants({ id } as never, {}, ctx as never)));
    expect(getSkus).toHaveBeenCalledTimes(1);
    expect(getSkus).toHaveBeenCalledWith(['d1', 'd2', 'd3']);
  });
});
