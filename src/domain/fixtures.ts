/**
 * Catalogue and demo data. Every brand, plan, phone, store, provider and person here is
 * fictional. IDs match the Activate and Nimbus frontends so they can switch to the API
 * without remapping. Phone numbers use the 555-01xx range reserved for fiction.
 */
import type { AddOnKind, PromoKind } from '@prisma/client';

export const TAX_RATE = 0.07;
export const FINANCE_MONTHS = 24;
export const SIM_CARD_PRICE_CENTS = 500;
export const PROTECTION_PRICE_CENTS = 900;
export const UPGRADE_ELIGIBLE_AFTER_DAYS = 0; // demo: everyone with an active line can upgrade

export const PLANS = [
  { id: 'trial', name: 'Free trial', priceCents: 0, dataGb: 3, minutes: 200, texts: 200, hotspotGb: 0, network: '4G LTE', speed: 'Up to 150 Mbps', tagline: '30 days on us', perks: ['3 GB data', '200 minutes and 200 texts', 'eSIM or your own SIM', 'No charge for 30 days'], trialDays: 30, popular: false },
  { id: 'drizzle', name: 'Drizzle', priceCents: 2500, dataGb: 10, minutes: null, texts: null, hotspotGb: 2, network: '5G', speed: 'Up to 250 Mbps', tagline: 'For light scrollers', perks: ['10 GB data', 'Unlimited talk and text', 'Wi-Fi calling'], trialDays: null, popular: false },
  { id: 'breeze', name: 'Breeze', priceCents: 3500, dataGb: 40, minutes: null, texts: null, hotspotGb: 10, network: '5G+', speed: 'Up to 1 Gbps', tagline: 'The everyday pick', perks: ['40 GB data', 'Unlimited talk and text', '10 GB hotspot', 'Wi-Fi calling'], trialDays: null, popular: true },
  { id: 'gale', name: 'Gale', priceCents: 4500, dataGb: 80, minutes: null, texts: null, hotspotGb: 25, network: '5G+', speed: 'Up to 1 Gbps', tagline: 'Stream without counting', perks: ['80 GB data', 'Unlimited talk and text', '25 GB hotspot', 'Calls to 20 countries'], trialDays: null, popular: false },
  { id: 'storm', name: 'Storm', priceCents: 6000, dataGb: null, minutes: null, texts: null, hotspotGb: 50, network: '5G+', speed: 'Up to 2 Gbps', tagline: 'No ceiling at all', perks: ['Unlimited data', 'Unlimited talk and text', '50 GB hotspot', 'Calls to 60 countries', '2 roam days a month'], trialDays: null, popular: false },
];

export const ADD_ONS: { id: string; name: string; priceCents: number; description: string; kind: AddOnKind; amount: number; unit: string }[] = [
  { id: 'data-5', name: '5 GB data top-up', priceCents: 1000, description: 'Adds 5 GB of data to this cycle.', kind: 'DATA', amount: 5, unit: 'GB' },
  { id: 'data-15', name: '15 GB data top-up', priceCents: 2500, description: 'Adds 15 GB of data to this cycle.', kind: 'DATA', amount: 15, unit: 'GB' },
  { id: 'intl-300', name: 'World calling 300', priceCents: 800, description: '300 minutes to 80 countries this cycle.', kind: 'INTL', amount: 300, unit: 'min' },
  { id: 'roam-day', name: 'Roam day pass', priceCents: 700, description: 'Use your plan abroad for 24 hours.', kind: 'ROAM', amount: 1, unit: 'day' },
  { id: 'roam-week', name: 'Roam week pass', priceCents: 3500, description: 'Seven days of roaming in 140 destinations.', kind: 'ROAM', amount: 7, unit: 'days' },
  { id: 'hotspot-10', name: 'Hotspot boost', priceCents: 500, description: 'Adds 10 GB of hotspot this cycle.', kind: 'HOTSPOT', amount: 10, unit: 'GB' },
];

