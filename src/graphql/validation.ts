import { z } from 'zod';

export interface ValidationErrorResult {
  [k: string]: unknown;
  __typename: 'ValidationError';
  code: 'VALIDATION_FAILED';
  message: string;
  issues: { field: string; message: string }[];
}

export function validationError(issues: { field: string; message: string }[], message?: string): ValidationErrorResult {
  return { __typename: 'ValidationError', code: 'VALIDATION_FAILED', message: message ?? issues[0]?.message ?? 'Check the highlighted fields.', issues };
}

/** Parses input with zod. Returns data, or a ValidationError union member with one issue per field. */
export function parse<S extends z.ZodType>(schema: S, input: unknown): { ok: true; data: z.infer<S> } | { ok: false; error: ValidationErrorResult } {
  const r = schema.safeParse(input);
  if (r.success) return { ok: true, data: r.data };
  return {
    ok: false,
    error: validationError(r.error.issues.map((i) => ({ field: i.path.join('.') || 'input', message: i.message }))),
  };
}

const digits = (s: string) => s.replace(/[\s-]/g, '');

export const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email({ message: 'Enter a valid email address.' }));

export const idempotencyKey = z.string().trim().min(8, 'idempotencyKey must be at least 8 characters.').max(100);

export const phoneNumber = z
  .string()
  .transform((s) => s.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''))
  .pipe(z.string().regex(/^\d{10}$/, 'Enter a 10-digit phone number.'));

export const iccid = z
  .string()
  .transform(digits)
  .pipe(z.string().regex(/^89\d{17,18}$/, 'SIM numbers are 19 or 20 digits and start with 89.'));

export const US_STATES = ['AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY'];

export const address = z.object({
  name: z.string().trim().min(2, 'Enter the recipient’s name.').max(80),
  line1: z.string().trim().min(3, 'Enter a street address.').max(120),
  line2: z.string().trim().max(120).nullish(),
  city: z.string().trim().min(2, 'Enter a city.').max(80),
  state: z.string().trim().toUpperCase().refine((s) => US_STATES.includes(s), 'Choose a US state.'),
  zip: z.string().trim().regex(/^\d{5}(-\d{4})?$/, 'Enter a 5-digit ZIP code.'),
});

export const testCard = z.object({
  number: z.string().transform(digits).pipe(z.string().regex(/^\d{13,19}$/, 'Enter the full card number.')),
  expMonth: z.number().int().min(1, 'Enter a valid month.').max(12, 'Enter a valid month.'),
  expYear: z
    .number()
    .int()
    .transform((y) => (y < 100 ? 2000 + y : y))
    .pipe(z.number().min(2000).max(2100)),
  cvc: z.string().trim().regex(/^\d{3,4}$/, 'Enter the security code.'),
  holderName: z.string().trim().min(2, 'Enter the name on the card.').max(80),
});

export const portRequest = z.object({
  kind: z.enum(['MOBILE', 'LANDLINE']),
  phoneNumber,
  provider: z.string().trim().min(2, 'Choose your current provider.').max(60),
  accountNumber: z.string().trim().regex(/^[A-Za-z0-9-]{4,20}$/, 'Account numbers are 4 to 20 letters or digits.'),
  pin: z.string().trim().regex(/^\d{4,10}$/, 'Transfer PINs are 4 to 10 digits.'),
  holderName: z.string().trim().min(2, 'Enter the account holder’s name.').max(80),
  subscriptionId: z.string().nullish(),
  idempotencyKey,
});

export const upgradeOrder = z
  .object({
    sku: z.string().min(1),
    financing: z.boolean(),
    downPaymentCents: z.number().int().min(0, 'Down payment cannot be negative.').default(0),
    tradeInQuoteId: z.string().nullish(),
    protection: z.boolean().default(false),
    planId: z.string().nullish(),
    delivery: z.object({
      method: z.enum(['SHIP', 'PICKUP']),
      address: address.nullish(),
      storeId: z.string().nullish(),
    }),
    paymentMethodId: z.string().min(1),
    idempotencyKey,
  })
  .refine((v) => v.delivery.method !== 'SHIP' || !!v.delivery.address, { path: ['delivery', 'address'], message: 'Enter a shipping address.' })
  .refine((v) => v.delivery.method !== 'PICKUP' || !!v.delivery.storeId, { path: ['delivery', 'storeId'], message: 'Choose a store.' });

export const amountCents = z.number().int().min(500, 'The minimum is $5.').max(50_000, 'The maximum is $500.');
