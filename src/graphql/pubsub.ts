import { createPubSub } from 'graphql-yoga';

/**
 * In-memory pub/sub, one per runtime instance. Mutations publish here so a subscriber on the
 * same instance hears about a change at once; subscribers also poll the source of truth, so
 * events from other serverless instances still arrive within one poll interval.
 */
export type Topics = {
  'order:changed': [orderId: string, payload: { at: number }];
  'esim:changed': [profileId: string, payload: { at: number }];
  'port:changed': [portRequestId: string, payload: { at: number }];
};

const g = globalThis as unknown as { __nimbusPubSub?: ReturnType<typeof createPubSub<Topics>> };
export const pubsub = (g.__nimbusPubSub ??= createPubSub<Topics>());
export type PubSub = typeof pubsub;
