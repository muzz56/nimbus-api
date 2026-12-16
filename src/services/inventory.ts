/**
 * Mock device inventory, pricing and fulfilment: SKU price and stock, trade-in quotes
 * (signed, stateless), stock reservations, shipments with tracking, and IMEI checks.
 */
import { createHmac } from 'node:crypto';
import { canonicalSku } from '../domain/fixtures';
import { createService, fault, header, json, problem, shortId, stageAt, withIdempotency, type Route, type ServiceEnv } from './kit';

/** Stock never runs out for the public demo: a SKU that dips below this is restocked. */
const RESTOCK_BELOW = 3;
const RESTOCK_UNITS = 25;

const QUOTE_SECRET = 'inventory-service-demo-signing-key';
const TRADE_IN_TTL_MS = 30 * 60 * 1000;

export const CONDITION_FACTORS: Record<string, { factor: number; floorCents: number }> = {
  GOOD: { factor: 1, floorCents: 0 },
  CRACKED: { factor: 0.4, floorCents: 0 },
  DEAD: { factor: 0, floorCents: 1000 },
};

/** Fictional type-allocation codes (first 8 digits of an IMEI). */
const KNOWN_TACS: Record<string, { model: string; compatible: boolean; esim: boolean; reason?: string }> = {
  '35874211': { model: 'Lumio One', compatible: true, esim: true },
  '35874299': { model: 'Lumio One Pro', compatible: true, esim: true },
  '35102233': { model: 'Vela 4', compatible: true, esim: false },
  '01234567': { model: 'Brick Classic 2', compatible: false, esim: false, reason: 'This phone does not support the 5G and LTE bands Nimbus uses.' },
  '35990011': { model: 'Kestrel Flip (locked)', compatible: false, esim: true, reason: 'This phone is locked to another provider. Ask them to unlock it, then check again.' },
};

const sign = (payload: string) => createHmac('sha256', QUOTE_SECRET).update(payload).digest('base64url').slice(0, 16);

function verifyQuote(id: string, env: ServiceEnv) {
  const [payload, sig] = id.split('.');
  if (!payload || sig !== sign(payload)) return null;
  const q = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { m: string; c: string; v: number; e: number };
  return { modelId: q.m, condition: q.c, creditCents: q.v, expiresAt: new Date(q.e).toISOString(), expired: q.e < env.now() };
}

type ShipStage = 'LABEL_CREATED' | 'IN_TRANSIT' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'PREPARING' | 'READY_FOR_PICKUP' | 'PICKED_UP';
const SHIP: [number, ShipStage][] = [
  [0, 'LABEL_CREATED'],
  [15_000, 'IN_TRANSIT'],
  [30_000, 'OUT_FOR_DELIVERY'],
  [45_000, 'DELIVERED'],
];
const PICKUP: [number, ShipStage][] = [
  [0, 'PREPARING'],
  [20_000, 'READY_FOR_PICKUP'],
  [60_000, 'PICKED_UP'],
];

function shipmentView(s: { id: string; kind: string; createdAt: Date }, env: ServiceEnv) {
  const timeline = s.kind === 'PICKUP' ? PICKUP : SHIP;
  const { stage, index } = stageAt(timeline, s.createdAt, env);
  return {
    shipmentId: s.id,
    kind: s.kind,
    status: stage,
    carrier: s.kind === 'PICKUP' ? null : 'Cumulus Courier',
    trackingNumber: s.kind === 'PICKUP' ? null : `CC${s.id.replace(/\W/g, '').toUpperCase().slice(-10)}`,
    events: timeline.slice(0, index + 1).map(([at, status]) => ({ status, at: new Date(s.createdAt.getTime() + at * env.scale).toISOString() })),
  };
}

