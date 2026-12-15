import { syncEsim, syncOrder } from '../../domain/sync';
import { requireCustomer, type GraphQLContext } from '../context';
import { accountMutations } from './account';
import { activationMutations, activationQueries } from './activation';
import { authMutations } from './auth';
import { catalogQueries } from './catalog';
import { platformMutations, platformQueries } from './platform';
import { portingMutations, portingQueries } from './porting';
import { realtimeResolvers } from './realtime';
import { typeResolvers } from './types';
import { upgradeMutations, upgradeQueries } from './upgrade';

export const resolvers = {
  ...typeResolvers,
  Query: {
    ...platformQueries,
    ...catalogQueries,
    ...activationQueries,
    ...upgradeQueries,
    ...portingQueries,
    me: (_: unknown, __: unknown, ctx: GraphQLContext) => ctx.customer,
    order: async (_: unknown, { id }: { id: string }, ctx: GraphQLContext) => {
      const customer = requireCustomer(ctx);
      // Scoped by owner: another customer's order id resolves to null, never an error that leaks it exists.
      const o = await ctx.db.order.findFirst({ where: { id, customerId: customer.id } });
      return o ? syncOrder(ctx, o) : null;
    },
    esimProfile: async (_: unknown, { id }: { id: string }, ctx: GraphQLContext) => {
      const customer = requireCustomer(ctx);
      const p = await ctx.db.esimProfile.findFirst({ where: { id, customerId: customer.id } });
      return p ? syncEsim(ctx, p) : null;
    },
  },
  Mutation: {
    ...authMutations,
    ...activationMutations,
    ...accountMutations,
    ...upgradeMutations,
    ...portingMutations,
    ...platformMutations,
  },
  Realtime: realtimeResolvers,
};
