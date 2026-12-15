import { getConfig } from '../config';
import { getPrisma } from '../db';
import type { ServiceName } from '../errors';
import { logger } from '../logger';
import { ServiceClient, type ServiceClientOptions } from '../resilience/service-client';
import { createHttpTransport } from '../transport/http';
import { createInProcessTransport } from '../transport/in-process';
import type { Transport } from '../transport/types';
import type { CallScope } from './base';
import { EsimAdapter } from './esim';
import { InventoryAdapter } from './inventory';
import { NotificationsAdapter } from './notifications';
import { PaymentsAdapter } from './payments';
import { PortingAdapter } from './porting';

/** Per-service resilience settings. Payments get a longer timeout; notifications fail fast. */
export const SERVICE_POLICIES: Record<ServiceName, Omit<ServiceClientOptions, 'sleep' | 'random' | 'now'>> = {
  payments: { timeoutMs: 4000, retries: 2, baseDelayMs: 200, maxDelayMs: 2000, failureThreshold: 5, cooldownMs: 20_000 },
  esim: { timeoutMs: 2500, retries: 2, baseDelayMs: 150, maxDelayMs: 1500, failureThreshold: 5, cooldownMs: 15_000 },
  porting: { timeoutMs: 2500, retries: 2, baseDelayMs: 150, maxDelayMs: 1500, failureThreshold: 5, cooldownMs: 15_000 },
  inventory: { timeoutMs: 2000, retries: 2, baseDelayMs: 100, maxDelayMs: 1000, failureThreshold: 5, cooldownMs: 10_000 },
  notifications: { timeoutMs: 1500, retries: 1, baseDelayMs: 100, maxDelayMs: 500, failureThreshold: 3, cooldownMs: 30_000 },
};

export type ServiceClients = Record<ServiceName, ServiceClient>;

export function createServiceClients(transport: Transport, overrides: Partial<ServiceClientOptions> = {}): ServiceClients {
  const make = (name: ServiceName) => new ServiceClient(name, transport, { ...SERVICE_POLICIES[name], ...overrides }, logger.child({ component: 'adapter' }));
  return {
    payments: make('payments'),
    esim: make('esim'),
    porting: make('porting'),
    inventory: make('inventory'),
    notifications: make('notifications'),
  };
}

let shared: ServiceClients | undefined;

/** Clients (and their circuit breakers) live as long as the runtime instance. */
export function getServiceClients(): ServiceClients {
  if (!shared) {
    const transport = getConfig().serviceTransport === 'http' ? createHttpTransport() : createInProcessTransport(getPrisma);
    shared = createServiceClients(transport);
  }
  return shared;
}

export function createAdapters(clients: ServiceClients, scope: CallScope) {
  return {
    payments: new PaymentsAdapter(clients.payments, scope),
    esim: new EsimAdapter(clients.esim, scope),
    porting: new PortingAdapter(clients.porting, scope),
    inventory: new InventoryAdapter(clients.inventory, scope),
    notifications: new NotificationsAdapter(clients.notifications, scope),
  };
}

export type Adapters = ReturnType<typeof createAdapters>;
