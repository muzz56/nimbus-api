/**
 * Subscriptions over SSE. Each stream yields the current state, then every change, and ends
 * at a terminal state or after SUBSCRIPTION_MAX_SECONDS (serverless functions have a time
 * limit). Changes are detected two ways: an in-memory pub/sub wake-up from mutations on the
 * same instance, and a server-side poll of the source of truth for everything else.
 */
import { Repeater } from 'graphql-yoga';
import { getConfig } from '../../config';
import { syncEsim, syncOrder, syncPort, isTerminalOrder } from '../../domain/sync';
import { gqlError } from '../../errors';
import { requireCustomer, type GraphQLContext } from '../context';
import type { Topics } from '../pubsub';

interface WatchOptions<T> {
  ctx: GraphQLContext;
  topic: keyof Topics;
  id: string;
  load: () => Promise<T | null>;
  fingerprint: (v: T) => string;
  isTerminal: (v: T) => boolean;
}

export function watch<T>({ ctx, topic, id, load, fingerprint, isTerminal }: WatchOptions<T>) {
  const { subscriptionMaxSeconds, subscriptionPollMs } = getConfig();
  return new Repeater<T>(async (push, stop) => {
    const deadline = Date.now() + subscriptionMaxSeconds * 1000;
    const waker: { fn: (() => void) | null } = { fn: null };
    const iterator = ctx.pubsub.subscribe(topic, id)[Symbol.asyncIterator]();
    let listening = true;
    (async () => {
      while (listening) {
        const r = await iterator.next();
        if (r.done) break;
        waker.fn?.();
      }
    })().catch(() => null);

    let last = '';
    try {
      while (Date.now() < deadline) {
        // Loaders cache per request; a long-lived stream must see fresh data each time.
        ctx.loaders.esimJob.clearAll();
        ctx.loaders.esimByOrder.clearAll();
        ctx.loaders.eventsByOrder.clearAll();
        const value = await load();
        if (!value) throw gqlError('NOT_FOUND', 'Not found.');
        const fp = fingerprint(value);
        if (fp !== last) {
          last = fp;
          await push(value);
        }
        if (isTerminal(value)) break;
        await Promise.race([
          new Promise<void>((r) => setTimeout(r, subscriptionPollMs)),
          new Promise<void>((r) => (waker.fn = r)),
          stop,
        ]);
        waker.fn = null;
      }
    } catch (err) {
      stop(err as Error);
      return;
    } finally {
      listening = false;
      await iterator.return?.();
    }
    stop();
  });
}

export const realtimeResolvers = {
  orderUpdated: {
    subscribe: (_: unknown, { orderId }: { orderId: string }, ctx: GraphQLContext) => {
      const customer = requireCustomer(ctx);
      return watch({
        ctx,
        topic: 'order:changed',
        id: orderId,
        load: async () => {
          const o = await ctx.db.order.findFirst({ where: { id: orderId, customerId: customer.id } });
          return o ? syncOrder(ctx, o) : null;
        },
        fingerprint: (o) => `${o.status}|${o.updatedAt.toISOString()}`,
        isTerminal: (o) => isTerminalOrder(o.status),
      });
    },
    resolve: (o: unknown) => o,
  },
  esimProfileUpdated: {
    subscribe: (_: unknown, { profileId }: { profileId: string }, ctx: GraphQLContext) => {
      const customer = requireCustomer(ctx);
      return watch({
        ctx,
        topic: 'esim:changed',
        id: profileId,
        load: async () => {
          const p = await ctx.db.esimProfile.findFirst({ where: { id: profileId, customerId: customer.id } });
          return p ? syncEsim(ctx, p) : null;
        },
        fingerprint: (p) => p.status,
        isTerminal: (p) => p.status === 'INSTALLED' || p.status === 'FAILED',
      });
    },
    resolve: (p: unknown) => p,
  },
  portRequestUpdated: {
    subscribe: (_: unknown, { portRequestId }: { portRequestId: string }, ctx: GraphQLContext) => {
      const customer = requireCustomer(ctx);
      return watch({
        ctx,
        topic: 'port:changed',
        id: portRequestId,
        load: async () => {
          const p = await ctx.db.portRequest.findFirst({ where: { id: portRequestId, customerId: customer.id } });
          return p ? syncPort(ctx, p) : null;
        },
        fingerprint: (p) => p.status,
        isTerminal: (p) => p.status === 'COMPLETED' || p.status === 'REJECTED',
      });
    },
    resolve: (p: unknown) => p,
  },
};
