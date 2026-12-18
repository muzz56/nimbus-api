import { afterEach, describe, expect, it } from 'vitest';
import { CARD, key, makeApp } from './helpers';

describe('API protections', () => {
  afterEach(() => {
    delete process.env.RATE_LIMIT_MAX;
  });

  it('rejects queries deeper than the depth limit (default 10)', async () => {
    const app = makeApp();
    const seven = `{ me { orders { edges { node { payment { paymentMethod { id } } } } } } }`;
    expect((await app.gql(seven)).errors).toBeUndefined();
    process.env.GRAPHQL_MAX_DEPTH = '5';
    const strict = makeApp();
    const r = await strict.gql(seven);
    expect(r.errors?.[0].message).toMatch(/depth/i);
    // Fragments are flattened, so hiding depth inside them does not help.
    const viaFragment = await strict.gql(`{ me { ...O } } fragment O on Customer { orders { edges { node { payment { paymentMethod { id } } } } } }`);
    expect(viaFragment.errors?.[0].message).toMatch(/depth/i);
    delete process.env.GRAPHQL_MAX_DEPTH;
  });

  it('blocks alias flooding', async () => {
    const app = makeApp();
    const aliases = Array.from({ length: 30 }, (_, i) => `p${i}: plans { id }`).join(' ');
    const r = await app.gql(`{ ${aliases} }`);
    expect(r.errors?.[0].message).toMatch(/[Aa]liases/);
  });

  it('rejects queries that cost too much', async () => {
    process.env.GRAPHQL_MAX_COST = '20';
    const app = makeApp();
    const cheap = await app.gql(`{ plans { id name } }`);
    expect(cheap.errors).toBeUndefined();
    const pricey = await app.gql(`{ devices { id name blurb specs colors { id name hex } variants { sku price { cents formatted } stock inStock } } addOns { id name price { formatted } } }`);
    expect(pricey.errors?.[0].message).toMatch(/cost/i);
    delete process.env.GRAPHQL_MAX_COST;
  });

  it('answers 429 with Retry-After once an IP exceeds the limit', async () => {
    process.env.RATE_LIMIT_MAX = '5';
    const app = makeApp();
    const statuses: number[] = [];
    let last: Headers | undefined;
    for (let i = 0; i < 7; i++) {
      const r = await app.gql(`{ __typename }`, {}, undefined, { 'x-forwarded-for': '203.0.113.9', origin: 'https://muzz56.github.io' });
      statuses.push(r.status);
      last = r.headers;
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429, 429]);
    expect(Number(last!.get('retry-after'))).toBeGreaterThan(0);
    // The 429 carries CORS headers, so a browser app can read Retry-After.
    expect(last!.get('access-control-allow-origin')).toBe('https://muzz56.github.io');
    expect(last!.get('access-control-expose-headers')).toContain('retry-after');
    const otherIp = await app.gql(`{ __typename }`, {}, undefined, { 'x-forwarded-for': '203.0.113.10' });
    expect(otherIp.status).toBe(200);
    expect(otherIp.headers.get('ratelimit-remaining')).toBe('4');
  });

  it('gives each visitor behind a trusted proxy their own request and sign-in budget', async () => {
    process.env.NIMBUS_PROXY_SECRET = 'integration-proxy-secret';
    process.env.RATE_LIMIT_MAX = '30';
    try {
      const app = makeApp();
      const via = (visitor: string, secret = 'integration-proxy-secret') => ({ 'x-forwarded-for': '76.76.21.21', 'x-nimbus-proxy-secret': secret, 'x-nimbus-client-ip': visitor });
      const ask = (email: string, headers: Record<string, string>) =>
        app.gql(`mutation($e: String!) { requestSignInCode(email: $e) { email } }`, { e: email }, undefined, headers);
      const tag = Math.random().toString(36).slice(2, 8);
      // Visitor A uses up the per-IP sign-in quota (20 real addresses per 15 minutes).
      for (let i = 0; i < 20; i++) expect((await ask(`a${i}.${tag}@test.example`, via('198.51.100.1'))).errors).toBeUndefined();
      expect((await ask(`a20.${tag}@test.example`, via('198.51.100.1'))).errors?.[0].extensions?.code).toBe('RATE_LIMITED');
      // Visitor B, arriving from the same proxy address, still has a full quota.
      const b = await ask(`b.${tag}@test.example`, via('198.51.100.2'));
      expect(b.errors).toBeUndefined();
      expect(b.headers.get('ratelimit-remaining')).toBe('29');
      // A wrong secret means the visitor header is ignored: the request counts against the proxy's own address.
      const forged = await app.gql(`{ __typename }`, {}, undefined, via('198.51.100.3', 'guess'));
      expect(forged.headers.get('ratelimit-remaining')).toBe('29');
      expect((await app.gql(`{ __typename }`, {}, undefined, via('198.51.100.4', 'guess'))).headers.get('ratelimit-remaining')).toBe('28');
    } finally {
      delete process.env.NIMBUS_PROXY_SECRET;
    }
  });

  it('sends CORS headers only for the frontends and localhost', async () => {
    const app = makeApp();
    const preflight = (origin: string) =>
      app.yoga.fetch('http://test/api/graphql', { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type,authorization' } });
    expect((await preflight('https://muzz56.github.io')).headers.get('access-control-allow-origin')).toBe('https://muzz56.github.io');
    expect((await preflight('http://localhost:8081')).headers.get('access-control-allow-origin')).toBe('http://localhost:8081');
    expect((await preflight('https://muzz56.vercel.app')).headers.get('vary')).toMatch(/origin/i);
    expect((await preflight('https://nimbus-my-account.vercel.app')).headers.get('access-control-allow-origin')).toBe('https://nimbus-my-account.vercel.app');
    expect((await preflight('https://nimbus-activate.vercel.app')).headers.get('access-control-allow-origin')).toBe('https://nimbus-activate.vercel.app');
    // Headers a client asks for (Apollo client name, tracing) are approved for allowed origins.
    const asked = await app.yoga.fetch('http://test/api/graphql', {
      method: 'OPTIONS',
      headers: { origin: 'https://muzz56.github.io', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type,apollographql-client-name,baggage' },
    });
    expect(asked.headers.get('access-control-allow-headers')).toMatch(/apollographql-client-name.*baggage/);
    // Unknown origins get no header at all; the string "null" would admit sandboxed iframes.
    expect((await preflight('https://evil.example')).headers.get('access-control-allow-origin')).toBeNull();
    expect((await preflight('null')).headers.get('access-control-allow-origin')).toBeNull();
  });

  it('masks unexpected errors but keeps typed ones', async () => {
    const app = makeApp();
    const r = await app.gql(`{ order(id: "x") { id } }`);
    expect(r.errors?.[0].extensions?.code).toBe('UNAUTHENTICATED');
  });

  it('reports health and breaker states', async () => {
    const app = makeApp();
    const r = await app.ok(`{ health { ok database services { service breaker timeoutMs retries } } }`);
    expect(r.health.ok).toBe(true);
    expect(r.health.services).toHaveLength(5);
  });

  it('serves the GraphiQL playground on GET', async () => {
    const app = makeApp();
    const res = await app.yoga.fetch('http://test/api/graphql', { headers: { accept: 'text/html' } });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Nimbus API');
  });
});

describe('subscriptions over SSE', () => {
  it('streams order status until COMPLETED, then closes', async () => {
    const app = makeApp();
    const s = await app.signIn();
    const q = (await app.ok(`mutation { startActivation(input: { planId: "drizzle" }) { ... on Quote { id } } }`, {}, s.token)).startActivation.id;
    await app.ok(`mutation($q: ID!) { selectSim(input: { quoteId: $q, option: ESIM }) { __typename } }`, { q }, s.token);
    const pm = (await app.ok(`mutation($c: TestCardInput!) { addPaymentMethod(input: { card: $c }) { ... on PaymentMethod { id } } }`, { c: CARD() }, s.token)).addPaymentMethod.id;
    await app.ok(`mutation($q: ID!, $p: ID!) { setQuotePaymentMethod(input: { quoteId: $q, paymentMethodId: $p }) { __typename } }`, { q, p: pm }, s.token);
    const order = (await app.ok(`mutation($q: ID!, $k: String!) { submitActivation(input: { quoteId: $q, idempotencyKey: $k }) { ... on Order { id } } }`, { q, k: key() }, s.token)).submitActivation;

    const res = await app.yoga.fetch('http://test/api/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream', authorization: `Bearer ${s.token}` },
      body: JSON.stringify({ query: `subscription($id: ID!) { orderUpdated(orderId: $id) { status esimProfile { status } } }`, variables: { id: order.id } }),
    });
    expect(res.headers.get('content-type')).toMatch(/text\/event-stream/);
    const text = await res.text(); // the stream ends at a terminal state
    const events = text
      .split('\n')
      .filter((l) => l.startsWith('data:') && l.slice(5).trim())
      .map((l) => JSON.parse(l.slice(5)))
      .filter((p) => p.data)
      .map((p) => p.data.orderUpdated.status);
    expect(events[0]).toBe('PROCESSING');
    expect(events.at(-1)).toBe('COMPLETED');
  });

  it('requires authentication', async () => {
    const app = makeApp();
    const res = await app.yoga.fetch('http://test/api/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({ query: `subscription { orderUpdated(orderId: "x") { status } }` }),
    });
    expect(await res.text()).toContain('UNAUTHENTICATED');
  });
});

