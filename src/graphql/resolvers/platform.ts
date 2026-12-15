import { getConfig } from '../../config';
import { resetCustomerData } from '../../domain/demo';
import { gqlError, type ServiceName } from '../../errors';
import { SERVICE_NAMES } from '../../services';
import { requireCustomer, type GraphQLContext } from '../context';

export function serviceHealth(ctx: Pick<GraphQLContext, 'clients' | 'customer'>) {
  return SERVICE_NAMES.map((name) => {
    const client = ctx.clients[name];
    const faults = (ctx.customer?.demoFaults ?? {}) as Record<string, string>;
    const key = faults[name] && faults[name] !== 'NONE' && ctx.customer ? `demo:${ctx.customer.id}` : 'shared';
    const snap = client.breaker(key).snapshot();
    return {
      service: name.toUpperCase(),
      breaker: snap.state,
      consecutiveFailures: snap.failures,
      retryAfterSeconds: Math.ceil(snap.retryAfterMs / 1000),
      timeoutMs: client.opts.timeoutMs,
      retries: client.opts.retries,
    };
  });
}

export async function databaseOk(ctx: Pick<GraphQLContext, 'db'>) {
  try {
    await ctx.db.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

export const platformQueries = {
  health: async (_: unknown, __: unknown, ctx: GraphQLContext) => {
    const database = await databaseOk(ctx);
    return { ok: database, database, version: getConfig().commit, demoMode: getConfig().demoMode, time: new Date(), services: serviceHealth(ctx) };
  },
  serviceHealth: (_: unknown, __: unknown, ctx: GraphQLContext) => serviceHealth(ctx),
};

export const platformMutations = {
  resetDemoData: async (_: unknown, __: unknown, ctx: GraphQLContext) => {
    const customer = requireCustomer(ctx);
    const updated = await resetCustomerData(ctx.db, customer);
    ctx.log.info({ event: 'demo_reset' }, 'customer reset their demo data');
    return updated;
  },

  setServiceFault: async (_: unknown, args: { service: string; mode: string }, ctx: GraphQLContext) => {
    const customer = requireCustomer(ctx);
    if (!getConfig().demoMode) throw gqlError('DEMO_ONLY', 'Fault injection is only available in demo mode.');
    const service = args.service.toLowerCase() as ServiceName;
    const faults = { ...((customer.demoFaults ?? {}) as Record<string, string>), [service]: args.mode };
    if (args.mode === 'NONE') {
      delete faults[service];
      // Clearing a fault also resets that customer's private breaker.
      ctx.clients[service].breaker(`demo:${customer.id}`).onSuccess();
    }
    const updated = await ctx.db.customer.update({ where: { id: customer.id }, data: { demoFaults: faults } });
    return Object.entries(updated.demoFaults as Record<string, string>).map(([s, mode]) => ({ service: s.toUpperCase(), mode }));
  },
};
