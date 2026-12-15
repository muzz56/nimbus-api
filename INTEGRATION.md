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

CORS allows `https://muzz56.github.io`, `https://muzz56.vercel.app` and any `localhost` or
`127.0.0.1` port (Vite on 5173, Expo web on 8081). Native iOS and Android builds send no `Origin`
header, so CORS doesn't apply to them.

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
  `refreshSession` call, then retry once. If the refresh fails, it clears the tokens and calls
  `onSignedOut`.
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
  onSignedOut: () => useStore.getState().setAccount(null),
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
  onSignedOut: () => useSession.getState().signOut(),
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

Any other email signs up a new customer. `ResetDemoData` restores the signed-in user's seeded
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
when the state is terminal, or after about 50 seconds because serverless functions have a time
limit. A normal completion isn't an error, so `graphql-sse` won't reconnect by itself. Resubscribe
when the stream ends before a terminal state:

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

Limits worth knowing: 120 requests per minute per IP; 5 sign-in codes per email and 20 per IP per
15 minutes; 10 voucher attempts per 10 minutes; query depth 10, aliases 20, cost 8000.

---

## 8. Idempotency keys

`submitActivation`, `placeUpgradeOrder`, `addFunds` and `purchaseAddOn` take a client-generated
`idempotencyKey`. A retry with the same key returns the original result and never charges twice,
even if the first response was lost.

- Create the key **when the user starts the submit**, store it with the draft (Zustand), and reuse
  it on every retry of that attempt.
- Create a new key only once the attempt succeeds or the user changes the order.
- Web: `crypto.randomUUID()`. React Native: `expo-crypto`'s `randomUUID()`.

---

## 9. Mapping today's mocks to operations

Plan IDs (`trial`, `drizzle`, `breeze`, `gale`, `storm`), add-on IDs, device IDs and SKUs
(`LUMIO-ONE-PRO-SLATE-256`, …) match Activate's catalogue, so stored selections carry over.
Money is `Money { cents amount formatted currency }`: show `formatted` and compute with `cents`.

### Activate (web)

| Today (store / lib) | API |
|---|---|
| `flow.planId`, quote + 30-minute expiry in localStorage | `StartActivation` → `Quote { id nextStep expiresAt secondsUntilExpiry }`. Keep only `quoteId` locally and resume with `OpenQuote` (or `Quote(id)`). Renew with `RenewQuote` |
| Sign-in step | Section 5. An anonymous quote is claimed by the first signed-in call that uses it |
| SIM choice + availability rules (`simBlocker`) | `SelectSim { option: ESIM \| SHIP \| HAVE_SIM, iccid }`; `CheckSim(iccid)` for the have-a-SIM field |
| Phone (BYOD / buy) | `CheckDevice(imei)`, `Devices` |
| Shipping | `SetShippingAddress` |
| Payment, promo, voucher | Tokenize the card at `/api/mock/payments/v1/tokens`, then `AddPaymentMethod { token }` → `SetQuotePaymentMethod`; `ApplyPromoCode` / `RemovePromoCode`; `CheckPromo` for inline validation |
| Finish (QR, badges, eSIM) | `SubmitActivation` → `Order`; then `OrderUpdated` + `EsimProfileUpdated`; `RetryEsimInstall` |
| Account dashboard | `Me` (account, subscriptions, usage meters, balance, payment methods); `UsageHistory`; `Transactions`; `Notifications` + `MarkNotificationsRead` |
| Add-on cart, funds, autopay, card | `AddOns`, `PurchaseAddOn`, `AddFunds`, `SetAutopay`, `SetDefaultPaymentMethod`, `RemovePaymentMethod` |
| Plan change | `ChangePlan { timing: NOW \| NEXT_CYCLE }`, `CancelPendingPlanChange` |
| Promos, vouchers, referral | `RedeemVoucher`, `Referral`, `InviteFriend` |
| Mobile / landline transfer | `PortProviders`, `PortEligibility`, `SubmitPortRequest`, `PortRequestUpdated` |
| Phone upgrade | `UpgradeEligibility`, `UpgradeOptions`, `TradeInQuote`, `FinancingQuote`, `PlaceUpgradeOrder`, `Order` / `OrderUpdated` for the tracker |
| Demo controls (expire quote, take SIM options offline) | `SetServiceFault(service, mode: SLOW \| FLAKY \| DOWN \| REJECT \| NONE)`, `ServiceHealth`, `ResetDemoData` |

### Nimbus (React Native), `src/lib/api.ts`

| Mock function | API |
|---|---|
| `signIn`, `sendOtp`, `verifyOtp` | `RequestSignInCode`, `VerifySignInCode` |
| `suggestNumbers(areaCode)` | `AvailableNumbers(areaCode)` |
| `checkPortEligibility(number)` | `PortEligibility(phoneNumber)` (numbers ending 0000 are ineligible, same as the mock) |
| `chargeCard(card, amount)` | `AddPaymentMethod` + `AddFunds` (top-up) or `SubmitActivation` (checkout) |
| `redeemVoucher(pin)` | `RedeemVoucher(code)` |
| `validatePromo(code)` | `CheckPromo(code)` |
| `checkEsimStatus()` | `EsimProfile` / `EsimProfileUpdated`, `RetryEsimInstall` |

### Demo values that differ

| | Mocks today | API |
|---|---|---|
| Promo codes | Nimbus: `CLOUD9`, `WELCOME10` (10%), `SKYHIGH` | `WELCOME10` ($10 off), `HALFOFF`, `FREESIM`, `VOUCHER25` |
| Vouchers | `1111222233334444` → $25, `5555666677778888` → $50 | Same two, plus `GIFT10`, `GIFT25` |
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