/** `aliases` are colour ids from before the brand-safe rename. SKUs built from them still resolve. */
type Color = { id: string; name: string; hex: string; aliases?: string[] };
export const DEVICES: { id: string; name: string; maker: string; blurb: string; specs: string[]; colors: Color[]; foldable?: boolean; storage: { gb: number; priceCents: number; stock?: number }[] }[] = [
  {
    id: 'lumio-one', name: 'Lumio One', maker: 'Lumio', blurb: '6.1" OLED, all-day battery, dual camera.',
    specs: ['6.1" OLED, 90 Hz', '48 MP dual camera', '4,300 mAh battery', 'eSIM and 5G'],
    colors: [{ id: 'midnight', name: 'Midnight', hex: '#262A33', aliases: ['dusk'] }, { id: 'mint', name: 'Mint', hex: '#A9D8C2' }, { id: 'chalk', name: 'Chalk', hex: '#ECEAE4' }],
    storage: [{ gb: 128, priceCents: 49900 }, { gb: 256, priceCents: 57900 }],
  },
  {
    id: 'lumio-one-pro', name: 'Lumio One Pro', maker: 'Lumio', blurb: '6.7" 120 Hz display, 5x zoom, titanium frame.',
    specs: ['6.7" OLED, 120 Hz', '50 MP triple camera, 5x zoom', 'Titanium frame', 'eSIM and 5G+'],
    colors: [{ id: 'graphite', name: 'Graphite', hex: '#4A4D55' }, { id: 'glacier', name: 'Glacier', hex: '#C6D4DD', aliases: ['aurora'] }, { id: 'sand', name: 'Sand', hex: '#D6C3A1' }],
    storage: [{ gb: 256, priceCents: 89900 }, { gb: 512, priceCents: 104900 }, { gb: 1024, priceCents: 122900, stock: 0 }],
  },
  {
    id: 'vela-5', name: 'Vela 5', maker: 'Vela', blurb: 'Big battery, bright screen, great value.',
    specs: ['6.5" LCD, 90 Hz', '5,500 mAh battery', 'Headphone jack', 'eSIM and 5G'],
    colors: [{ id: 'ocean', name: 'Ocean', hex: '#3D7DB5' }, { id: 'coral', name: 'Coral', hex: '#EE8A72' }],
    storage: [{ gb: 128, priceCents: 29900 }, { gb: 256, priceCents: 34900 }],
  },
  {
    id: 'vela-5-plus', name: 'Vela 5 Plus', maker: 'Vela', blurb: 'Everything in Vela 5, plus a sharper camera.',
    specs: ['6.7" OLED, 120 Hz', '64 MP camera', '5,500 mAh battery', 'eSIM and 5G'],
    colors: [{ id: 'forest', name: 'Forest', hex: '#3F7A60' }, { id: 'carbon', name: 'Carbon', hex: '#2B2E34', aliases: ['ink'] }],
    storage: [{ gb: 128, priceCents: 39900 }, { gb: 256, priceCents: 44900 }],
  },
  {
    id: 'kestrel-fold', name: 'Kestrel Fold', maker: 'Kestrel', blurb: 'Opens to a 7.6" tablet. Closes to a pocket.',
    specs: ['7.6" folding OLED', '6.2" cover screen', 'Stylus support', 'eSIM and 5G+'],
    colors: [{ id: 'obsidian', name: 'Obsidian', hex: '#1F2229', aliases: ['night'] }, { id: 'frost', name: 'Frost', hex: '#D2E1EA' }],
    foldable: true,
    storage: [{ gb: 256, priceCents: 129900 }, { gb: 512, priceCents: 141900 }],
  },
  {
    id: 'orra-s', name: 'Orra S', maker: 'Orra', blurb: 'Compact 5.9" phone that fits any pocket.',
    specs: ['5.9" OLED, 120 Hz', '50 MP camera', 'Wireless charging', 'eSIM and 5G'],
    colors: [{ id: 'rose', name: 'Rose', hex: '#E3B3BF' }, { id: 'slate', name: 'Slate', hex: '#6B7282' }],
    storage: [{ gb: 128, priceCents: 59900 }, { gb: 256, priceCents: 66900 }],
  },
];

