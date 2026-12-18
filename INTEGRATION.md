# Integrating the Nimbus frontends with Nimbus API

How **Activate** (web, Vite + React, `muzz56/activate-demo`) and **Nimbus** (Expo / React Native,
`muzz56/nimbus-app`) move from their local mock layers to this GraphQL API. Each keeps a mock mode
as an offline fallback.

| | |
|---|---|
| GraphQL (POST, GraphiQL on GET, SSE subscriptions) | `https://nimbus-api-omega.vercel.app/api/graphql` |
| Health | `https://nimbus-api-omega.vercel.app/api/health` |
| Card tokenization (public, like a processor's client-side endpoint) | `POST https://nimbus-api-omega.vercel.app/api/mock/payments/v1/tokens` |
| Schema (SDL) | [`packages/client/schema.graphql`](packages/client/schema.graphql) · raw: `https://raw.githubusercontent.com/muzz56/nimbus-api/main/packages/client/schema.graphql` |
| Shared operations | [`packages/client/operations/*.graphql`](packages/client/operations) |
| Reference Apollo setup | [`packages/client/src/apollo.ts`](packages/client/src/apollo.ts) |

CORS allows `https://muzz56.github.io`, `https://muzz56.vercel.app`,
`https://nimbus-my-account.vercel.app`, `https://nimbus-activate.vercel.app` and any `localhost` or `127.0.0.1` port (Vite on 5173, Expo
web on 8081). Native iOS and Android builds send no `Origin` header, so CORS doesn't apply to them. Every response to an allowed origin carries the CORS
headers, including 429s (with `Retry-After`, `RateLimit-*` exposed), validation errors and 500s.
The one exception is an error from the hosting platform itself (for example a function timeout),
which a browser reports as a network error: treat that like a transient failure and retry.

### New since the first integration (all additive; nothing existing changed shape)

| What | How to use it |
|---|---|
| **Demo sandboxes** | Each sign-in as `alex@`, `jo@` or `sam@nimbus.example` gets a private copy of that account for an hour after last use. No more `ResetDemoData` after sign-in to dodge other visitors (it still works). `me.sandboxExpiresAt` says when it ends; then refresh fails with `reason: DEMO_SESSION_EXPIRED`, so sign in again |
| **Demo sign-in quota** | `@nimbus.example` addresses skip the 5-per-address limit (60 per IP per 15 min instead). Real addresses keep 5 per address and 20 per IP |
| **Declined card, then a new card** | Works on the same quote now. No need to rebuild the order on a fresh quote after a decline |
| **Chosen number** | `startActivation(input: { phoneNumber })` or `selectPhoneNumber(input: { quoteId, phoneNumber })` with a number from `availableNumbers`. `Quote.phoneNumber` shows it; the line activates on it |
| **Phone with the activation** | `startActivation(input: { deviceSku, deviceFinancing })` or `setQuoteDevice(input: { quoteId, sku, financing })`. `Quote.device` and `Quote.pricing` include it. A phone ships, so `nextStep` asks for `SHIPPING` even with an eSIM |
| **Account promos** | `applyAccountPromo(code)` → `Account` (with `appliedPromos`) or `InvalidCodeError`. `CLOUD9` $9, `SKYHIGH` 20% of the plan, and the checkout codes, as balance credit, once per account |
| **Phone on a line** | `Subscription.device { sku device { name } color { id name hex } storageLabel since financing { monthlyPayment monthsLeft remaining } }`. Upgrades and activations with a phone update it when they complete. `upgradeEligibility.devicePaymentsLeft` is filled in |
| **Brand-safe finishes** | `midnight`, `glacier`, `carbon`, `obsidian` replace `dusk`, `aurora`, `ink`, `night` (the same ids Activate uses). Old ids still work in SKUs and appear in `DeviceColor.legacyIds`, so Activate's `COLOR_TO_API` map can go |
| **Upgrade eligibility** | Clears as soon as the upgrade order is delivered, even if nobody read the order |
| **Longer SSE streams** | About 110 s instead of 50, enough for a shipped or picked-up order. Keep the resubscribe logic (section 6) anyway |
| **Free demo SIMs** | `demoSims(first: 5)` lists pool ICCIDs that are free right now, for the have-a-SIM hint |

---

## 1. The switch: one data-source interface, two implementations

Neither app should know whether it is talking to the API or the mocks. Put a small interface in
front of both and pick the implementation once, at startup.

```ts
// src/data/source.ts (shared shape; each app defines only the calls it uses)
export interface NimbusSource {
  kind: 'api' | 'mock';
  requestSignInCode(email: string): Promise<{ demoCode?: string | null }>;
  verifySignInCode(email: string, code: string, name?: string): Promise<SignInResult>;
  startActivation(planId: string, promoCode?: string): Promise<QuoteResult>;
  // ...one method per journey step the screen needs
}
```

```ts
// src/data/index.ts
import { apiSource } from './api-source';   // Apollo, below
import { mockSource } from './mock-source'; // wraps today's mock functions and store logic, unchanged

const API_URL = import.meta.env.VITE_NIMBUS_API_URL;        // Activate (Vite)
// const API_URL = process.env.EXPO_PUBLIC_NIMBUS_API_URL;  // Nimbus (Expo)

const forcedMock = new URLSearchParams(globalThis.location?.search ?? '').has('mock');

/** API when configured and reachable; otherwise the mocks, so the demo works offline. */
export async function pickSource(): Promise<NimbusSource> {
  if (!API_URL || forcedMock) return mockSource;
  try {
    const res = await fetch(API_URL.replace(/\/graphql$/, '/health'), { signal: AbortSignal.timeout(4000) });
    if (res.ok) return apiSource(API_URL);
  } catch {}
  return mockSource; // also show a small "Offline demo" badge so it's obvious
}
```

Rules that keep the fallback honest:

- **Mock mode stays the default** when `*_NIMBUS_API_URL` is unset, so a fresh clone, CI and
  the GitHub Pages builds (until you add the variable) behave exactly as they do today.
- `?mock=1` forces mock mode for demos without a network.
- Decide once per session. Don't flip mid-journey: a quote created on the API doesn't exist in
  the mocks. If the API fails *during* a journey, show the typed error (section 7) instead.
- Keep the mock implementations returning the **same shapes** as the generated GraphQL types
  (section 3). They become the reference for what each screen needs.

Health returns `503` with `"database": false` when the database is unreachable, and the check
above treats that as offline.

---

## 2. Install

```bash
npm i @apollo/client@^3.14 graphql graphql-sse
```

```bash
npm i -D @graphql-codegen/cli @graphql-codegen/client-preset
```

React Native also needs:

```bash
npx expo install expo-secure-store expo-crypto
```

`@apollo/client` 3.14 is the version the reference setup is written and typechecked against.

---

## 3. Codegen: typed documents from the shared contract

Copy [`packages/client/codegen.ts`](packages/client/codegen.ts) into each app and point `schema`
at the published SDL, so the app builds without the API running:

```ts
// codegen.ts
import type { CodegenConfig } from '@graphql-codegen/cli';

const config: CodegenConfig = {
  schema: 'https://raw.githubusercontent.com/muzz56/nimbus-api/main/packages/client/schema.graphql',
  // Either copy packages/client/operations/*.graphql into src/graphql/, or write your own.
  documents: ['src/graphql/**/*.graphql'],
  generates: {
    'src/gql/': {
      preset: 'client',
      presetConfig: { fragmentMasking: false },
      config: {
        enumsAsTypes: true,
        useTypeImports: true,
        scalars: { DateTime: 'string', JSON: 'Record<string, unknown>' },
        nonOptionalTypename: true,
      },
    },
  },
};
export default config;
```

```json
"scripts": { "codegen": "graphql-codegen --config codegen.ts" }
```

Commit the generated `src/gql/` so builds don't need the network. Rerun codegen when the schema
changes. Every operation in `packages/client/operations` already validates against the schema
(the repo's own codegen runs them), so copying them is the quickest start.

Then `useQuery(PlansDocument)` and `useMutation(SubmitActivationDocument)` infer variables and
results with no hand-written types.

---

## 4. Apollo Client

[`packages/client/src/apollo.ts`](packages/client/src/apollo.ts) is about 150 lines and has no
dependency on this repo. Copy it into `src/data/apollo.ts` in each app. It gives you:

- `Authorization: Bearer <access token>` on every request.
- On `UNAUTHENTICATED`, a **single-flight refresh**: concurrent failures wait for one
  `refreshSession` call, then retry once. If the server refuses the refresh token, it clears the
  tokens and calls `onSignedOut(reason)` with the server's `extensions.reason`
  (`DEMO_SESSION_EXPIRED`, `REFRESH_TOKEN_REUSED`, or undefined). A refresh that fails for a
  transient reason (network, 429, 5xx) keeps the session instead of signing the user out.
- Optional `batch: true`: operations issued together go out as one POST (up to 10).
- Subscriptions over **SSE** with `graphql-sse`, or `realtime: 'poll'` to turn them off.
- Cache policies for value objects without ids (`Money`, `UsageMeter`, `PriceBreakdown`).
- `newIdempotencyKey()` and `localStorageTokens()`.

### Web (Activate)

```tsx
// src/data/apollo-client.ts
import { createNimbusApolloClient, localStorageTokens } from './apollo';

export const tokens = localStorageTokens('nimbus.tokens');
export const client = createNimbusApolloClient({
  uri: import.meta.env.VITE_NIMBUS_API_URL,
  tokens,
  // reason is the server's extensions.reason, e.g. 'DEMO_SESSION_EXPIRED' when the demo sandbox ended.
  onSignedOut: (reason) => useStore.getState().setAccount(null, reason),
  // Optional: send the queries a screen fires together (e.g. right after sign-in) as one POST.
  batch: true,
});
```

```tsx
// src/main.tsx
import { ApolloProvider } from '@apollo/client';
root.render(<ApolloProvider client={client}><App /></ApolloProvider>);
```

```bash
# .env.production (GitHub Pages build)
VITE_NIMBUS_API_URL=https://nimbus-api-omega.vercel.app/api/graphql
```

Tokens in `localStorage` are fine for a demo with fictional accounts. The access token lasts 15
minutes. The refresh token rotates on every use, and reusing an old one revokes the whole session.

### React Native (Nimbus)

```tsx
// src/data/apollo-client.ts
import * as SecureStore from 'expo-secure-store';
import { randomUUID } from 'expo-crypto';
import { fetch as expoFetch } from 'expo/fetch';
import { Platform } from 'react-native';
import { createNimbusApolloClient, localStorageTokens, type TokenStore, type Tokens } from './apollo';

const KEY = 'nimbus.tokens';
const secureTokens: TokenStore = {
  get: async () => {
    const raw = await SecureStore.getItemAsync(KEY);
    return raw ? (JSON.parse(raw) as Tokens) : null;
  },
  set: (t) => SecureStore.setItemAsync(KEY, JSON.stringify(t)),
  clear: () => SecureStore.deleteItemAsync(KEY),
};

export const client = createNimbusApolloClient({
  uri: process.env.EXPO_PUBLIC_NIMBUS_API_URL!,
  // expo-secure-store has no web implementation; the web export uses localStorage.
  tokens: Platform.OS === 'web' ? localStorageTokens(KEY) : secureTokens,
  // expo/fetch streams response bodies on iOS and Android, which SSE needs.
  sseFetch: Platform.OS === 'web' ? undefined : (expoFetch as unknown as typeof fetch),
  onSignedOut: (reason) => useSession.getState().signOut(reason),
});

/** Hermes has no crypto.randomUUID; use expo-crypto for idempotency keys. */
export const newIdempotencyKey = () => randomUUID();
```

```bash
# .env
EXPO_PUBLIC_NIMBUS_API_URL=https://nimbus-api-omega.vercel.app/api/graphql
```

Wrap the root layout (`app/_layout.tsx`) in `<ApolloProvider client={client}>`.

If SSE doesn't stream on a device (an older Expo SDK, or a proxy that buffers), pass
`realtime: 'poll'` and use the polling pattern in section 6. Nothing else changes. SSE has been
verified from Node and browsers against this API. It has **not** been verified on a physical
device.

---

## 5. Sign-in (email + one-time code)

The API has no passwords. In demo mode, `requestSignInCode` returns the code as `demoCode`, so the
UI can show it the way the mocks do now.

```ts
const { data } = await client.mutate({ mutation: RequestSignInCodeDocument, variables: { email } });
showHint(`Demo code: ${data.requestSignInCode.demoCode}`);

const res = await client.mutate({ mutation: VerifySignInCodeDocument, variables: { email, code, name } });
const r = res.data!.verifySignInCode;
switch (r.__typename) {
  case 'AuthPayload':
    await tokens.set({ accessToken: r.accessToken, refreshToken: r.refreshToken });
    // r.isNewCustomer tells you whether to continue onboarding
    break;
  case 'InvalidSignInCodeError': setError(`${r.message} (${r.attemptsLeft} left)`); break;
  case 'ValidationError': setFieldErrors(r.issues); break;
}
```

Sign out with `SignOut(refreshToken)`, clear the token store, then `client.clearStore()`.

Seeded demo accounts (list them with the `DemoUsers` query):

| Email | State |
|---|---|
| `alex@nimbus.example` | Active Breeze line, autopay, card ending 4242 |
| `jo@nimbus.example` | New customer, no line: use for activation |
| `sam@nimbus.example` | Payment due, Drizzle, card ending 0002 (declines) |

Each sign-in as one of these gets its **own sandbox**: a fresh copy of the account that no other
visitor sees or changes. `me.email` still reads `alex@nimbus.example`; `me.id` differs per sandbox,
so don't key local caches on a demo user's id across sign-ins. A sandbox lives an hour after its
last sign-in or token refresh (`me.sandboxExpiresAt`). After that `refreshSession` fails with
`UNAUTHENTICATED` and `extensions.reason: "DEMO_SESSION_EXPIRED"`: send the visitor back to the
demo sign-in, which creates a fresh copy.

Any other `@nimbus.example` address is a throwaway demo account, kept for a day after last use.
Any other address signs up a real customer. `ResetDemoData` restores the signed-in user's seeded
state, so put it behind the existing Demo controls.

**Nimbus app note:** onboarding currently asks for a password. With the API, either drop that step
or keep it as UI only. Don't send it anywhere.

---

## 6. Real-time: SSE first, polling as the fallback

Order, eSIM and number-transfer status are subscriptions on the root type `Realtime` (the name
`Subscription` belongs to the mobile-line type):

```ts
useSubscription(OrderUpdatedDocument, { variables: { orderId } });
useSubscription(EsimProfileUpdatedDocument, { variables: { profileId } });
useSubscription(PortRequestUpdatedDocument, { variables: { portRequestId } });
```

The server sends the current state right away, then each change. It **completes** the stream
when the state is terminal, or after about 110 seconds because serverless functions have a time
limit (120 s). That is enough for every demo timeline (a shipped order completes in about 45 s, a
store pickup in about 60 s), but a slow client or a cold start can still run past it. A normal
completion isn't an error, so `graphql-sse` won't reconnect by itself. Resubscribe when the stream
ends before a terminal state:

```tsx
function OrderTracker({ orderId }: { orderId: string }) {
  const [round, setRound] = useState(0);
  return <OrderStream key={round} orderId={orderId} onEndedEarly={() => setRound((r) => r + 1)} />;
}

function OrderStream({ orderId, onEndedEarly }: { orderId: string; onEndedEarly: () => void }) {
  const last = useRef<boolean>(false);
  const { data } = useSubscription(OrderUpdatedDocument, {
    variables: { orderId },
    onData: ({ data }) => (last.current = !!data.data?.orderUpdated.isTerminal),
    onComplete: () => { if (!last.current) onEndedEarly(); },
  });
  return <Timeline order={data?.orderUpdated} />;
}
```

Results normalise into the Apollo cache by `id`, so a `useQuery(OrderDocument)` elsewhere updates
too.

Polling, when SSE is off or unavailable. Every trackable type has `isTerminal`:

```ts
const { data, stopPolling } = useQuery(OrderDocument, { variables: { id }, pollInterval: 2000 });
useEffect(() => { if (data?.order?.isTerminal) stopPolling(); }, [data?.order?.isTerminal]);
```

---

## 7. Errors: unions for business outcomes, codes for everything else

**Business outcomes are data.** Mutations return a union with the success type plus errors
implementing `UserError { code message }`: `ValidationError` (with `issues { field message }`),
`PaymentDeclinedError`, `QuoteExpiredError`, `NotEligibleError`, `InvalidCodeError`,
`OutOfStockError`, `ServiceUnavailableError` and `InvalidSignInCodeError`. Switch on `__typename`.
The shared `UserErrorFields` fragment selects them all.

**Ask for `__typename` yourself unless you use Apollo.** Apollo Client adds `__typename` to every
selection set automatically. A plain `fetch` client (or urql without the cache exchange, or
`graphql-request`) gets only the fields it asks for, so write `__typename` into every union
selection, or every switch above falls through:

```graphql
mutation Submit($q: ID!, $k: String!) {
  submitActivation(input: { quoteId: $q, idempotencyKey: $k }) {
    __typename
    ... on Order { id status }
    ... on UserError { code message }
  }
}
```

With codegen, `nonOptionalTypename: true` (section 3) types it as required but does not add it to
the document: the field still has to be in the query.

```ts
const r = data.submitActivation;
if (r.__typename === 'Order') navigate(`/done/${r.id}`);
else if (r.__typename === 'QuoteExpiredError') offerRenew(r.quoteId);  // RenewQuote
else if (r.__typename === 'PaymentDeclinedError') setCardError(r.message);
else setError(r.message);
```

**Everything else is a GraphQL error** with `extensions.code`:

| Code | Meaning | UI |
|---|---|---|
| `UNAUTHENTICATED` | Missing or expired token | Handled by the refresh link. If it still fails, back to sign-in |
| `NOT_FOUND` | Not yours or doesn't exist | "Not found" state |
| `BAD_USER_INPUT` | Malformed input the UI should have prevented | Generic error, log it |
| `CONFLICT` | State changed underneath (e.g. order already cancelled) | Refetch, then explain |
| `RATE_LIMITED` | Too many requests. HTTP 429 with `Retry-After` | "Try again in N seconds" |
| `SERVICE_UNAVAILABLE` | A downstream service's circuit is open | Retry later. `ServiceHealth` shows which |
| `INTERNAL_SERVER_ERROR` | Masked unexpected error; logged server-side with a request id | Generic error |

Limits worth knowing: 120 requests per minute per IP without a token, 600 with a valid access
token (a batched POST counts once); 5 sign-in codes per email and 20 per IP per
15 minutes (for `@nimbus.example` addresses: no per-email limit, 60 per IP); 10 voucher and 10
account-promo attempts per 10 minutes; query depth 10, aliases 20, cost 8000.

Calling from your own server? Every visitor then arrives from your host's address and shares one
budget. Send the visitor's IP in `x-nimbus-client-ip` and the shared `NIMBUS_PROXY_SECRET` in
`x-nimbus-proxy-secret` (set the same value on both deployments); the API then keys every per-IP
limit on the visitor. Without a matching secret the header is ignored. These headers are for
server-to-server calls only and CORS won't approve them from a browser.

---

## 8. Idempotency keys

`submitActivation`, `placeUpgradeOrder`, `addFunds` and `purchaseAddOn` take a client-generated
`idempotencyKey`. A retry with the same key returns the original result and never charges twice,
even if the first response was lost.

- Create the key **when the user starts the submit**, store it with the draft (Zustand), and reuse
  it on every retry of that attempt.
- Create a new key only once the attempt succeeds or the user changes the order.
- Web: `crypto.randomUUID()`. React Native: `expo-crypto`'s `randomUUID()`.
- After `PaymentDeclinedError` on `submitActivation`, let the customer pick another card
  (`SetQuotePaymentMethod`) and submit the **same quote** again. The charge is keyed by quote and
  card, so the new card gets a fresh attempt, while retrying the declined card replays the decline.
  Only one order is ever placed per quote.

---

## 9. Mapping today's mocks to operations

Plan IDs (`trial`, `drizzle`, `breeze`, `gale`, `storm`), add-on IDs, device IDs, colour ids and
SKUs (`LUMIO-ONE-MIDNIGHT-128`, …) match Activate's catalogue, so stored selections carry over.
SKUs with the old colour ids (`LUMIO-ONE-DUSK-128`) still resolve to the renamed ones.
Money is `Money { cents amount formatted currency }`: show `formatted` and compute with `cents`.

### Activate (web)

| Today (store / lib) | API |
|---|---|
| `flow.planId`, quote + 30-minute expiry in localStorage | `StartActivation` → `Quote { id nextStep expiresAt secondsUntilExpiry }`. Keep only `quoteId` locally and resume with `OpenQuote` (or `Quote(id)`). Renew with `RenewQuote` |
| Sign-in step | Section 5. An anonymous quote is claimed by the first signed-in call that uses it |
| SIM choice + availability rules (`simBlocker`) | `SelectSim { option: ESIM \| SHIP \| HAVE_SIM, iccid }`; `CheckSim(iccid)` for the have-a-SIM field |
| Phone (BYOD / buy) | `CheckDevice(imei)`, `Devices`; buy one with the line via `SetQuoteDevice { sku, financing }` (or `deviceSku` on `StartActivation`) |
| Number choice | `AvailableNumbers(areaCode)` → `SelectPhoneNumber` (or `phoneNumber` on `StartActivation`) |
| Shipping | `SetShippingAddress` (needed for a shipped SIM or a phone) |
| Payment, promo, voucher | Tokenize the card at `/api/mock/payments/v1/tokens`, then `AddPaymentMethod { token }` → `SetQuotePaymentMethod`; `ApplyPromoCode` / `RemovePromoCode`; `CheckPromo` for inline validation |
| Finish (QR, badges, eSIM) | `SubmitActivation` → `Order`; then `OrderUpdated` + `EsimProfileUpdated`; `RetryEsimInstall` |
| Account dashboard | `Me` (account, subscriptions, usage meters, balance, payment methods); `UsageHistory`; `Transactions`; `Notifications` + `MarkNotificationsRead` |
| Add-on cart, funds, autopay, card | `AddOns`, `PurchaseAddOn`, `AddFunds`, `SetAutopay`, `SetDefaultPaymentMethod`, `RemovePaymentMethod` |
| Plan change | `ChangePlan { timing: NOW \| NEXT_CYCLE }`, `CancelPendingPlanChange` |
| Promos, vouchers, referral | `ApplyAccountPromo`, `RedeemVoucher`, `Referral`, `InviteFriend` |
| Current phone on the account | `Subscription.device` |
| Mobile / landline transfer | `PortProviders`, `PortEligibility`, `SubmitPortRequest`, `PortRequestUpdated` |
| Phone upgrade | `UpgradeEligibility`, `UpgradeOptions`, `TradeInQuote`, `FinancingQuote`, `PlaceUpgradeOrder`, `Order` / `OrderUpdated` for the tracker |
| Demo controls (expire quote, take SIM options offline) | `SetServiceFault(service, mode: SLOW \| FLAKY \| DOWN \| REJECT \| NONE)`, `ServiceHealth`, `ResetDemoData` |

### Nimbus (React Native), `src/lib/api.ts`

| Mock function | API |
|---|---|
| `signIn`, `sendOtp`, `verifyOtp` | `RequestSignInCode`, `VerifySignInCode` |
| `suggestNumbers(areaCode)` | `AvailableNumbers(areaCode)`, then `SelectPhoneNumber` to keep the pick |
| `checkPortEligibility(number)` | `PortEligibility(phoneNumber)` (numbers ending 0000 are ineligible, same as the mock) |
| `chargeCard(card, amount)` | `AddPaymentMethod` + `AddFunds` (top-up) or `SubmitActivation` (checkout) |
| `redeemVoucher(pin)` | `RedeemVoucher(code)` |
| `validatePromo(code)` | `ApplyAccountPromo(code)` on the account; `CheckPromo(code)` / `ApplyPromoCode` at checkout |
| `checkEsimStatus()` | `EsimProfile` / `EsimProfileUpdated`, `RetryEsimInstall` |

### Demo values that differ

| | Mocks today | API |
|---|---|---|
| Promo codes | Nimbus: `CLOUD9`, `WELCOME10` (10%), `SKYHIGH` (20% off add-ons) | Checkout: `WELCOME10` ($10 off), `HALFOFF`, `FREESIM`, `VOUCHER25`. Account: `CLOUD9` ($9 credit), `SKYHIGH` (20% of the plan as credit), and the checkout codes as credit |
| Vouchers | `1111222233334444` → $25, `5555666677778888` → $50 | Same two, plus `GIFT10`, `GIFT25`; each works once per customer |
| Test cards | 4242… works, …0002 declines | Same, plus …9995 insufficient funds, …0119 flaky (the processor drops the first response; the retry with the same key finds the charge) |

Update the in-app hints (`PROMO_HINT` and similar) when a screen switches to the API, or read them
from `CheckPromo` and `TestCards`.

---

## 10. Checklist per app

1. Add `src/data/` with the `NimbusSource` interface, `mock-source.ts` (wrapping the current
   functions) and `api-source.ts`. Screens call the source, never `lib/api.ts` or Apollo directly.
2. Install the packages and copy `apollo.ts` and `codegen.ts`. Copy the operations you need and
   run codegen.
3. Add `ApolloProvider` and the token store (localStorage on web, SecureStore on native).
4. Move one journey at a time, sign-in first, then activation. Keep the mock path working and
   test both with `?mock=1` and without.
5. Track orders and eSIM with subscriptions, plus `pollInterval` and `isTerminal` behind the
   `realtime: 'poll'` switch.
6. Store idempotency keys in the draft state.
7. Set `VITE_NIMBUS_API_URL` / `EXPO_PUBLIC_NIMBUS_API_URL` for the production build, and show an
   "Offline demo" badge when the health check fails and mocks are in use.
