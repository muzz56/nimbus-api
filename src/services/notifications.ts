/** Mock notifications provider: records messages in an outbox and returns a message id. */
import { createService, json, problem, shortId, type Route } from './kit';

const CHANNELS = ['EMAIL', 'SMS', 'PUSH'];

const routes: Route[] = [
  [
    'POST',
    /^\/v1\/messages$/,
    async (req, _p, env) => {
      const b = (req.body ?? {}) as { channel?: string; recipient?: string; template?: string; data?: object };
      if (!CHANNELS.includes(String(b.channel))) return problem(422, 'invalid_channel', 'Unknown channel.');
      if (!b.recipient || !b.template) return problem(422, 'invalid_message', 'recipient and template are required.');
      const id = shortId('msg');
      await env.db.svcNotification.create({ data: { id, channel: String(b.channel), recipient: b.recipient, template: b.template, payload: b.data ?? {} } });
      return json(202, { messageId: id });
    },
  ],
];

export const notificationsService = createService('notifications', routes);
