import type { ServiceName } from '../errors';
import { esimService } from './esim';
import type { ServiceHandler } from './kit';
import { inventoryService } from './inventory';
import { notificationsService } from './notifications';
import { paymentsService } from './payments';
import { portingService } from './porting';

export const SERVICES: Record<ServiceName, ServiceHandler> = {
  payments: paymentsService,
  esim: esimService,
  porting: portingService,
  inventory: inventoryService,
  notifications: notificationsService,
};

export const SERVICE_NAMES = Object.keys(SERVICES) as ServiceName[];
