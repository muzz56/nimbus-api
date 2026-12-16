/**
 * Async downstream state (eSIM downloads, number ports, shipments) is pulled, not pushed:
 * serverless functions cannot run background workers, so whenever the gateway reads an
 * order, eSIM profile or port request that is not finished, it asks the owning service
 * for the latest status, stores any change, fires side effects once, and publishes it.
 *
 * Side effects run only for the caller whose conditional update wins, so two concurrent
 * readers never activate a line or send a notification twice.
 */
import type { EsimProfile, Order, OrderStatus, PortRequest, Prisma } from '@prisma/client';
import { getConfig } from '../config';
import { DomainRejection, ServiceError } from '../errors';
import { AREA_CODES } from './fixtures';
import type { GraphQLContext } from '../graphql/context';
import { notify } from './notify';

type Ctx = Pick<GraphQLContext, 'db' | 'adapters' | 'loaders' | 'log' | 'pubsub'>;

export const ORDER_FLOW: OrderStatus[] = ['PLACED', 'PROCESSING', 'SHIPPED', 'READY_FOR_PICKUP', 'DELIVERED', 'COMPLETED'];
export const TERMINAL_ORDER: OrderStatus[] = ['COMPLETED', 'FAILED', 'CANCELLED'];
export const isTerminalOrder = (s: OrderStatus) => TERMINAL_ORDER.includes(s);

const ORDER_NOTES: Record<OrderStatus, string> = {
  PLACED: 'Order placed',
  PROCESSING: 'We are getting your order ready',
  SHIPPED: 'On its way',
  READY_FOR_PICKUP: 'Ready for pickup at the store',
  DELIVERED: 'Delivered',
  COMPLETED: 'All done',
  FAILED: 'Something went wrong',
  CANCELLED: 'Cancelled',
};

export interface OrderDetails {
  simOption?: 'ESIM' | 'SHIP' | 'HAVE_SIM';
  subscriptionId?: string;
  sku?: string;
  esimAttempt?: number;
  storeId?: string;
  /** Activation: a number the customer chose. */
  phoneNumber?: string | null;
  financing?: boolean;
  months?: number;
  monthlyDeviceCents?: number;
  [k: string]: unknown;
}

const swallow = (ctx: Ctx, what: string) => (err: unknown) => {
  if (err instanceof ServiceError || err instanceof DomainRejection) {
    ctx.log.warn({ err: err.message, what }, 'downstream not reachable during sync; will retry on next read');
    return null;
  }
  throw err;
};

// ------------------------------------------------------------------ eSIM

export async function syncEsim(ctx: Ctx, profile: EsimProfile): Promise<EsimProfile> {
  if (profile.status === 'INSTALLED' || profile.status === 'FAILED') return profile;
  const job = await ctx.loaders.esimJob.load(profile.providerJobId).catch(swallow(ctx, 'esim'));
  if (!job || job.status === profile.status) return profile;

  const won = await ctx.db.esimProfile.updateMany({
    where: { id: profile.id, status: profile.status },
    data: { status: job.status, failureReason: job.failureReason },
  });
  const updated = await ctx.db.esimProfile.findUniqueOrThrow({ where: { id: profile.id } });
  if (updated.orderId) ctx.loaders.esimByOrder.clear(updated.orderId).prime(updated.orderId, updated);
  if (won.count === 1) {
    ctx.pubsub.publish('esim:changed', profile.id, { at: Date.now() });
    if (updated.orderId) ctx.pubsub.publish('order:changed', updated.orderId, { at: Date.now() });
    if (job.status === 'INSTALLED' || job.status === 'FAILED') {
      const customer = await ctx.db.customer.findUniqueOrThrow({ where: { id: profile.customerId } });
      await notify(ctx, customer, job.status === 'INSTALLED'
        ? { title: 'Your eSIM is ready', body: 'Your Nimbus eSIM is installed. You are connected.', template: 'esim_installed' }
        : { title: 'eSIM download failed', body: job.failureReason ?? 'Try installing your eSIM again.', template: 'esim_failed' });
    }
  }
  return updated;
}

// ------------------------------------------------------------------ number porting

export async function syncPort(ctx: Ctx, port: PortRequest): Promise<PortRequest> {
  if (port.status === 'COMPLETED' || port.status === 'REJECTED') return port;
  const job = await ctx.adapters.porting.getStatus(port.providerJobId).catch(swallow(ctx, 'porting'));
  if (!job || job.status === port.status) return port;

  const won = await ctx.db.portRequest.updateMany({
    where: { id: port.id, status: port.status },
    data: { status: job.status, rejectionReason: job.rejectReason },
  });
  const updated = await ctx.db.portRequest.findUniqueOrThrow({ where: { id: port.id } });
  if (won.count === 1) {
    ctx.pubsub.publish('port:changed', port.id, { at: Date.now() });
    const customer = await ctx.db.customer.findUniqueOrThrow({ where: { id: port.customerId } });
    if (job.status === 'COMPLETED') {
      if (port.subscriptionId)
        await ctx.db.subscription.updateMany({ where: { id: port.subscriptionId }, data: { phoneNumber: port.phoneNumber } });
      await notify(ctx, customer, { title: 'Your number is now with Nimbus', body: `Transfer of ${formatPhone(port.phoneNumber)} is complete.`, template: 'port_completed' });
    }
    if (job.status === 'REJECTED')
      await notify(ctx, customer, { title: 'Number transfer rejected', body: job.rejectReason ?? 'Your previous provider rejected the transfer.', template: 'port_rejected' });
  }
  return updated;
}

