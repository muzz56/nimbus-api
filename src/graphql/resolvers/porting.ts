/** Number port-in: eligibility → submit → async status (SUBMITTED … COMPLETED or REJECTED). */
import { syncPort } from '../../domain/sync';
import { requireCustomer, type GraphQLContext } from '../context';
import { as, asResult, reject } from '../results';
import { parse, portRequest } from '../validation';

export const portingQueries = {
  portRequest: async (_: unknown, { id }: { id: string }, ctx: GraphQLContext) => {
    const customer = requireCustomer(ctx);
    const p = await ctx.db.portRequest.findFirst({ where: { id, customerId: customer.id } });
    return p ? syncPort(ctx, p) : null;
  },
};

export const portingMutations = {
  submitPortRequest: (_: unknown, { input }: { input: unknown }, ctx: GraphQLContext) =>
    asResult(['PortRequest', 'ValidationError', 'NotEligibleError', 'ServiceUnavailableError'], async () => {
      const customer = requireCustomer(ctx);
      const parsed = parse(portRequest, input);
      if (!parsed.ok) return parsed.error;
      const i = parsed.data;

      const already = await ctx.db.subscription.findFirst({ where: { phoneNumber: i.phoneNumber, status: { in: ['ACTIVE', 'SUSPENDED'] } } });
      if (already) throw reject('NOT_ELIGIBLE', 'This number is already with Nimbus.');
      const open = await ctx.db.portRequest.findFirst({ where: { customerId: customer.id, phoneNumber: i.phoneNumber, status: { notIn: ['COMPLETED', 'REJECTED'] } } });
      if (open) return as('PortRequest', await syncPort(ctx, open));
      if (i.subscriptionId) {
        const sub = await ctx.db.subscription.findFirst({ where: { id: i.subscriptionId, account: { customerId: customer.id } } });
        if (!sub) throw reject('VALIDATION', 'Choose one of your lines.', { field: 'subscriptionId' });
      }

      const job = await ctx.adapters.porting.submit(
        { kind: i.kind, phoneNumber: i.phoneNumber, provider: i.provider, accountNumber: i.accountNumber, pin: i.pin, holderName: i.holderName },
        `port:${customer.id}:${i.idempotencyKey}`,
      );
      // The same idempotency key returns the same job: reuse its row instead of duplicating it.
      const known = await ctx.db.portRequest.findFirst({ where: { customerId: customer.id, providerJobId: job.jobId } });
      if (known) return as('PortRequest', await syncPort(ctx, known));
      // The transfer PIN went to the porting service only; it is never stored here.
      const port = await ctx.db.portRequest.create({
        data: {
          customerId: customer.id,
          kind: i.kind,
          phoneNumber: i.phoneNumber,
          provider: i.provider,
          accountNumber: `••••${i.accountNumber.slice(-4)}`,
          holderName: i.holderName,
          status: job.status,
          providerJobId: job.jobId,
          subscriptionId: i.subscriptionId ?? null,
        },
      });
      ctx.log.info({ event: 'port_submitted', portRequestId: port.id, kind: i.kind }, 'port request submitted');
      return as('PortRequest', port);
    }),
};
