import type { Customer } from '@prisma/client';
import type { GraphQLContext } from '../graphql/context';

/**
 * Records an in-app notification and asks the notifications service to email it.
 * A notification failure never fails the business operation that triggered it.
 */
export async function notify(
  ctx: Pick<GraphQLContext, 'db' | 'adapters' | 'log'>,
  customer: Pick<Customer, 'id' | 'email'>,
  n: { title: string; body: string; template: string; data?: object },
) {
  let providerMessageId: string | null = null;
  try {
    const res = await ctx.adapters.notifications.notify({ channel: 'EMAIL', recipient: customer.email, template: n.template, data: n.data });
    providerMessageId = res.messageId;
  } catch (err) {
    ctx.log.warn({ err: (err as Error).message, template: n.template }, 'notification send failed; in-app copy kept');
  }
  await ctx.db.notification.create({
    data: { customerId: customer.id, channel: 'IN_APP', title: n.title, body: n.body, providerMessageId },
  });
}