// ------------------------------------------------------------------ orders

/** Requests an eSIM profile for an activation order (idempotent per attempt). */
export async function provisionEsim(ctx: Ctx, order: Order, attempt: number) {
  const job = await ctx.adapters.esim.requestProfile(`esim:${order.id}:${attempt}`);
  return ctx.db.esimProfile.create({
    data: {
      customerId: order.customerId,
      orderId: order.id,
      iccid: job.iccid,
      activationCode: job.activationCode,
      status: job.status,
      providerJobId: job.jobId,
    },
  });
}

/** Where the downstream systems say the order is now. */
async function targetStatus(ctx: Ctx, order: Order): Promise<{ status: OrderStatus; patch?: Prisma.OrderUpdateInput }> {
  const details = order.details as OrderDetails;

  const esimInstalled = async () => {
    let profile = await ctx.loaders.esimByOrder.load(order.id);
    if (!profile) {
      // The provisioning call failed when the order was placed: try again with the same key.
      profile = await provisionEsim(ctx, order, details.esimAttempt ?? 1).catch(swallow(ctx, 'esim-provision'));
      if (!profile) return false;
    }
    profile = await syncEsim(ctx, profile);
    return profile.status === 'INSTALLED';
  };

  if (order.type === 'ACTIVATION' && details.simOption === 'ESIM' && !details.sku) {
    return { status: (await esimInstalled()) ? 'COMPLETED' : 'PROCESSING' };
  }

  if (order.type === 'ACTIVATION' && details.simOption === 'HAVE_SIM' && !details.sku) {
    // Network activation of a SIM the customer already has: no shipment, done in seconds.
    return { status: Date.now() - order.placedAt.getTime() > 3000 * getConfig().timelineScale ? 'COMPLETED' : 'PROCESSING' };
  }

  // Everything else ships or waits for pickup (an activation with a phone ships the phone).
  let shipmentId = order.shipmentId;
  let patch: Prisma.OrderUpdateInput | undefined;
  if (!shipmentId) {
    const kind = details.storeId ? 'PICKUP' : details.sku ? 'DEVICE' : 'SIM';
    const created = await ctx.adapters.inventory.createShipment(kind, `ship:${order.id}`).catch(swallow(ctx, 'shipment'));
    if (!created) return { status: 'PROCESSING' };
    shipmentId = created.shipmentId;
    patch = { shipmentId };
  }
  const shipment = await ctx.adapters.inventory.getShipment(shipmentId).catch(swallow(ctx, 'shipment'));
  if (!shipment) return { status: order.status, patch };
  const map: Record<string, OrderStatus> = {
    LABEL_CREATED: 'PROCESSING',
    PREPARING: 'PROCESSING',
    IN_TRANSIT: 'SHIPPED',
    OUT_FOR_DELIVERY: 'SHIPPED',
    READY_FOR_PICKUP: 'READY_FOR_PICKUP',
    DELIVERED: 'COMPLETED',
    PICKED_UP: 'COMPLETED',
  };
  let status = map[shipment.status] ?? 'PROCESSING';
  // A phone with an eSIM activation: done once the phone arrives and the eSIM is installed.
  if (status === 'COMPLETED' && order.type === 'ACTIVATION' && details.simOption === 'ESIM' && !(await esimInstalled())) status = 'SHIPPED';
  return { status, patch };
}

export async function syncOrder(ctx: Ctx, order: Order): Promise<Order> {
  if (isTerminalOrder(order.status)) return order;
  const { status, patch } = await targetStatus(ctx, order);
  if (status === order.status) {
    return patch ? ctx.db.order.update({ where: { id: order.id }, data: patch }) : order;
  }

  // Record every step between the old and new status, so tracking shows a full timeline.
  const from = ORDER_FLOW.indexOf(order.status);
  const to = ORDER_FLOW.indexOf(status);
  const details = order.details as OrderDetails;
  const pickup = !!details.storeId;
  const ships = !pickup && (order.type === 'UPGRADE' || details.simOption === 'SHIP' || !!details.sku);
  const steps = ORDER_FLOW.slice(from + 1, to + 1).filter((s) => {
    if (s === 'READY_FOR_PICKUP') return pickup;
    if (s === 'SHIPPED' || s === 'DELIVERED') return ships;
    return true;
  });

  const won = await ctx.db.order.updateMany({ where: { id: order.id, status: order.status }, data: { status, ...(patch?.shipmentId ? { shipmentId: patch.shipmentId as string } : {}) } });
  if (won.count === 1) {
    await ctx.db.orderEvent.createMany({
      data: steps.map((s, i) => ({ orderId: order.id, status: s, note: ORDER_NOTES[s], at: new Date(Date.now() + i) })),
      skipDuplicates: true,
    });
    ctx.loaders.eventsByOrder.clear(order.id);
    if (status === 'COMPLETED') await onOrderCompleted(ctx, order);
    ctx.pubsub.publish('order:changed', order.id, { at: Date.now() });
  }
  return ctx.db.order.findUniqueOrThrow({ where: { id: order.id } });
}

