import { DomainRejection, ServiceError } from '../errors';
import type { CallOptions, ServiceClient } from '../resilience/service-client';
import type { ServiceRequest, ServiceResponse } from '../transport/types';

/** Per-request scope: which customer is calling, and any demo faults they switched on. */
export interface CallScope {
  customerId?: string;
  faults?: Record<string, string>;
  requestId?: string;
}

export abstract class Adapter {
  constructor(
    protected readonly client: ServiceClient,
    protected readonly scope: CallScope = {},
  ) {}

  protected async send<T>(req: ServiceRequest, opts: CallOptions = {}): Promise<ServiceResponse<T>> {
    const fault = this.scope.faults?.[this.client.service] ?? 'NONE';
    return this.client.call<T>(req, {
      ...opts,
      fault,
      requestId: this.scope.requestId,
      // A customer's demo outage gets its own breaker so it never trips the shared one.
      breakerKey: fault !== 'NONE' && this.scope.customerId ? `demo:${this.scope.customerId}` : 'shared',
    });
  }

  /** 2xx → body. 4xx with a business code → DomainRejection. Anything else → ServiceError. */
  protected unwrap<T>(res: ServiceResponse<T>, rejections: Record<string, string> = {}): T {
    if (res.status >= 200 && res.status < 300) return res.body;
    const body = (res.body ?? {}) as { code?: string; message?: string; [k: string]: unknown };
    if (res.status >= 400 && res.status < 500 && body.code) {
      const { code, message, ...details } = body;
      const mapped = rejections[code] ?? (res.status === 404 ? 'NOT_FOUND' : 'REJECTED');
      throw new DomainRejection(mapped, message ?? 'Request rejected', { ...details, upstreamCode: code });
    }
    throw new ServiceError(this.client.service, 'bad_response', `Unexpected ${res.status} from ${this.client.service}`);
  }
}