describe('CORS on early exits, batching and the signed-in limit', () => {
  const app = makeApp();
  const ORIGIN = 'https://muzz56.github.io';
  const post = (body: string, headers: Record<string, string> = {}, method = 'POST') =>
    app.yoga.fetch('http://test/api/graphql', { method, headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-forwarded-for': `10.77.${Math.floor(Math.random() * 250)}.1`, ...headers }, body: method === 'GET' ? undefined : body });

  it('sends CORS headers on every error status a browser can get from the API', async () => {
    // A request without a query is a GraphQL error at HTTP 200: readable too.
    expect((await post('{}')).headers.get('access-control-allow-origin')).toBe(ORIGIN);
    const cases: [string, Response | Promise<Response>][] = [
      ['malformed JSON', post('{"query": ')],
      ['wrong method', post('{"query":"{ __typename }"}', {}, 'PUT')],
      ['token limit', post(JSON.stringify({ query: `{ ${Array.from({ length: 1600 }, () => '__typename').join(' ')} }` }))],
      ['batch over 10', post(JSON.stringify(Array.from({ length: 11 }, () => ({ query: '{ __typename }' }))))],
    ];
    for (const [name, pending] of cases) {
      const res = await pending;
      // Validation errors (token limit) are GraphQL errors at 200; the rest are HTTP errors.
      if (name !== 'token limit') expect(res.status, name).toBeGreaterThanOrEqual(400);
      else expect(await res.text(), name).toContain('errors');
      expect(res.headers.get('access-control-allow-origin'), name).toBe(ORIGIN);
    }
  });

  it('runs a batch of operations as one request', async () => {
    const ip = '10.78.0.1';
    const res = await post(JSON.stringify([{ query: '{ plans { id } }' }, { query: '{ addOns { id } }' }, { query: '{ demoUsers { email } }' }]), { 'x-forwarded-for': ip });
    const body = (await res.json()) as { data: Record<string, unknown[]> }[];
    expect(body).toHaveLength(3);
    expect(body[0].data.plans.length).toBeGreaterThan(0);
    expect(body[2].data.demoUsers).toHaveLength(3);
    // The batch counted once against the limit.
    expect(Number(res.headers.get('ratelimit-remaining'))).toBe(119);
  });

  it('gives signed-in traffic a higher ceiling than anonymous traffic from the same IP', async () => {
    const ip = '10.79.0.1';
    const s = await app.signIn(undefined, '10.79.9.9');
    const burst = await Promise.all(Array.from({ length: 150 }, () => post('{"query":"{ me { id } }"}', { 'x-forwarded-for': ip, authorization: `Bearer ${s.token}` })));
    expect(burst.filter((r) => r.status === 429)).toHaveLength(0);
    expect(burst[0].headers.get('ratelimit-limit')).toBe('600');
    // Anonymous requests from that IP are already past their 120.
    const anon = await post('{"query":"{ __typename }"}', { 'x-forwarded-for': ip });
    expect(anon.status).toBe(429);
    expect(anon.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(anon.headers.get('retry-after')).toBeTruthy();
    // A forged token does not get the higher ceiling.
    const forged = await post('{"query":"{ __typename }"}', { 'x-forwarded-for': ip, authorization: 'Bearer not.a.token' });
    expect(forged.status).toBe(429);
  });
});
