import type { ServiceName } from '../errors';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';

export interface ServiceRequest {
  method: HttpMethod;
  /** Path inside the service, e.g. /v1/charges */
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export interface ServiceResponse<T = any> {
  status: number;
  body: T;
  headers?: Record<string, string>;
}

/** How the gateway reaches a downstream service. In-process for the demo, HTTP when split out. */
export type Transport = (service: ServiceName, req: ServiceRequest) => Promise<ServiceResponse>;
