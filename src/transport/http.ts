import { createHmac } from 'node:crypto';
import { getConfig } from '../config';
import type { Transport } from './types';

/** Shared secret the gateway sends to /api/mock/*, derived from JWT_SECRET. */
export const internalServiceKey = () => createHmac('sha256', getConfig().jwtSecret).update('nimbus-mock-services').digest('hex').slice(0, 32);

/** Calls the mock services over real HTTP (the /api/mock/<service>/... serverless route). */
export function createHttpTransport(baseUrl = getConfig().serviceBaseUrl): Transport {
  return async (service, req) => {
    const res = await fetch(`${baseUrl}/api/mock/${service}${req.path}`, {
      method: req.method,
      headers: { 'content-type': 'application/json', 'x-service-key': internalServiceKey(), ...req.headers },
      body: req.body === undefined ? undefined : JSON.stringify(req.body),
      signal: req.signal,
    });
    const text = await res.text();
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => (headers[k] = v));
    return { status: res.status, body: text ? JSON.parse(text) : null, headers };
  };
}