const routes: Route[] = [
  [
    'POST',
    /^\/v1\/skus:batchGet$/,
    async (req, _p, env) => {
      const deviceIds = ((req.body as { deviceIds?: string[] })?.deviceIds ?? []).slice(0, 100);
      const items = await env.db.svcInventorySku.findMany({ where: { deviceId: { in: deviceIds } }, orderBy: [{ deviceId: 'asc' }, { priceCents: 'asc' }] });
      return json(200, { items });
    },
  ],
  [
    'GET',
    /^\/v1\/skus\/([^/]+)$/,
    async (_req, [sku], env) => {
      // SKUs built from colour ids retired in the brand-safe rename still resolve.
      const item = await env.db.svcInventorySku.findUnique({ where: { sku: canonicalSku(sku) } });
      return item ? json(200, item) : problem(404, 'sku_not_found', 'Unknown SKU.');
    },
  ],
  [
    'POST',
    /^\/v1\/trade-in\/quotes$/,
    async (req, _p, env) => {
      const b = (req.body ?? {}) as { modelId?: string; condition?: string };
      const price = await env.db.svcTradeInPrice.findUnique({ where: { modelId: String(b.modelId) } });
      if (!price) return problem(422, 'model_not_accepted', 'We do not accept that model for trade-in.');
      const c = CONDITION_FACTORS[String(b.condition)];
      if (!c) return problem(422, 'invalid_condition', 'Unknown device condition.');
      const creditCents = Math.max(c.floorCents, Math.round((price.valueCents * c.factor) / 100) * 100);
      const expires = env.now() + TRADE_IN_TTL_MS;
      const payload = Buffer.from(JSON.stringify({ m: b.modelId, c: b.condition, v: creditCents, e: expires })).toString('base64url');
      return json(201, { quoteId: `${payload}.${sign(payload)}`, modelId: b.modelId, condition: b.condition, creditCents, expiresAt: new Date(expires).toISOString() });
    },
  ],
  [
    'GET',
    /^\/v1\/trade-in\/quotes\/([^/]+)$/,
    async (_req, [id], env) => {
      const q = verifyQuote(id, env);
      if (!q) return problem(404, 'quote_not_found', 'Unknown trade-in quote.');
      if (q.expired) return problem(410, 'quote_expired', 'This trade-in quote has expired. Get a new one.');
      return json(200, { quoteId: id, ...q });
    },
  ],
  [
    'POST',
    /^\/v1\/reservations$/,
    async (req, _p, env) =>
      withIdempotency(env, 'inventory:reserve', header(req, 'idempotency-key'), async () => {
        const sku = canonicalSku(String((req.body as { sku?: string })?.sku));
        if (fault(req) === 'REJECT') return problem(409, 'out_of_stock', 'That phone just sold out (demo fault).');
        const updated = await env.db.svcInventorySku.updateMany({ where: { sku, stock: { gt: 0 } }, data: { stock: { decrement: 1 } } });
        if (updated.count === 0) {
          const exists = await env.db.svcInventorySku.findUnique({ where: { sku } });
          return exists ? problem(409, 'out_of_stock', 'That phone is out of stock in this colour and size.') : problem(404, 'sku_not_found', 'Unknown SKU.');
        }
        // A SKU that sells is restocked before it runs out; one listed as sold out (stock 0) stays so.
        await env.db.svcInventorySku.updateMany({ where: { sku, stock: { lt: RESTOCK_BELOW } }, data: { stock: { increment: RESTOCK_UNITS } } });
        return json(201, { reservationId: shortId('rsv'), sku });
      }),
  ],
  [
    'POST',
    /^\/v1\/reservations\/release$/,
    async (req, _p, env) => {
      const sku = canonicalSku(String((req.body as { sku?: string })?.sku));
      await env.db.svcInventorySku.updateMany({ where: { sku }, data: { stock: { increment: 1 } } });
      return json(200, { released: true });
    },
  ],
  [
    'POST',
    /^\/v1\/shipments$/,
    async (req, _p, env) =>
      withIdempotency(env, 'inventory:shipment', header(req, 'idempotency-key'), async () => {
        const kind = String((req.body as { kind?: string })?.kind ?? 'SIM');
        if (!['SIM', 'DEVICE', 'PICKUP'].includes(kind)) return problem(422, 'invalid_kind', 'Unknown shipment kind.');
        const s = await env.db.svcShipment.create({ data: { id: shortId('shp'), kind } });
        return json(201, shipmentView(s, env));
      }),
  ],
  [
    'GET',
    /^\/v1\/shipments\/([^/]+)$/,
    async (_req, [id], env) => {
      const s = await env.db.svcShipment.findUnique({ where: { id } });
      return s ? json(200, shipmentView(s, env)) : problem(404, 'shipment_not_found', 'Unknown shipment.');
    },
  ],
  [
    'GET',
    /^\/v1\/imei\/(\d{15})$/,
    async (_req, [imei]) => {
      const tac = KNOWN_TACS[imei.slice(0, 8)];
      return json(200, tac ? { imei, ...tac, reason: tac.reason ?? null } : { imei, model: 'Unknown phone', compatible: true, esim: false, reason: null });
    },
  ],
];

export const inventoryService = createService('inventory', routes);
