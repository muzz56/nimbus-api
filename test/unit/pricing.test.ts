import type { Plan, Promo } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { priceActivation, priceUpgrade, promoBlocker } from '../../src/domain/pricing';

const plan = (o: Partial<Plan> = {}) => ({ id: 'breeze', name: 'Breeze', priceCents: 3500, trialDays: null, ...o }) as Plan;
const promo = (o: Partial<Promo>) => ({ code: 'X', kind: 'AMOUNT', value: 1000, label: 'x', checkout: true, expiresAt: null, ...o }) as Promo;

describe('priceActivation', () => {
  it('charges the first month plus 7% tax for an eSIM', () => {
    const b = priceActivation(plan(), 'ESIM', null);
    expect(b.subtotalCents).toBe(3500);
    expect(b.taxCents).toBe(245);
    expect(b.dueTodayCents).toBe(3745);
    expect(b.monthlyCents).toBe(3500);
  });

  it('adds the $5 SIM card when shipping, and FREESIM waives it', () => {
    expect(priceActivation(plan(), 'SHIP', null).subtotalCents).toBe(4000);
    const free = priceActivation(plan(), 'SHIP', promo({ kind: 'FREE_SIM', value: 0, code: 'FREESIM' }));
    expect(free.discountCents).toBe(500);
    expect(free.dueTodayCents).toBe(3745);
  });

  it('applies amount and percent discounts before tax', () => {
    expect(priceActivation(plan(), 'ESIM', promo({ kind: 'AMOUNT', value: 1000 })).dueTodayCents).toBe(2675);
    expect(priceActivation(plan(), 'ESIM', promo({ kind: 'PERCENT', value: 50 })).dueTodayCents).toBe(1873);
  });

  it('credits VOUCHER promos to the balance instead of discounting', () => {
    const b = priceActivation(plan(), 'ESIM', promo({ kind: 'VOUCHER', value: 2500 }));
    expect(b.discountCents).toBe(0);
    expect(b.balanceCreditCents).toBe(2500);
  });

  it('makes the free trial free today and next month', () => {
    const b = priceActivation(plan({ priceCents: 0, trialDays: 30, name: 'Free trial' }), 'ESIM', null);
    expect(b.dueTodayCents).toBe(0);
    expect(b.monthlyCents).toBe(0);
  });
});

describe('promoBlocker', () => {
  it('blocks first-month discounts on the trial and FREESIM without a shipped SIM', () => {
    expect(promoBlocker(promo({ kind: 'PERCENT' }), plan({ trialDays: 30 }), 'ESIM')).toMatch(/free trial/);
    expect(promoBlocker(promo({ kind: 'FREE_SIM' }), plan(), 'ESIM')).toMatch(/ship/);
    expect(promoBlocker(promo({ kind: 'FREE_SIM' }), plan(), 'SHIP')).toBeNull();
    expect(promoBlocker(promo({ expiresAt: new Date(0) }), plan(), 'ESIM')).toMatch(/expired/);
  });
});

describe('priceUpgrade', () => {
  const base = { deviceName: 'Lumio One', variantLabel: 'Dusk, 128 GB', priceCents: 49900, downPaymentCents: 0, tradeInCreditCents: 0, protection: false };

  it('finances over 24 months at 0% with tax due today', () => {
    const p = priceUpgrade({ ...base, financing: true });
    expect(p.monthlyDeviceCents).toBe(2080); // ceil(49900 / 24)
    expect(p.taxCents).toBe(3493);
    expect(p.dueTodayCents).toBe(3493);
  });

  it('applies down payment and trade-in credit to the financed amount', () => {
    const p = priceUpgrade({ ...base, financing: true, downPaymentCents: 10000, tradeInCreditCents: 11000 });
    expect(p.financedCents).toBe(28900);
    expect(p.dueTodayCents).toBe(10000 + Math.round((49900 - 11000) * 0.07));
  });

  it('charges the full price minus trade-in when paying outright, plus protection monthly', () => {
    const p = priceUpgrade({ ...base, financing: false, tradeInCreditCents: 24000, protection: true });
    expect(p.dueTodayCents).toBe(25900 + 1813);
    expect(p.monthlyCents).toBe(900);
  });
});

describe('priceActivation with a phone', () => {
  const phone = { name: 'Lumio One', variantLabel: 'Midnight, 128 GB', priceCents: 49900 };

  it('adds a phone paid in full to what is due today, taxed with the plan', () => {
    const b = priceActivation(plan(), 'ESIM', null, { ...phone, financing: false });
    expect(b.subtotalCents).toBe(3500 + 49900);
    expect(b.dueTodayCents).toBe(Math.round(53400 * 1.07));
    expect(b.monthlyCents).toBe(3500);
    expect(b.lines.map((l) => l.label)).toEqual(['Breeze plan', 'eSIM profile', 'Lumio One', 'Standard shipping']);
  });

  it('finances a phone over 24 months, with tax on the full price today', () => {
    const b = priceActivation(plan(), 'SHIP', promo({ kind: 'AMOUNT', value: 1000 }), { ...phone, financing: true });
    expect(b.subtotalCents).toBe(3500 + 500);
    expect(b.discountCents).toBe(1000);
    expect(b.taxCents).toBe(210 + 3493);
    expect(b.dueTodayCents).toBe(3000 + 210 + 3493);
    expect(b.monthlyCents).toBe(3500 + 2080);
    expect(b.lines.find((l) => l.label === 'Lumio One')).toMatchObject({ amountCents: 2080, monthly: true });
    // The SIM shipment already has a shipping line; the phone does not add a second one.
    expect(b.lines.filter((l) => l.label === 'Standard shipping')).toHaveLength(1);
  });
});
