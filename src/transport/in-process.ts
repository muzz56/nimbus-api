import { getConfig } from '../config';
import type { Db } from '../db';
import { SERVICES } from '../services';
import { abortableSleep } from '../services/kit';
import type { Transport } from './types';

/**
 * Calls a mock service in the same process, but behaves like a network hop:
 * bodies are serialised, latency is simulated and the abort signal is honoured.
 */
export function createInProcessTransport(getDb: () => Db, opts: { latencyMs?: number; now?: () => number } = {}): Transport {
  return async (service, req) => {
    const latency = opts.latencyMs ?? getConfig().serviceLatencyMs;
    if (latency > 0) await abortableSleep(latency, req.signal);
    const handler = SERVICES[service];
    const res = await handler(
      { ...req, body: req.body === undefined ? undefined : JSON.parse(JSON.stringify(req.body)) },
      { db: getDb(), scale: getConfig().timelineScale, now: opts.now ?? Date.now },
    );
    return JSON.parse(JSON.stringify(res));
  };
}
