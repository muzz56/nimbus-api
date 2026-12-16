/**
 * End-to-end smoke test against a running API (local or deployed):
 *   npx tsx scripts/smoke.ts http://localhost:4000
 *   npx tsx scripts/smoke.ts https://nimbus-api-omega.vercel.app --rate-limit
 *
 * Covers: health and CORS; demo sign-in sandboxes (two visitors as Alex at once) and the demo
 * sign-in quota; the eSIM activation flow on a chosen number, including a declined card followed
 * by a good one on the same quote; SSE and polling; a phone on an activation quote; a shipped
 * phone upgrade tracked over one SSE stream to COMPLETED, after which eligibility clears and the
 * line shows the new phone; an account promo; authorization; and optionally the rate limit.
 * Every check throws on failure.
 */
import { randomUUID } from 'node:crypto';

const base = (process.argv[2] ?? 'http://localhost:4000').replace(/\/$/, '');
const endpoint = `${base}/api/graphql`;
const checkRateLimit = process.argv.includes('--rate-limit');

async function gql<T = any>(token: string, query: string, variables: Record<string, unknown> = {}): Promise<T> {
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
function check(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`check failed: ${msg}`);
  ok(msg);
}

async function signIn(email: string) {
  const sent = await gql('', `mutation($e: String!) { requestSignInCode(email: $e) { demoCode } }`, { e: email });
  const auth = await gql(
    '',
    `mutation($e: String!, $c: String!) { verifySignInCode(email: $e, code: $c) { __typename ... on AuthPayload { accessToken refreshToken customer { id email name sandboxExpiresAt } } ... on InvalidSignInCodeError { message } } }`,
    { e: email, c: sent.requestSignInCode.demoCode },
  );
  const r = auth.verifySignInCode;
  if (r.__typename !== 'AuthPayload') throw new Error(r.message);
  return { token: r.accessToken as string, refreshToken: r.refreshToken as string, customer: r.customer as { id: string; email: string; name: string; sandboxExpiresAt: string | null } };
}

/** Reads one SSE subscription until a terminal status, the stream completing, or the deadline. */
async function watchOrder(token: string, orderId: string, deadlineMs: number) {
  const started = Date.now();
  const sse = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream', authorization: `Bearer ${token}` },
    body: JSON.stringify({ query: `subscription($id: ID!) { orderUpdated(orderId: $id) { status isTerminal esimProfile { status } } }`, variables: { id: orderId } }),
  });
  const reader = sse.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let final = '';
  outer: while (Date.now() - started < deadlineMs) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let i;
    while ((i = buffer.indexOf('\n\n')) >= 0) {
      const chunk = buffer.slice(0, i);
      buffer = buffer.slice(i + 2);
      const data = chunk.split('\n').find((l) => l.startsWith('data:'))?.slice(5).trim();
      if (!data) continue;
      const o = JSON.parse(data).data?.orderUpdated;
      if (o) {
        ok(`event at ${Math.round((Date.now() - started) / 1000)}s: order ${o.status}${o.esimProfile ? `, eSIM ${o.esimProfile.status}` : ''}`);
        final = o.status;
        if (o.isTerminal) break outer;
      }
    }
  }
  await reader.cancel().catch(() => null);
  return { final, seconds: Math.round((Date.now() - started) / 1000) };
}

const ADD_CARD = `mutation($n: String!, $h: String!) { addPaymentMethod(input: { card: { number: $n, expMonth: 12, expYear: 2030, cvc: "123", holderName: $h } }) { __typename ... on PaymentMethod { id brand last4 } ... on UserError { message } } }`;
const SET_PM = `mutation($q: ID!, $p: ID!) { setQuotePaymentMethod(input: { quoteId: $q, paymentMethodId: $p }) { ... on Quote { nextStep } } }`;
const SUBMIT = `mutation($q: ID!, $k: String!) { submitActivation(input: { quoteId: $q, idempotencyKey: $k }) { __typename ... on Order { id number status dueToday { formatted } } ... on PaymentDeclinedError { message declineCode } ... on UserError { message code } } }`;
const LINE = `{ me { account { subscriptions { phoneNumber status device { sku color { id } device { name } financing { monthsLeft remaining { formatted } } } } } } }`;

