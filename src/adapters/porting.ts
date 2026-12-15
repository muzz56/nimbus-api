import { Adapter } from './base';

export type PortJobStatus = 'SUBMITTED' | 'VALIDATING' | 'APPROVED' | 'SCHEDULED' | 'COMPLETED' | 'REJECTED';
export interface PortJob {
  jobId: string;
  status: PortJobStatus;
  rejectReason: string | null;
  scheduledFor: string | null;
}

export class PortingAdapter extends Adapter {
  async checkEligibility(phoneNumber: string, kind: string): Promise<{ eligible: boolean; reason: string | null }> {
    return this.unwrap(await this.send({ method: 'POST', path: '/v1/eligibility', body: { phoneNumber, kind } }, { safe: true }));
  }

  async submit(
    input: { kind: string; phoneNumber: string; provider: string; accountNumber: string; pin: string; holderName: string },
    idempotencyKey: string,
  ): Promise<PortJob> {
    const res = await this.send<PortJob>({ method: 'POST', path: '/v1/ports', body: input }, { idempotencyKey });
    return this.unwrap(res, { not_eligible: 'NOT_ELIGIBLE' });
  }

  async getStatus(jobId: string): Promise<PortJob> {
    return this.unwrap(await this.send<PortJob>({ method: 'GET', path: `/v1/ports/${encodeURIComponent(jobId)}` }));
  }
}