async function onOrderCompleted(ctx: Ctx, order: Order) {
  const customer = await ctx.db.customer.findUniqueOrThrow({ where: { id: order.customerId } });
  const details = order.details as OrderDetails;
  if (order.type === 'ACTIVATION' && details.subscriptionId) {
    const sub = await ctx.db.subscription.findUnique({ where: { id: details.subscriptionId } });
    if (sub && sub.status === 'PENDING_ACTIVATION') {
      const number = sub.phoneNumber ?? (await uniquePhoneNumber(ctx, (details.areaCode as string) ?? '206'));
      await ctx.db.subscription.update({
        where: { id: sub.id },
        data: { status: 'ACTIVE', activatedAt: new Date(), cycleStart: new Date(), phoneNumber: number, ...deviceOnLine(details) },
      });
      await ctx.db.simCard.updateMany({ where: { customerId: customer.id, status: 'ASSIGNED' }, data: { status: 'ACTIVE' } });
      await notify(ctx, customer, { title: 'Welcome to Nimbus', body: `Your line ${formatPhone(number)} is active.`, template: 'line_activated', data: { orderNumber: order.number } });
      return;
    }
  }
  if (order.type === 'UPGRADE') {
    if (details.subscriptionId) await ctx.db.subscription.updateMany({ where: { id: details.subscriptionId }, data: deviceOnLine(details) });
    await notify(ctx, customer, { title: 'Your new phone has arrived', body: `Order ${order.number} is complete. Enjoy your new phone.`, template: 'upgrade_completed' });
  }
}

/** Subscription columns for the phone an order delivered, or nothing if it had no phone. */
function deviceOnLine(details: OrderDetails) {
  if (!details.sku) return {};
  return {
    deviceSku: details.sku,
    deviceSince: new Date(),
    deviceMonthlyCents: details.financing ? (details.monthlyDeviceCents ?? null) : null,
    deviceMonths: details.financing ? (details.months ?? null) : null,
  };
}

// ------------------------------------------------------------------ phone numbers

/** 555-0100 to 555-0199 is reserved for fictional use: 100 numbers in each area code. */
const fictionalNumbers = (areaCode: string) => Array.from({ length: 100 }, (_, i) => `${areaCode}55501${String(i).padStart(2, '0')}`);
export const isFictionalNumber = (n: string) => /^[2-9]\d{2}55501\d{2}$/.test(n);

const shuffled = <T>(xs: T[]) => {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

/** Numbers on a line that is not cancelled, or held by someone's open quote. One query each. */
async function takenNumbers(ctx: Pick<Ctx, 'db'>, areaCodes: string[], exceptQuoteId?: string) {
  const byPrefix = areaCodes.map((ac) => ({ phoneNumber: { startsWith: `${ac}55501` } }));
  const [subs, quotes] = await Promise.all([
    ctx.db.subscription.findMany({ where: { status: { not: 'CANCELLED' }, OR: byPrefix }, select: { phoneNumber: true } }),
    ctx.db.quote.findMany({
      where: { status: 'OPEN', expiresAt: { gt: new Date() }, OR: byPrefix, ...(exceptQuoteId ? { id: { not: exceptQuoteId } } : {}) },
      select: { phoneNumber: true },
    }),
  ]);
  return new Set([...subs, ...quotes].map((r) => r.phoneNumber!));
}

/**
 * Up to `count` free numbers, from the requested area code first and then the others.
 * Expired demo sandboxes are deleted, so their numbers come back to the pool.
 */
export async function freePhoneNumbers(ctx: Pick<Ctx, 'db'>, areaCode: string, count: number) {
  const codes = [areaCode, ...AREA_CODES.filter((c) => c !== areaCode)];
  const taken = await takenNumbers(ctx, codes);
  const out: string[] = [];
  for (const ac of codes) {
    out.push(...shuffled(fictionalNumbers(ac).filter((n) => !taken.has(n))).slice(0, count - out.length));
    if (out.length >= count) break;
  }
  return out;
}

export async function isPhoneNumberFree(ctx: Pick<Ctx, 'db'>, n: string, exceptQuoteId?: string) {
  return !(await takenNumbers(ctx, [n.slice(0, 3)], exceptQuoteId)).has(n);
}

/** A free number for a new line. Never fails: if all 600 are taken, a demo line shares one. */
export async function uniquePhoneNumber(ctx: Pick<Ctx, 'db'>, areaCode: string) {
  const [n] = await freePhoneNumbers(ctx, areaCode, 1);
  return n ?? fictionalNumbers(areaCode)[Math.floor(Math.random() * 100)];
}

export const formatPhone = (d: string) => (d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : d);