async function main() {
  step(`Health and CORS: ${base}`);
  const health = await (await fetch(`${base}/api/health`)).json();
  check(health.ok && health.database, `health ok, database up, version ${health.version}`);
  const preflight = await fetch(endpoint, { method: 'OPTIONS', headers: { origin: 'https://nimbus-my-account.vercel.app', 'access-control-request-method': 'POST' } });
  check(preflight.headers.get('access-control-allow-origin') === 'https://nimbus-my-account.vercel.app', 'CORS allows https://nimbus-my-account.vercel.app');

  step('Demo sandboxes: two visitors sign in as Alex at the same time');
  const [alexA, alexB] = await Promise.all([signIn('alex@nimbus.example'), signIn('alex@nimbus.example')]);
  check(alexA.customer.id !== alexB.customer.id, `separate sandboxes (${alexA.customer.id.slice(-6)} vs ${alexB.customer.id.slice(-6)})`);
  check(alexA.customer.email === 'alex@nimbus.example' && alexA.customer.name === 'Alex Moreno', 'each still reads as alex@nimbus.example / Alex Moreno');
  check(!!alexA.customer.sandboxExpiresAt, `sandbox expires ${alexA.customer.sandboxExpiresAt}`);
  const v = await gql(alexA.token, `mutation { redeemVoucher(code: "GIFT10") { __typename ... on Account { balance { cents } } } }`);
  const bBalance = (await gql(alexB.token, `{ me { account { balance { cents } } } }`)).me.account.balance.cents;
  check(v.redeemVoucher.balance.cents === bBalance - 1000, `voucher in sandbox A (${v.redeemVoucher.balance.cents}) leaves sandbox B alone (${bBalance})`);

  step('Demo sign-in quota: more than 5 codes for one demo address');
  for (let i = 0; i < 7; i++) await gql('', `mutation { requestSignInCode(email: "sam@nimbus.example") { email } }`);
  ok('7 codes for sam@nimbus.example in a row, none rate limited');

  step('Sign in as Jo (sandbox) and rotate the refresh token');
  const jo = await signIn('jo@nimbus.example');
  const refreshed = await gql('', `mutation($r: String!) { refreshSession(refreshToken: $r) { accessToken customer { sandboxExpiresAt } } }`, { r: jo.refreshToken });
  const joToken = refreshed.refreshSession.accessToken as string;
  check(!!refreshed.refreshSession.customer.sandboxExpiresAt, 'refresh rotated and kept the sandbox alive');

  step('Activation on a chosen number, declined card first, then a good card on the same quote');
  const numbers = (await gql(joToken, `{ availableNumbers(areaCode: "206") }`)).availableNumbers as string[];
  check(numbers.length === 4 && numbers.every((n) => /^20655501\d{2}$/.test(n)), `availableNumbers: ${numbers.join(', ')}`);
  const chosen = numbers[0];
  const q = await gql(joToken, `mutation($n: String) { startActivation(input: { planId: "breeze", promoCode: "WELCOME10", phoneNumber: $n }) { __typename ... on Quote { id phoneNumber } ... on UserError { message } } }`, { n: chosen });
  check(q.startActivation.phoneNumber === chosen, `quote ${q.startActivation.id} holds ${chosen}`);
  const quoteId = q.startActivation.id;
  const sim = await gql(joToken, `mutation($id: ID!) { selectSim(input: { quoteId: $id, option: ESIM }) { ... on Quote { nextStep pricing { dueToday { formatted } } } } }`, { id: quoteId });
  ok(`eSIM chosen, due today ${sim.selectSim.pricing.dueToday.formatted}`);
  const bad = (await gql(joToken, ADD_CARD, { n: '4000 0000 0000 0002', h: 'Jo Park' })).addPaymentMethod;
  await gql(joToken, SET_PM, { q: quoteId, p: bad.id });
  const declined = (await gql(joToken, SUBMIT, { q: quoteId, k: randomUUID() })).submitActivation;
  check(declined.__typename === 'PaymentDeclinedError', `card •••• 0002: ${declined.__typename} (${declined.declineCode})`);
  const good = (await gql(joToken, ADD_CARD, { n: '4242 4242 4242 4242', h: 'Jo Park' })).addPaymentMethod;
  check((await gql(joToken, SET_PM, { q: quoteId, p: good.id })).setQuotePaymentMethod.nextStep === 'REVIEW', 'switched the same quote to card •••• 4242');
  const key = randomUUID();
  const placed = (await gql(joToken, SUBMIT, { q: quoteId, k: key })).submitActivation;
  check(placed.__typename === 'Order', `order ${placed.number} ${placed.status}, charged ${placed.dueToday?.formatted}`);
  const again = (await gql(joToken, SUBMIT, { q: quoteId, k: key })).submitActivation;
  check(again.id === placed.id, 'retry with the same idempotency key returns the same order');

  step('Activation order over SSE, then the polling fallback');
  const stream = await watchOrder(joToken, placed.id, 60_000);
  if (stream.final !== 'COMPLETED') console.log('  ! stream ended before completion; polling');
  let line: { phoneNumber: string; status: string } | undefined;
  for (let n = 0; n < 20; n++) {
    const r = await gql(joToken, `query($id: ID!) { order(id: $id) { status isTerminal events { status } } me { account { subscriptions { phoneNumber status } } } }`, { id: placed.id });
    if (r.order.isTerminal) {
      ok(`polled: order ${r.order.status} (${r.order.events.map((e: { status: string }) => e.status).join(' → ')})`);
      line = r.me.account.subscriptions[0];
      break;
    }
    await new Promise((res) => setTimeout(res, 2000));
  }
  check(line?.status === 'ACTIVE' && line.phoneNumber === chosen, `line ${line?.phoneNumber} ${line?.status} on the chosen number`);

  step('A financed phone on an activation quote (old colour id resolves)');
  const fresh = await signIn(`smoke-${randomUUID().slice(0, 8)}@nimbus.example`);
  const dq = await gql(
    fresh.token,
    `mutation { startActivation(input: { planId: "breeze", deviceSku: "LUMIO-ONE-DUSK-128", deviceFinancing: true }) { __typename ... on Quote { id device { sku color { id } monthlyPayment { formatted } } pricing { dueToday { formatted } monthly { formatted } } } ... on UserError { message } } }`,
  );
  const dquote = dq.startActivation;
  check(dquote.device?.sku === 'LUMIO-ONE-MIDNIGHT-128' && dquote.device.color.id === 'midnight', `quote device ${dquote.device?.sku}, ${dquote.device?.monthlyPayment.formatted}/mo; due today ${dquote.pricing.dueToday.formatted}, monthly ${dquote.pricing.monthly.formatted}`);
  const next = (await gql(fresh.token, `mutation($id: ID!) { selectSim(input: { quoteId: $id, option: ESIM }) { ... on Quote { nextStep } } }`, { id: dquote.id })).selectSim.nextStep;
  check(next === 'SHIPPING', 'eSIM + phone asks for a shipping address');

  step('Brand-safe finishes');
  const devices = (await gql('', `{ devices { colors { id hex legacyIds } } }`)).devices as { colors: { id: string; hex: string; legacyIds: string[] }[] }[];
  const ids = devices.flatMap((d) => d.colors.map((c) => c.id));
  check(!['dusk', 'aurora', 'ink', 'night'].some((x) => ids.includes(x)), `finishes: ${ids.join(', ')}`);

  step('Upgrade (Alex, sandbox A): ship a phone, track it over one SSE stream, eligibility clears');
  const before = (await gql(alexA.token, LINE)).me.account.subscriptions[0];
  ok(`current phone: ${before.device?.device.name} (${before.device?.color.id}), ${before.device?.financing?.monthsLeft} payments left (${before.device?.financing?.remaining.formatted})`);
  const elig = await gql(alexA.token, `{ upgradeEligibility { eligible } me { paymentMethods { id } } }`);
  check(elig.upgradeEligibility.eligible, 'eligible before the upgrade');
  const up = (
    await gql(
      alexA.token,
      `mutation($i: PlaceUpgradeOrderInput!) { placeUpgradeOrder(input: $i) { __typename ... on Order { id number status } ... on UserError { message } } }`,
      { i: { sku: 'KESTREL-FOLD-NIGHT-256', financing: true, delivery: { method: 'SHIP', address: { name: 'Alex Moreno', line1: '1200 Alder Street', city: 'Seattle', state: 'WA', zip: '98101' } }, paymentMethodId: elig.me.paymentMethods[0].id, idempotencyKey: randomUUID() } },
    )
  ).placeUpgradeOrder;
  check(up.__typename === 'Order', `upgrade order ${up.number} ${up.status} (old id KESTREL-FOLD-NIGHT-256)`);
  check(!(await gql(alexA.token, `{ upgradeEligibility { eligible } }`)).upgradeEligibility.eligible, 'not eligible while it ships');
  const upStream = await watchOrder(alexA.token, up.id, 115_000);
  check(upStream.final === 'COMPLETED', `one SSE stream reached COMPLETED after ${upStream.seconds}s`);
  const after = await gql(alexA.token, `{ upgradeEligibility { eligible reason } }`);
  check(after.upgradeEligibility.eligible, 'eligible again once the order completed');
  const newLine = (await gql(alexA.token, LINE)).me.account.subscriptions[0];
  check(newLine.device?.sku === 'KESTREL-FOLD-OBSIDIAN-256', `line now shows ${newLine.device?.device.name} (${newLine.device?.color.id}), ${newLine.device?.financing?.monthsLeft} payments left`);

  step('Account promo (Alex, sandbox B)');
  const promo = (await gql(alexB.token, `mutation { applyAccountPromo(code: "CLOUD9") { __typename ... on Account { balance { cents } appliedPromos { code credit { formatted } } } ... on UserError { message } } }`)).applyAccountPromo;
  check(promo.__typename === 'Account' && promo.appliedPromos[0]?.code === 'CLOUD9', `CLOUD9 applied: ${promo.appliedPromos[0]?.credit.formatted} credit, balance ${promo.balance.cents}`);
  const twice = (await gql(alexB.token, `mutation { applyAccountPromo(code: "CLOUD9") { __typename } }`)).applyAccountPromo;
  check(twice.__typename === 'InvalidCodeError', 'a second CLOUD9 is refused');

  step('Authorization: another customer cannot see this order');
  const peek = await gql(alexB.token, `query($id: ID!) { order(id: $id) { id } }`, { id: placed.id });
  check(peek.order === null, "Alex's order(id) for Jo's order → null");

  if (checkRateLimit) {
    step('Per-IP rate limit');
    let lastHeaders = '';
    const results = await Promise.all(
      Array.from({ length: 140 }, async () => {
        const r = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: '{ __typename }' }) });
        lastHeaders = `limit=${r.headers.get('ratelimit-limit')} remaining=${r.headers.get('ratelimit-remaining')}`;
        return r.status;
      }),
    );
    const limited = results.filter((s) => s === 429).length;
    check(limited > 0, `${limited} of 140 burst requests got 429 (${lastHeaders})`);
  }
  console.log('\nSmoke test passed.');
}

main().catch((err) => {
  console.error(`\n✗ ${err.message}`);
  process.exit(1);
});
