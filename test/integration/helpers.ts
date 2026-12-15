import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { createServiceClients } from '../../src/adapters';
import { MemoryRateLimiter } from '../../src/plugins/rate-limiter';
import { createInProcessTransport } from '../../src/transport/in-process';
import type { Transport } from '../../src/transport/types';
import { buildYoga } from '../../src/yoga';

export const db = new PrismaClient();

/** A fresh app: its own circuit breakers, an in-memory rate limiter and a call log of downstream requests. */
export function makeApp() {
  const calls: { service: string; method: string; path: string }[] = [];
  const inner = createInProcessTransport(() => db, { latencyMs: 0 });
  const transport: Transport = (service, req) => {
    calls.push({ service, method: req.method, path: req.path });
    return inner(service, req);
  };
  const clients = createServiceClients(transport, { sleep: async () => {} });
  const yoga = buildYoga({ db, clients, rateLimiter: new MemoryRateLimiter() });

  async function gql<T = any>(query: string, variables: Record<string, unknown> = {}, token?: string, headers: Record<string, string> = {}) {
    const res = await yoga.fetch('http://test/api/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.1', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      body: JSON.stringify({ query, variables }),
    });
    const json = (await res.json()) as { data?: T; errors?: { message: string; extensions?: Record<string, unknown> }[] };
    return { status: res.status, headers: res.headers, data: json.data as T, errors: json.errors };
  }

  /** Like gql but fails the test on GraphQL errors. */
  async function ok<T = any>(query: string, variables: Record<string, unknown> = {}, token?: string): Promise<T> {
    const r = await gql<T>(query, variables, token);
    if (r.errors?.length)
      throw new Error(r.errors.map((e) => `${e.extensions?.code}: ${e.message} ${(e.extensions?.originalError as { message?: string })?.message ?? ''}`).join('; '));
    return r.data;
  }

  async function signIn(email = `t-${randomUUID().slice(0, 8)}@test.example`, ip = `10.1.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`) {
    const sent = await gql(`mutation($e: String!) { requestSignInCode(email: $e) { demoCode } }`, { e: email }, undefined, { 'x-forwarded-for': ip });
    if (sent.errors) throw new Error(sent.errors[0].message);
    const r = await ok(
      `mutation($e: String!, $c: String!) { verifySignInCode(email: $e, code: $c) { __typename ... on AuthPayload { accessToken refreshToken isNewCustomer customer { id } } } }`,
      { e: email, c: sent.data.requestSignInCode.demoCode },
    );
    const auth = r.verifySignInCode;
    return { token: auth.accessToken as string, refreshToken: auth.refreshToken as string, customerId: auth.customer.id as string, email, isNew: auth.isNewCustomer as boolean };
  }

  return { yoga, clients, calls, gql, ok, signIn };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const key = () => randomUUID();

/** Polls a query until predicate passes (async downstream state). */
export async function eventually<T>(fn: () => Promise<T>, predicate: (v: T) => boolean, timeoutMs = 5000): Promise<T> {
  const end = Date.now() + timeoutMs;
  let last: T;
  do {
    last = await fn();
    if (predicate(last)) return last;
    await sleep(50);
  } while (Date.now() < end);
  return last;
}

export const CARD = (number = '4242424242424242') => ({ number, expMonth: 12, expYear: 2030, cvc: '123', holderName: 'Test Person' });

export const ADD_CARD = `mutation($card: TestCardInput!) { addPaymentMethod(input: { card: $card }) { __typename ... on PaymentMethod { id last4 } ... on ValidationError { message issues { field message } } ... on ServiceUnavailableError { service } } }`;
