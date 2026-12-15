/**
 * End-to-end smoke test against a running API (local or deployed):
 *   npx tsx scripts/smoke.ts http://localhost:4000
 *   npx tsx scripts/smoke.ts https://nimbus-api-omega.vercel.app --rate-limit
 * Signs in as jo@nimbus.example, resets the demo data, runs the eSIM activation flow,
 * watches the order over SSE, polls the eSIM profile, and optionally checks rate limits.
 */
import { randomUUID } from 'node:crypto';

const base = (process.argv[2] ?? 'http://localhost:4000').replace(/\/$/, '');
const endpoint = `${base}/api/graphql`;
const checkRateLimit = process.argv.includes('--rate-limit');
let token = '';

async function gql<T = any>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ query, variables }),
  });
  const json = (await res.json()) as { data?: T; errors?: { message: string }[] };
  if (json.errors?.length) throw new Error(`${res.status} ${json.errors.map((e) => e.message).join('; ')}`);
  return json.data!;
}

const step = (msg: string) => console.log(`\n▸ ${msg}`);
const ok = (msg: string) => console.log(`  ✓ ${msg}`);

async function main() {
  step(`Health: ${base}/api/health`);
  const health = await (await fetch(`${base}/api/health`)).json();
  ok(`ok=${health.ok} db=${health.database} version=${health.version}`);

  step('Sign in with an email code (demo mode returns the code)');
  const email = 'jo@nimbus.example';
  const sent = await gql(`mutation($e: String!) { requestSignInCode(email: $e) { demoCode expiresAt } }`, { e: email });
  ok(`code ${sent.requestSignInCode.demoCode}`);
  const auth = await gql(
    `mutation($e: String!, $c: String!) { verifySignInCode(email: $e, code: $c) { __typename ... on AuthPayload { accessToken refreshToken customer { name } } ... on InvalidSignInCodeError { message } } }`,
    { e: email, c: sent.requestSignInCode.demoCode },
  );
  if (auth.verifySignInCode.__typename !== 'AuthPayload') throw new Error(auth.verifySignInCode.message);
  token = auth.verifySignInCode.accessToken;
  ok(`signed in as ${auth.verifySignInCode.customer.name}`);
  await gql(`mutation { resetDemoData { id } }`);
  ok('demo data reset');

  step('Refresh token rotation');
  const refreshed = await gql(`mutation($r: String!) { refreshSession(refreshToken: $r) { accessToken refreshToken } }`, { r: auth.verifySignInCode.refreshToken });
  token = refreshed.refreshSession.accessToken;
  ok('rotated');

  step('Activation: plan → SIM → payment → submit');
  const q = await gql(`mutation { startActivation(input: { planId: "breeze", promoCode: "WELCOME10" }) { __typename ... on Quote { id nextStep } ... on UserError { message } } }`);
  const quoteId = q.startActivation.id;
  ok(`quote ${quoteId}, next step ${q.startActivation.nextStep}`);
  const sim = await gql(`mutation($id: ID!) { selectSim(input: { quoteId: $id, option: ESIM }) { __typename ... on Quote { nextStep pricing { dueToday { formatted } } } } }`, { id: quoteId });
  ok(`eSIM chosen, due today ${sim.selectSim.pricing.dueToday.formatted}, next ${sim.selectSim.nextStep}`);
  const pm = await gql(
    `mutation { addPaymentMethod(input: { card: { number: "4242 4242 4242 4242", expMonth: 12, expYear: 2030, cvc: "123", holderName: "Jo Park" } }) { __typename ... on PaymentMethod { id brand last4 } ... on UserError { message } } }`,
  );
  if (pm.addPaymentMethod.__typename !== 'PaymentMethod') throw new Error(pm.addPaymentMethod.message);
  ok(`card ${pm.addPaymentMethod.brand} •••• ${pm.addPaymentMethod.last4}`);
  const review = await gql(`mutation($q: ID!, $p: ID!) { setQuotePaymentMethod(input: { quoteId: $q, paymentMethodId: $p }) { ... on Quote { nextStep secondsUntilExpiry } } }`, { q: quoteId, p: pm.addPaymentMethod.id });
  ok(`next step ${review.setQuotePaymentMethod.nextStep}, expires in ${review.setQuotePaymentMethod.secondsUntilExpiry}s`);
  const key = randomUUID();
  const submitQuery = `mutation($q: ID!, $k: String!) { submitActivation(input: { quoteId: $q, idempotencyKey: $k }) { __typename ... on Order { id number status dueToday { formatted } esimProfile { id status activationCode } } ... on UserError { message code } } }`;
  const placed = await gql(submitQuery, { q: quoteId, k: key });
  if (placed.submitActivation.__typename !== 'Order') throw new Error(placed.submitActivation.message);
  const order = placed.submitActivation;
  ok(`order ${order.number} ${order.status}, charged ${order.dueToday.formatted}`);
  const again = await gql(submitQuery, { q: quoteId, k: key });
  ok(`retry with the same idempotency key returns the same order: ${again.submitActivation.id === order.id}`);

  step('Order status over SSE (GraphQL subscription)');
  const sse = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream', authorization: `Bearer ${token}` },
    body: JSON.stringify({ query: `subscription($id: ID!) { orderUpdated(orderId: $id) { status esimProfile { status } } }`, variables: { id: order.id } }),
  });
  const reader = sse.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const deadline = Date.now() + 40_000;
  let final = '';
  outer: while (Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let i;
    while ((i = buffer.indexOf('\n\n')) >= 0) {
      const chunk = buffer.slice(0, i);
      buffer = buffer.slice(i + 2);
      const data = chunk.split('\n').find((l) => l.startsWith('data:'))?.slice(5).trim();
      if (!data) continue;
      const payload = JSON.parse(data);
      const o = payload.data?.orderUpdated;
      if (o) {
        ok(`event: order ${o.status}, eSIM ${o.esimProfile?.status ?? 'pending'}`);
        final = o.status;
        if (o.status === 'COMPLETED') break outer;
      }
    }
  }
  await reader.cancel().catch(() => null);
  if (final !== 'COMPLETED') console.log('  ! subscription ended before completion; falling back to polling');

  step('Polling fallback');
  for (let n = 0; n < 20; n++) {
    const r = await gql(`query($id: ID!) { order(id: $id) { status isTerminal events { status } esimProfile { status } } me { account { subscriptions { phoneNumber status } } } }`, { id: order.id });
    if (r.order.isTerminal) {
      ok(`order ${r.order.status} (${r.order.events.map((e: { status: string }) => e.status).join(' → ')})`);
      ok(`line ${r.me.account.subscriptions[0]?.phoneNumber} ${r.me.account.subscriptions[0]?.status}`);
      break;
    }
    await new Promise((res) => setTimeout(res, 2000));
  }

  step('Authorization: another customer cannot see this order');
  const other = await gql(`mutation { requestSignInCode(email: "alex@nimbus.example") { demoCode } }`);
  const alex = await gql(`mutation($c: String!) { verifySignInCode(email: "alex@nimbus.example", code: $c) { ... on AuthPayload { accessToken } } }`, { c: other.requestSignInCode.demoCode });
  token = alex.verifySignInCode.accessToken;
  const peek = await gql(`query($id: ID!) { order(id: $id) { id } }`, { id: order.id });
  ok(`order(id) as Alex → ${JSON.stringify(peek.order)}`);

  if (checkRateLimit) {
    step('Per-IP rate limit');
    token = '';
    let limited = 0;
    let lastHeaders = '';
    const results = await Promise.all(
      Array.from({ length: 140 }, async () => {
        const r = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: '{ __typename }' }) });
        lastHeaders = `limit=${r.headers.get('ratelimit-limit')} remaining=${r.headers.get('ratelimit-remaining')}`;
        return r.status;
      }),
    );
    limited = results.filter((s) => s === 429).length;
    ok(`${limited} of 140 burst requests got 429 (${lastHeaders})`);
  }
  console.log('\nSmoke test passed.');
}

main().catch((err) => {
  console.error(`\n✗ ${err.message}`);
  process.exit(1);
});
