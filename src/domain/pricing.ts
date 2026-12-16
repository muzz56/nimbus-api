import type { Plan, Promo } from '@prisma/client';
import { FINANCE_MONTHS, PROTECTION_PRICE_CENTS, SIM_CARD_PRICE_CENTS, TAX_RATE } from './fixtures';

export interface Line {
  label: string;
  detail?: string | null;
  amountCents: number;
  monthly: boolean;
}

export interface Breakdown {
  lines: Line[];
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  dueTodayCents: number;
  monthlyCents: number;
  balanceCreditCents: number;
}

export type SimChoice = 'ESIM' | 'SHIP' | 'HAVE_SIM';

export const taxOn = (cents: number) => Math.round(Math.max(0, cents) * TAX_RATE);

/** Why a promo cannot be used on this checkout, or null if it can. Mirrors the frontends' rules. */
export function promoBlocker(promo: Pick<Promo, 'kind' | 'checkout' | 'expiresAt'>, plan: Pick<Plan, 'trialDays'>, sim: SimChoice | null): string | null {
  if (!promo.checkout) return 'That code can only be used from your account.';
  if (promo.expiresAt && promo.expiresAt < new Date()) return 'That code has expired.';
  if ((promo.kind === 'AMOUNT' || promo.kind === 'PERCENT') && plan.trialDays)
    return 'First-month discounts do not apply to the free trial, which is already free.';
  if (promo.kind === 'FREE_SIM' && sim !== 'SHIP') return 'FREESIM only applies when we ship you a SIM card.';
  return null;
}

/** A phone bought with an activation: paid in full today, or 0% APR over FINANCE_MONTHS. */
export interface ActivationDevice {
  name: string;
  variantLabel: string;
  priceCents: number;
  financing: boolean;
}

export const monthlyDevicePayment = (priceCents: number) => Math.ceil(priceCents / FINANCE_MONTHS);

/** Activation order: what is due today and what recurs monthly. */
export function priceActivation(plan: Plan, sim: SimChoice | null, promo: Promo | null, device: ActivationDevice | null = null): Breakdown {
  const lines: Line[] = [];
  if (plan.trialDays) lines.push({ label: `${plan.name} plan`, detail: `${plan.trialDays} days free`, amountCents: 0, monthly: false });
  else lines.push({ label: `${plan.name} plan`, detail: 'First month', amountCents: plan.priceCents, monthly: true });

  if (sim === 'ESIM') lines.push({ label: 'eSIM profile', amountCents: 0, monthly: false });
  if (sim === 'HAVE_SIM') lines.push({ label: 'Your SIM card', amountCents: 0, monthly: false });
  if (sim === 'SHIP') {
    lines.push({ label: 'SIM card', amountCents: SIM_CARD_PRICE_CENTS, monthly: false });
    lines.push({ label: 'Standard shipping', detail: '2 to 4 business days', amountCents: 0, monthly: false });
  }

  // A financed phone adds a monthly line; one paid in full is due today. Either way, sales tax
  // on the full device price is due today, as for upgrades.
  if (device && !device.financing) lines.push({ label: device.name, detail: device.variantLabel, amountCents: device.priceCents, monthly: false });
  const subtotal = lines.reduce((s, l) => s + l.amountCents, 0);
  // Monthly device payments are not due today, so the financed line comes after the subtotal.
  const deviceMonthly = device?.financing ? monthlyDevicePayment(device.priceCents) : 0;
  if (device?.financing) lines.push({ label: device.name, detail: `${device.variantLabel} · ${FINANCE_MONTHS} mo at 0% APR`, amountCents: deviceMonthly, monthly: true });
  if (device && sim !== 'SHIP') lines.push({ label: 'Standard shipping', detail: '2 to 4 business days', amountCents: 0, monthly: false });
  let discount = 0;
  let balanceCredit = 0;
  const usable = promo && !promoBlocker(promo, plan, sim) ? promo : null;
  if (usable?.kind === 'AMOUNT') discount = Math.min(usable.value, plan.priceCents);
  if (usable?.kind === 'PERCENT') discount = Math.round((plan.priceCents * usable.value) / 100);
  if (usable?.kind === 'FREE_SIM') discount = SIM_CARD_PRICE_CENTS;
  if (usable?.kind === 'VOUCHER') balanceCredit = usable.value;
  if (discount > 0) lines.push({ label: usable!.label, detail: usable!.code, amountCents: -discount, monthly: false });

  const taxable = Math.max(0, subtotal - discount);
  const tax = taxOn(taxable) + (device?.financing ? taxOn(device.priceCents) : 0);
  return {
    lines,
    subtotalCents: subtotal,
    discountCents: discount,
    taxCents: tax,
    dueTodayCents: taxable + tax,
    monthlyCents: (plan.trialDays ? 0 : plan.priceCents) + deviceMonthly,
    balanceCreditCents: balanceCredit,
  };
}

export interface UpgradePriceInput {
  deviceName: string;
  variantLabel: string;
  priceCents: number;
  financing: boolean;
  downPaymentCents: number;
  tradeInCreditCents: number;
  tradeInLabel?: string;
  protection: boolean;
  newPlan?: Plan | null;
}

/** Phone upgrade: 0% APR financing over 24 months, trade-in credit reduces what is financed. */
export function priceUpgrade(i: UpgradePriceInput) {
  const lines: Line[] = [];
  const credit = Math.min(i.tradeInCreditCents, i.priceCents);
  let dueBeforeTax: number;
  let monthlyDevice = 0;
  let financed = 0;
  if (i.financing) {
    const down = Math.min(i.downPaymentCents, i.priceCents - credit);
    financed = Math.max(0, i.priceCents - down - credit);
    monthlyDevice = Math.ceil(financed / FINANCE_MONTHS);
    dueBeforeTax = down;
    lines.push({ label: i.deviceName, detail: `${i.variantLabel} · ${FINANCE_MONTHS} mo at 0% APR`, amountCents: monthlyDevice, monthly: true });
    if (down > 0) lines.push({ label: 'Down payment', amountCents: down, monthly: false });
  } else {
    dueBeforeTax = i.priceCents - credit;
    lines.push({ label: i.deviceName, detail: i.variantLabel, amountCents: i.priceCents, monthly: false });
  }
  if (credit > 0) lines.push({ label: 'Trade-in credit', detail: i.tradeInLabel, amountCents: -credit, monthly: false });
  if (i.protection) lines.push({ label: 'Nimbus Care', detail: 'Screen, theft and loss cover', amountCents: PROTECTION_PRICE_CENTS, monthly: true });
  if (i.newPlan) lines.push({ label: `${i.newPlan.name} plan`, detail: 'Starts with your new phone', amountCents: i.newPlan.priceCents, monthly: true });

  // Sales tax is charged on the full device price up front, as most US states do.
  const tax = taxOn(i.priceCents - credit);
  return {
    lines,
    financedCents: financed,
    monthlyDeviceCents: monthlyDevice,
    creditCents: credit,
    taxCents: tax,
    dueTodayCents: dueBeforeTax + tax,
    monthlyCents: monthlyDevice + (i.protection ? PROTECTION_PRICE_CENTS : 0) + (i.newPlan?.priceCents ?? 0),
    discountCents: credit,
  };
}

export const storageLabel = (gb: number) => (gb >= 1024 ? `${gb / 1024} TB` : `${gb} GB`);
export const formatMoney = (cents: number) =>
  `${cents < 0 ? '-' : ''}$${(Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