export const skuId = (deviceId: string, colorId: string, gb: number) => `${deviceId}-${colorId}-${gb}`.toUpperCase();

/** Old SKU (built from a pre-rename colour id) → current SKU, e.g. LUMIO-ONE-DUSK-128 → LUMIO-ONE-MIDNIGHT-128. */
export const SKU_ALIASES: Record<string, string> = Object.fromEntries(
  DEVICES.flatMap((d) => d.colors.flatMap((c) => (c.aliases ?? []).flatMap((alias) => d.storage.map((s) => [skuId(d.id, alias, s.gb), skuId(d.id, c.id, s.gb)])))),
);
export const canonicalSku = (sku: string) => SKU_ALIASES[sku.toUpperCase()] ?? sku.toUpperCase();

export const TRADE_IN_MODELS = [
  { id: 'lumio-one-2023', name: 'Lumio One (2023)', valueCents: 24000 },
  { id: 'lumio-mini', name: 'Lumio Mini', valueCents: 16000 },
  { id: 'vela-4', name: 'Vela 4', valueCents: 11000 },
  { id: 'kestrel-flip', name: 'Kestrel Flip', valueCents: 32000 },
  { id: 'orra-2', name: 'Orra 2', valueCents: 14000 },
];

export const STORES = [
  { id: 'harbor', name: 'Nimbus Store, Harbor Point', address: '120 Pier Avenue, Seattle, WA', hours: 'Open today until 8 pm' },
  { id: 'lakeside', name: 'Nimbus Store, Lakeside Mall', address: '4400 Lakeside Drive, Austin, TX', hours: 'Open today until 9 pm' },
  { id: 'union', name: 'Nimbus Store, Union Square', address: '18 Market Lane, Denver, CO', hours: 'Open today until 7 pm' },
];

export const PROMOS: { code: string; kind: PromoKind; value: number; label: string; checkout: boolean }[] = [
  { code: 'WELCOME10', kind: 'AMOUNT', value: 1000, label: '$10 off your first month', checkout: true },
  { code: 'HALFOFF', kind: 'PERCENT', value: 50, label: '50% off your first month', checkout: true },
  { code: 'FREESIM', kind: 'FREE_SIM', value: 0, label: 'Free SIM card', checkout: true },
  { code: 'VOUCHER25', kind: 'VOUCHER', value: 2500, label: '$25 voucher added to your balance', checkout: true },
  // Account-only codes (applyAccountPromo). The checkout codes above also work on an account.
  { code: 'CLOUD9', kind: 'AMOUNT', value: 900, label: '$9 account credit', checkout: false },
  { code: 'SKYHIGH', kind: 'PERCENT', value: 20, label: '20% of your plan back as account credit', checkout: false },
];

/** Account vouchers (prepaid top-up codes). 16-digit PINs work like the app's voucher screen. */
export const VOUCHERS = [
  { code: 'GIFT10', amountCents: 1000, perCustomer: true },
  { code: 'GIFT25', amountCents: 2500, perCustomer: true },
  { code: '1111222233334444', amountCents: 2500, perCustomer: true },
  { code: '5555666677778888', amountCents: 5000, perCustomer: true },
];

function luhnDigit(body: string) {
  for (let d = 0; d <= 9; d++) {
    const digits = body + d;
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
      let n = digits.charCodeAt(digits.length - 1 - i) - 48;
      if (i % 2 === 1) n = n * 2 > 9 ? n * 2 - 9 : n * 2;
      sum += n;
    }
    if (sum % 10 === 0) return String(d);
  }
  return '0';
}

