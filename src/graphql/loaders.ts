import DataLoader from 'dataloader';
import type { AddOn, Device, EsimProfile, OrderEvent, Payment, PaymentMethod, Plan, Subscription, SubscriptionAddOn } from '@prisma/client';
import type { Adapters } from '../adapters';
import type { EsimJob } from '../adapters/esim';
import type { Sku } from '../adapters/inventory';
import type { Db } from '../db';

/** Batch by key, then return results in key order (DataLoader's contract). */
function byId<T extends { id: string }>(fetch: (ids: string[]) => Promise<T[]>) {
  return new DataLoader<string, T | null>(async (ids) => {
    const rows = await fetch([...ids]);
    const map = new Map(rows.map((r) => [r.id, r]));
    return ids.map((id) => map.get(id) ?? null);
  });
}

function groupBy<T, K extends string>(fetch: (keys: K[]) => Promise<T[]>, keyOf: (row: T) => K) {
  return new DataLoader<K, T[]>(async (keys) => {
    const rows = await fetch([...keys]);
    const map = new Map<K, T[]>();
    for (const r of rows) {
      const k = keyOf(r);
      map.set(k, [...(map.get(k) ?? []), r]);
    }
    return keys.map((k) => map.get(k) ?? []);
  });
}

/**
 * One set of loaders per request, so caching never leaks between customers.
 * Each loader turns N field resolutions into one query (or one downstream call).
 */
export function createLoaders(db: Db, adapters: () => Adapters) {
  return {
    plan: byId<Plan>((ids) => db.plan.findMany({ where: { id: { in: ids } } })),
    addOn: byId<AddOn>((ids) => db.addOn.findMany({ where: { id: { in: ids } } })),
    device: byId<Device>((ids) => db.device.findMany({ where: { id: { in: ids } } })),
    paymentMethod: byId<PaymentMethod>((ids) => db.paymentMethod.findMany({ where: { id: { in: ids } } })),
    payment: byId<Payment>((ids) => db.payment.findMany({ where: { id: { in: ids } } })),
    subscriptionsByAccount: groupBy<Subscription, string>(
      (ids) => db.subscription.findMany({ where: { accountId: { in: ids }, status: { not: 'CANCELLED' } }, orderBy: { createdAt: 'asc' } }),
      (s) => s.accountId,
    ),
    addOnsBySubscription: groupBy<SubscriptionAddOn, string>(
      (ids) => db.subscriptionAddOn.findMany({ where: { subscriptionId: { in: ids }, expiresAt: { gt: new Date() } }, orderBy: { purchasedAt: 'desc' } }),
      (a) => a.subscriptionId,
    ),
    eventsByOrder: groupBy<OrderEvent, string>(
      (ids) => db.orderEvent.findMany({ where: { orderId: { in: ids } }, orderBy: { at: 'asc' } }),
      (e) => e.orderId,
    ),
    esimByOrder: new DataLoader<string, EsimProfile | null>(async (orderIds) => {
      const rows = await db.esimProfile.findMany({ where: { orderId: { in: [...orderIds] } }, orderBy: { createdAt: 'asc' } });
      const map = new Map(rows.map((r) => [r.orderId!, r])); // newest wins
      return orderIds.map((id) => map.get(id) ?? null);
    }),
    /** Downstream batching: every Device.variants in one query becomes a single inventory call. */
    skusByDevice: new DataLoader<string, Sku[]>(async (deviceIds) => {
      const items = await adapters().inventory.getSkus(deviceIds);
      return deviceIds.map((id) => items.filter((s) => s.deviceId === id));
    }),
    esimJob: new DataLoader<string, EsimJob | null>(async (jobIds) => {
      const items = await adapters().esim.getProfiles(jobIds);
      const map = new Map(items.map((j) => [j.jobId, j]));
      return jobIds.map((id) => map.get(id) ?? null);
    }),
  };
}

export type Loaders = ReturnType<typeof createLoaders>;
