import { Adapter } from './base';

export type EsimJobStatus = 'REQUESTED' | 'DOWNLOADING' | 'INSTALLED' | 'FAILED';
export interface EsimJob {
  jobId: string;
  iccid: string;
  activationCode: string;
  status: EsimJobStatus;
  failureReason: string | null;
  progress: number;
  updatedAt: string;
}

export class EsimAdapter extends Adapter {
  async requestProfile(idempotencyKey: string): Promise<EsimJob> {
    return this.unwrap(await this.send<EsimJob>({ method: 'POST', path: '/v1/profiles', body: {} }, { idempotencyKey }));
  }

  async getProfile(jobId: string): Promise<EsimJob> {
    return this.unwrap(await this.send<EsimJob>({ method: 'GET', path: `/v1/profiles/${encodeURIComponent(jobId)}` }));
  }

  /** Batched read, used by a DataLoader so a list of orders makes one downstream call. */
  async getProfiles(jobIds: readonly string[]): Promise<EsimJob[]> {
    const res = await this.send<{ items: EsimJob[] }>({ method: 'POST', path: '/v1/profiles:batchGet', body: { ids: jobIds } }, { safe: true });
    return this.unwrap(res).items;
  }
}