/**
 * Physical SIM cards in the warehouse pool: 500 Luhn-valid ICCIDs with the fictional 89999
 * prefix. The first five are the ones the docs list. Demo sandboxes give theirs back when
 * they expire, and the demoSims query lists cards that are free right now.
 */
export const SIM_POOL = Array.from({ length: 500 }, (_, i) => {
  const body = `8999900000000000${String(i + 1).padStart(3, '0')}`;
  return body + luhnDigit(body);
});

/** Demo sign-in: any address here gets its code on screen and a quota for public demo buttons. */
export const DEMO_EMAIL_DOMAIN = 'nimbus.example';
/** Sandbox copies of seeded demo users get unreachable addresses in this reserved domain. */
export const SANDBOX_EMAIL_DOMAIN = 'sandbox.invalid';
/** A seeded demo user's sandbox lives this long after the last sign-in or refresh. */
export const SANDBOX_TTL_MINUTES = 60;
/** Other @nimbus.example accounts are demo data too, deleted after a day without use. */
export const DEMO_ACCOUNT_TTL_HOURS = 24;

export const MOBILE_PROVIDERS = ['Halcyon Wireless', 'Pinecone Mobile', 'Brightwave Cellular', 'Northstar Talk', 'Other'];
export const LANDLINE_PROVIDERS = ['Cedar Telephone', 'Maple Line Co.', 'Riverbend Voice', 'Other'];
export const AREA_CODES = ['206', '312', '415', '512', '617', '720'];

export interface DemoUser {
  email: string;
  name: string;
  description: string;
  referralCode: string;
  line?: {
    planId: string;
    phoneNumber: string;
    addOnIds: string[];
    usageScale: number;
    /** The phone on the line; financed devices show payments left. */
    device?: { sku: string; daysAgo: number; monthlyCents?: number; months?: number };
  };
  card?: { brand: string; last4: string; expMonth: number; expYear: number; behaviour: string };
  balanceCents: number;
  autopay: boolean;
  status: 'ACTIVE' | 'SUSPENDED' | 'PAYMENT_DUE';
}

export const DEMO_USERS: DemoUser[] = [
  {
    email: 'alex@nimbus.example',
    name: 'Alex Moreno',
    description: 'Active Breeze line with usage, add-ons, auto-pay and order history. Try upgrades, add-ons and plan changes.',
    referralCode: 'ALEX-NB25',
    line: { planId: 'breeze', phoneNumber: '2065550142', addOnIds: ['data-5'], usageScale: 1, device: { sku: 'LUMIO-ONE-MIDNIGHT-128', daysAgo: 60, monthlyCents: 2080, months: 24 } },
    card: { brand: 'VISA', last4: '4242', expMonth: 9, expYear: 2029, behaviour: 'OK' },
    balanceCents: -1250,
    autopay: true,
    status: 'ACTIVE',
  },
  {
    email: 'jo@nimbus.example',
    name: 'Jo Park',
    description: 'New customer with no line yet. Use it to run the full activation flow.',
    referralCode: 'JO-NB25',
    balanceCents: 0,
    autopay: false,
    status: 'ACTIVE',
  },
  {
    email: 'sam@nimbus.example',
    name: 'Sam Rivera',
    description: 'Payment due on a Drizzle line, with a card that declines. Shows failure and recovery paths.',
    referralCode: 'SAM-NB25',
    line: { planId: 'drizzle', phoneNumber: '3125550177', addOnIds: [], usageScale: 1.4, device: { sku: 'VELA-5-OCEAN-128', daysAgo: 300 } },
    card: { brand: 'VISA', last4: '0002', expMonth: 4, expYear: 2028, behaviour: 'DECLINE' },
    balanceCents: 3500,
    autopay: false,
    status: 'PAYMENT_DUE',
  },
];
