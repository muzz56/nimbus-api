/**
 * Seeding and "reset my demo data". The catalogue is upserted (safe to run on every deploy);
 * demo customers are rebuilt from fixtures. Everything is fictional.
 */
import { randomBytes } from 'node:crypto';
import type { Customer, Prisma } from '@prisma/client';
import type { Db } from '../db';
import {
  ADD_ONS,
  DEMO_ACCOUNT_TTL_HOURS,
  DEMO_EMAIL_DOMAIN,
  DEMO_USERS,
  DEVICES,
  PLANS,
  PROMOS,
  SANDBOX_EMAIL_DOMAIN,
  SANDBOX_TTL_MINUTES,
  SIM_POOL,
  SKU_ALIASES,
  TRADE_IN_MODELS,
  VOUCHERS,
  skuId,
  type DemoUser,
} from './fixtures';

/** Small deterministic PRNG so demo usage looks the same after every reset. */
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

const days = (n: number) => n * 24 * 60 * 60 * 1000;
const startOfDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

export async function seedCatalog(db: Db) {
  for (const [i, p] of PLANS.entries()) await db.plan.upsert({ where: { id: p.id }, create: { ...p, sortOrder: i }, update: { ...p, sortOrder: i } });
  for (const [i, a] of ADD_ONS.entries()) await db.addOn.upsert({ where: { id: a.id }, create: { ...a, sortOrder: i }, update: { ...a, sortOrder: i } });
  for (const [i, d] of DEVICES.entries()) {
    const data = { name: d.name, maker: d.maker, blurb: d.blurb, specs: d.specs, colors: d.colors, foldable: !!d.foldable, sortOrder: i };
    await db.device.upsert({ where: { id: d.id }, create: { id: d.id, ...data }, update: data });
    // Inventory service data: price and stock per colour and storage size.
    for (const c of d.colors)
      for (const s of d.storage) {
        const sku = skuId(d.id, c.id, s.gb);
        await db.svcInventorySku.upsert({
          where: { sku },
          create: { sku, deviceId: d.id, colorId: c.id, storageGb: s.gb, priceCents: s.priceCents, stock: s.stock ?? 25 },
          update: { priceCents: s.priceCents },
        });
      }
  }
  for (const t of TRADE_IN_MODELS) {
    await db.tradeInModel.upsert({ where: { id: t.id }, create: { id: t.id, name: t.name }, update: { name: t.name } });
    await db.svcTradeInPrice.upsert({ where: { modelId: t.id }, create: { modelId: t.id, valueCents: t.valueCents }, update: { valueCents: t.valueCents } });
  }
  // SKUs from before the brand-safe colour rename: the inventory service resolves them as aliases.
  await db.svcInventorySku.deleteMany({ where: { sku: { in: Object.keys(SKU_ALIASES) } } });
  for (const p of PROMOS) await db.promo.upsert({ where: { code: p.code }, create: p, update: p });
  await db.simCard.createMany({ data: SIM_POOL.map((iccid) => ({ iccid })), skipDuplicates: true });
}

/** Vouchers are single-use; the seed refreshes them so the demo codes keep working. */
export async function refreshVouchers(db: Db) {
  for (const v of VOUCHERS)
    await db.voucher.upsert({ where: { code: v.code }, create: v, update: { redeemedAt: null, redeemedBy: null, amountCents: v.amountCents, perCustomer: v.perCustomer } });
}

