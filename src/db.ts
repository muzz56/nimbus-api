import { PrismaClient } from '@prisma/client';

/**
 * One PrismaClient per runtime instance. Serverless instances are reused between
 * invocations, so keep it on globalThis instead of creating one per request.
 */
const globalForPrisma = globalThis as unknown as { __nimbusPrisma?: PrismaClient };

export function getPrisma(): PrismaClient {
  if (!globalForPrisma.__nimbusPrisma) {
    globalForPrisma.__nimbusPrisma = new PrismaClient({
      log: process.env.PRISMA_LOG ? ['query', 'warn', 'error'] : ['warn', 'error'],
    });
  }
  return globalForPrisma.__nimbusPrisma;
}

export type Db = PrismaClient;
