import { Adapter } from './base';

export class NotificationsAdapter extends Adapter {
  async notify(input: { channel: 'EMAIL' | 'SMS' | 'PUSH'; recipient: string; template: string; data?: object }): Promise<{ messageId: string }> {
    return this.unwrap(await this.send<{ messageId: string }>({ method: 'POST', path: '/v1/messages', body: input }, { safe: true }));
  }
}