const accountNumber = () => `NB${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;

/** A client or an interactive transaction: everything below works inside either. */
type Tx = Db | Prisma.TransactionClient;

/** Deletes everything the customer owns, keeping the Customer row (and their sessions). */
export async function wipeCustomer(db: Tx, customerId: string) {
  await db.order.deleteMany({ where: { customerId } });
  await db.quote.deleteMany({ where: { customerId } });
  await db.portRequest.deleteMany({ where: { customerId } });
  await db.esimProfile.deleteMany({ where: { customerId } });
  await db.payment.deleteMany({ where: { customerId } });
  await db.paymentMethod.deleteMany({ where: { customerId } });
  await db.notification.deleteMany({ where: { customerId } });
  await db.referral.deleteMany({ where: { referrerId: customerId } });
  await db.simCard.updateMany({ where: { customerId }, data: { customerId: null, status: 'AVAILABLE' } });
  await db.voucher.updateMany({ where: { redeemedBy: customerId }, data: { redeemedBy: null, redeemedAt: null } });
  await db.voucherRedemption.deleteMany({ where: { customerId } });
  await db.account.deleteMany({ where: { customerId } });
  await db.customer.update({ where: { id: customerId }, data: { demoFaults: {} } });
}

export async function createEmptyAccount(db: Tx, customerId: string) {
  return db.account.create({ data: { customerId, accountNumber: accountNumber() } });
}

/** Builds a demo customer's state from fixtures. */
export async function applyDemoFixture(db: Tx, customer: Customer, u: DemoUser) {
  const now = new Date();
  const random = rng(u.email.length * 7919);
  const account = await db.account.create({
    data: { customerId: customer.id, accountNumber: accountNumber(), status: u.status, balanceCents: u.balanceCents, autopay: u.autopay, createdAt: new Date(now.getTime() - days(400)) },
  });

  let methodId: string | null = null;
  if (u.card) {
    const token = `tok_demo_${customer.id}`;
    await db.svcPaymentToken.upsert({
      where: { token },
      create: { token, brand: u.card.brand, last4: u.card.last4, expMonth: u.card.expMonth, expYear: u.card.expYear, behaviour: u.card.behaviour },
      update: {},
    });
    const pm = await db.paymentMethod.create({
      data: { customerId: customer.id, token, brand: u.card.brand, last4: u.card.last4, expMonth: u.card.expMonth, expYear: u.card.expYear, holderName: u.name, isDefault: true },
    });
    methodId = pm.id;
  }

  if (u.line) {
    const plan = PLANS.find((p) => p.id === u.line!.planId)!;
    const cycleStart = startOfDay(new Date(now.getTime() - days(12)));
    const sub = await db.subscription.create({
      data: {
        accountId: account.id,
        planId: plan.id,
        phoneNumber: u.line.phoneNumber,
        status: u.status === 'ACTIVE' ? 'ACTIVE' : 'SUSPENDED',
        cycleStart,
        activatedAt: new Date(now.getTime() - days(380)),
        simType: 'ESIM',
        createdAt: new Date(now.getTime() - days(380)),
        ...(u.line.device
          ? {
              deviceSku: u.line.device.sku,
              deviceSince: new Date(now.getTime() - days(u.line.device.daysAgo)),
              deviceMonthlyCents: u.line.device.monthlyCents ?? null,
              deviceMonths: u.line.device.months ?? null,
            }
          : {}),
      },
    });

    // 30 days of usage; heavier on weekends.
    const usage = Array.from({ length: 30 }, (_, i) => {
      const date = startOfDay(new Date(now.getTime() - days(29 - i)));
      const weekend = [0, 6].includes(date.getUTCDay()) ? 1.6 : 1;
      return {
        subscriptionId: sub.id,
        date,
        dataMb: Math.round((600 + random() * 1100) * weekend * u.line!.usageScale),
        minutes: Math.round((10 + random() * 45) * u.line!.usageScale),
        texts: Math.round((8 + random() * 40) * u.line!.usageScale),
        hotspotMb: random() > 0.75 ? Math.round(random() * 900) : 0,
      };
    });
    await db.usageRecord.createMany({ data: usage });

    const cycleEnd = new Date(cycleStart.getTime() + days(30));
    for (const addOnId of u.line.addOnIds)
      await db.subscriptionAddOn.create({ data: { subscriptionId: sub.id, addOnId, purchasedAt: new Date(now.getTime() - days(3)), expiresAt: cycleEnd, used: 1 } });

    // Ledger: three monthly renewals, an add-on and a top-up.
    const ledger: { kind: 'PLAN_CHARGE' | 'ADD_ON' | 'TOP_UP'; amountCents: number; description: string; at: number }[] = [
      { kind: 'PLAN_CHARGE', amountCents: plan.priceCents, description: `${plan.name} plan renewal`, at: 72 },
      { kind: 'PLAN_CHARGE', amountCents: plan.priceCents, description: `${plan.name} plan renewal`, at: 42 },
      { kind: 'PLAN_CHARGE', amountCents: plan.priceCents, description: `${plan.name} plan renewal`, at: 12 },
    ];
    if (u.line.addOnIds.length) ledger.push({ kind: 'ADD_ON', amountCents: 1000, description: '5 GB data top-up', at: 3 });
    if (u.status === 'ACTIVE') ledger.push({ kind: 'TOP_UP', amountCents: -2500, description: 'Added funds', at: 20 });
    for (const t of ledger) {
      const createdAt = new Date(now.getTime() - days(t.at));
      let paymentId: string | null = null;
      if (methodId && t.amountCents > 0 && u.status === 'ACTIVE') {
        const p = await db.payment.create({
          data: { customerId: customer.id, paymentMethodId: methodId, amountCents: t.amountCents, status: 'SUCCEEDED', providerChargeId: `ch_seed_${Math.round(random() * 1e9)}`, description: t.description, createdAt },
        });
        paymentId = p.id;
      }
      await db.transaction.create({
        data: { accountId: account.id, kind: t.kind, amountCents: t.amountCents, description: t.description, method: u.card ? `${u.card.brand} •••• ${u.card.last4}` : 'Balance', paymentId, createdAt },
      });
    }

    // A completed phone upgrade from earlier in the year, for order history.
    if (u.status === 'ACTIVE') {
      const placedAt = new Date(now.getTime() - days(64));
      // Order numbers are unique across every sandbox copy, so this one cannot come from the seeded PRNG.
      let number = '';
      do number = `NB-${100000 + Math.floor(Math.random() * 900000)}`;
      while (await db.order.findUnique({ where: { number }, select: { id: true } }));
      const order = await db.order.create({
        data: {
          number,
          customerId: customer.id,
          type: 'UPGRADE',
          status: 'COMPLETED',
          lines: [
            { label: 'Lumio One', detail: 'Midnight, 128 GB · 24 mo at 0% APR', amountCents: 2080, monthly: true },
            { label: 'Trade-in credit', detail: 'Vela 4 (Good)', amountCents: -11000, monthly: false },
          ],
          dueTodayCents: 2723,
          monthlyCents: 2080,
          taxCents: 2723,
          discountCents: 11000,
          idempotencyKey: `seed-${customer.id}`,
          delivery: { method: 'SHIP', address: { name: u.name, line1: '1200 Alder Street', city: 'Seattle', state: 'WA', zip: '98101' } },
          details: { sku: skuId('lumio-one', 'midnight', 128), deviceId: 'lumio-one', financing: true, months: 24, monthlyDeviceCents: 2080, subscriptionId: sub.id, tradeIn: { modelId: 'vela-4', condition: 'GOOD' } },
          placedAt,
        },
      });
      const steps = ['PLACED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'COMPLETED'] as const;
      await db.orderEvent.createMany({
        data: steps.map((status, i) => ({ orderId: order.id, status, note: status.charAt(0) + status.slice(1).toLowerCase().replace('_', ' '), at: new Date(placedAt.getTime() + days(i * 0.8)) })),
      });
    }

    await db.notification.createMany({
      data: [
        { customerId: customer.id, channel: 'IN_APP', title: 'Plan renewed', body: `Your ${plan.name} plan renewed for another 30 days.`, createdAt: cycleStart },
        ...(u.status !== 'ACTIVE'
          ? [{ customerId: customer.id, channel: 'IN_APP' as const, title: 'Payment due', body: 'Your renewal payment failed. Add funds to keep your service.', createdAt: new Date(now.getTime() - days(1)) }]
          : []),
      ],
    });
  }

  if (u.email.startsWith('alex')) {
    await db.referral.createMany({
      data: [
        { referrerId: customer.id, refereeEmail: 'river@nimbus.example', status: 'REWARDED', createdAt: new Date(now.getTime() - days(50)) },
        { referrerId: customer.id, refereeEmail: 'casey@nimbus.example', status: 'INVITED', createdAt: new Date(now.getTime() - days(6)) },
      ],
    });
  }
  return account;
}

export async function upsertDemoCustomer(db: Db, u: DemoUser) {
  return db.customer.upsert({
    where: { email: u.email },
    create: { email: u.email, name: u.name, referralCode: u.referralCode, isDemo: true },
    update: { name: u.name, isDemo: true },
  });
}

/**
 * Restores one customer: demo users get their fixture back, everyone else an empty account.
 * One transaction with a per-customer advisory lock, so two resets (a double-click, two tabs)
 * run one after the other instead of tearing each other's data apart.
 */
export async function resetCustomerData(db: Db, customer: Customer) {
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${customer.id}))`;
      await wipeCustomer(tx, customer.id);
      const fixture = fixtureFor(customer);
      if (fixture) await applyDemoFixture(tx, customer, fixture);
      else await createEmptyAccount(tx, customer.id);
      return tx.customer.findUniqueOrThrow({ where: { id: customer.id } });
    },
    { timeout: 30_000, maxWait: 15_000 },
  );
}

/** Full seed: catalogue, vouchers, and every demo customer reset to its fixture. */
export async function seedAll(db: Db) {
  await cleanupExpiredDemoData(db, 1000);
  await seedCatalog(db);
  await refreshVouchers(db);
  for (const u of DEMO_USERS) {
    const customer = await upsertDemoCustomer(db, u);
    await resetCustomerData(db, customer);
  }
}

// ------------------------------------------------------------------ per-visitor sandboxes

/** The seeded demo user a customer is (or is a sandbox copy of), if any. */
export const fixtureFor = (c: Pick<Customer, 'email' | 'templateEmail'>) => DEMO_USERS.find((u) => u.email === (c.templateEmail ?? c.email)) ?? null;

/** The address to show for a customer: a sandbox shows the demo account it was copied from. */
export const displayEmail = (c: Pick<Customer, 'email' | 'templateEmail'>) => c.templateEmail ?? c.email;

export const isDemoEmail = (email: string) => email.endsWith(`@${DEMO_EMAIL_DOMAIN}`);
export const isSandboxEmail = (email: string) => email.endsWith(`@${SANDBOX_EMAIL_DOMAIN}`);

/** When demo data signed in now should be deleted: an hour for sandboxes, a day for other demo accounts. */
export const demoExpiry = (c: Pick<Customer, 'templateEmail'>, now = Date.now()) =>
  new Date(now + (c.templateEmail ? SANDBOX_TTL_MINUTES * 60_000 : DEMO_ACCOUNT_TTL_HOURS * 3_600_000));

/**
 * A private copy of a seeded demo user for one sign-in. Two visitors signing in as Alex at the
 * same time each get their own Alex, with the fixture's data, that nobody else can see or change.
 */
export async function createSandbox(db: Db, u: DemoUser) {
  const tag = randomBytes(6).toString('hex');
  return db.$transaction(
    async (tx) => {
      const customer = await tx.customer.create({
        data: {
          email: `${u.email.split('@')[0]}+${tag}@${SANDBOX_EMAIL_DOMAIN}`,
          name: u.name,
          referralCode: `${u.referralCode}-${tag.slice(0, 4).toUpperCase()}`,
          isDemo: true,
          templateEmail: u.email,
          expiresAt: new Date(Date.now() + SANDBOX_TTL_MINUTES * 60_000),
        },
      });
      await applyDemoFixture(tx, customer, u);
      return customer;
    },
    { timeout: 30_000, maxWait: 15_000 },
  );
}

/**
 * Deletes expired demo customers (sandboxes and throwaway @nimbus.example accounts) and gives
 * their SIM cards and vouchers back. Runs on demo sign-ins and on every deploy, a batch at a time.
 */
export async function cleanupExpiredDemoData(db: Db, batch = 25) {
  const expired = await db.customer.findMany({ where: { expiresAt: { lt: new Date() } }, select: { id: true }, take: batch });
  const ids = expired.map((c) => c.id);
  if (ids.length) {
    await db.$transaction([
      db.simCard.updateMany({ where: { customerId: { in: ids } }, data: { customerId: null, status: 'AVAILABLE' } }),
      db.voucher.updateMany({ where: { redeemedBy: { in: ids } }, data: { redeemedBy: null, redeemedAt: null } }),
      db.svcPaymentToken.deleteMany({ where: { token: { in: ids.map((id) => `tok_demo_${id}`) } } }),
      // Everything else the customer owns goes with them (onDelete: Cascade).
      db.customer.deleteMany({ where: { id: { in: ids } } }),
    ]);
  }
  await db.otpChallenge.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 24 * 3_600_000) } } });
  return ids.length;
}
