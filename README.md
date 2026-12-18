# Nimbus API

The shared GraphQL backend for **Nimbus Mobile**, a fictional prepaid carrier. One gateway serves two
frontends: [Activate](https://github.com/muzz56/activate-demo) (React web) and
[Nimbus](https://github.com/muzz56/nimbus-app) (React Native / Expo). It fronts five downstream
services through resilient adapters, the way a carrier's GraphQL layer fronts billing, provisioning
and porting systems for web and mobile at once.

Fictional brand and data. Built with AI-assisted engineering (Claude Code).

- **Playground:** <https://nimbus-api-omega.vercel.app/api/graphql> (GraphiQL, runs in the browser)
- **Health:** <https://nimbus-api-omega.vercel.app/api/health>
- **Schema (SDL):** [packages/client/schema.graphql](packages/client/schema.graphql) · [type reference](docs/SCHEMA.md)
- **Frontend integration guide:** [INTEGRATION.md](INTEGRATION.md)

| | |
| --- | --- |
| Runtime | Node.js 22, TypeScript, GraphQL Yoga 5, Vercel serverless function at `/api/graphql` |
| Data | Postgres (Neon) with Prisma; docker-compose Postgres locally |
| Real-time | GraphQL subscriptions over Server-Sent Events, with a polling fallback |
| Auth | Email + one-time code, JWT access tokens, rotating refresh tokens with reuse detection |
| Resilience | Per-call timeouts, retries with exponential backoff and jitter, idempotency keys, circuit breakers, typed error mapping |
| Quality | DataLoader, zod validation, depth/cost/alias/token limits, per-IP rate limits, CORS allow-list, structured JSON logs, 134 Vitest tests |

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    WEB["Activate<br/>React web<br/>muzz56.github.io"]
    APP["Nimbus<br/>React Native / Expo"]
  end

  subgraph Vercel["Vercel serverless (Node 22)"]
    direction LR
    subgraph GW["GraphQL gateway · /api/graphql (Yoga)"]
      direction TB
      EDGE["CORS · per-IP rate limit<br/>depth · cost · alias · token limits"]
      AUTH["JWT auth · customer scoping"]
      RES["Resolvers<br/>zod validation · DataLoader<br/>result unions for business errors"]
      RT["Subscriptions over SSE<br/>pub/sub wake-up + source-of-truth poll"]
      EDGE --> AUTH --> RES
      RES --- RT
    end

    subgraph ADP["Adapters · one ServiceClient per service"]
      direction TB
      SC["circuit breaker → timeout → retry with backoff + jitter<br/>Idempotency-Key on payments and orders<br/>HTTP status → typed GraphQL errors"]
    end

    subgraph SVC["Mock downstream services (in-process, or HTTP at /api/mock/*)"]
      direction TB
      PAY["payments<br/>card → token · charge · refund"]
      ESIM["esim<br/>REQUESTED → DOWNLOADING → INSTALLED / FAILED"]
      PORT["porting<br/>SUBMITTED → … → COMPLETED / REJECTED"]
      INV["inventory<br/>SKU price + stock · trade-in · shipments"]
      NOTE["notifications<br/>email outbox"]
    end
  end

  subgraph PG["Postgres (Neon)"]
    direction TB
    DOM[("gateway tables<br/>Customer · Account · Subscription · Order<br/>Quote · PortRequest · PaymentMethod · …")]
    OWN[("svc_* tables<br/>owned by each mock service")]
  end

  WEB -- "HTTPS POST /api/graphql<br/>SSE for subscriptions" --> EDGE
  APP -- "HTTPS + SSE (expo/fetch)<br/>or polling" --> EDGE
  RES --> SC
  RT --> SC
  SC --> PAY & ESIM & PORT & INV & NOTE
  RES --> DOM
  PAY & ESIM & PORT & INV & NOTE --> OWN
```

**Why it is shaped this way**

- **The gateway never touches a service's tables.** Each mock service owns its `svc_*` tables and is
  reached only through its adapter, as if it were another team's system. Set
  `SERVICE_TRANSPORT=http` and the same adapters call the services over real HTTP at `/api/mock/<service>`.
- **Async work is pulled, not pushed.** Serverless functions cannot run background workers, so eSIM
  downloads, ports and shipments advance on the service's clock and the gateway syncs them when they
  are read (`src/domain/sync.ts`). Side effects such as activating the line or sending a notification
  run only for the caller whose conditional update wins, so concurrent readers never double-fire them.
- **Subscriptions degrade gracefully.** A stream emits the current state, then every change, and closes
  at a terminal state or after about 110 seconds (under the 120-second function limit). Each order, eSIM profile and
  port request has an `isTerminal` flag, so a client that cannot hold a connection polls the matching query.

### Activation request path

```mermaid
sequenceDiagram
  autonumber
  participant C as Client
  participant G as Gateway
  participant P as payments
  participant E as esim
  participant DB as Postgres
  C->>G: submitActivation(quoteId, idempotencyKey)
  G->>DB: same key already used? return that order
  G->>P: POST /v1/charges (Idempotency-Key: activation:<quote>)
  P-->>G: 503 (response lost)
  G->>P: retry after backoff, same key
  P-->>G: 201 stored result (charged once)
  G->>DB: order + payment + line + ledger (one transaction, refund if it fails)
  G->>E: POST /v1/profiles (Idempotency-Key: esim:<order>:1)
  E-->>G: 202 REQUESTED
  G-->>C: Order { status: PROCESSING, esimProfile }
  C->>G: subscription orderUpdated (SSE)
  loop until terminal or ~110 s
    G->>E: GET /v1/profiles/:id
    G-->>C: Order { status, esimProfile.status }
  end
```

## Customer journeys

| Journey | Operations |
| --- | --- |
| Activation | `plans` → `startActivation` → `requestSignInCode` / `verifySignInCode` → `availableNumbers` + `selectPhoneNumber` (optional) → `setQuoteDevice` (optional phone, paid or financed) → `selectSim` (`ESIM`, `SHIP`, `HAVE_SIM` + `checkSim` / `demoSims`) → `setShippingAddress` → `addPaymentMethod` → `setQuotePaymentMethod` → `applyPromoCode` → `submitActivation` → `orderUpdated` / `order`, `retryEsimInstall` |
| Resume and expiry | `me.openQuote`, `quote(id)`, `Quote.nextStep`, `Quote.secondsUntilExpiry`, `QuoteExpiredError`, `renewQuote` |
| Phone upgrade | `upgradeEligibility` → `devices` (variants priced and stocked by the inventory service) → `tradeInQuote` → `financingQuote` → `placeUpgradeOrder` (ship or pickup) → `order.tracking`, `orderUpdated`, `cancelOrder` (refund) |
| Number port-in | `portEligibility` → `submitPortRequest` → `portRequestUpdated` / `portRequest` (rejections carry a reason) |
| Account | `me` (usage meters, daily usage, add-ons, ledger, the phone on each line), `purchaseAddOn`, `setAutopay`, `addFunds`, `redeemVoucher`, `applyAccountPromo`, `changePlan` (now or next cycle), payment methods, `inviteFriend`, notifications |
| Demo tools | `demoUsers`, `testCards`, `demoSims`, `resetDemoData`, `setServiceFault`, `serviceHealth` |

## Error model

Expected business outcomes are **data**, returned as members of a result union. Each implements
`UserError { code message }`, so a client can always render `message`:

```graphql
mutation Pay($input: SubmitActivationInput!) {
  submitActivation(input: $input) {
    __typename
    ... on Order { id number status }
    ... on PaymentDeclinedError { message declineCode }
    ... on QuoteExpiredError { message quoteId }
    ... on ServiceUnavailableError { message service retryAfterSeconds }
    ... on UserError { message }
  }
}
```

Everything else is a GraphQL error with a stable `extensions.code`: `UNAUTHENTICATED`, `NOT_FOUND`,
`BAD_USER_INPUT`, `RATE_LIMITED` (with `retryAfterSeconds`), `SERVICE_UNAVAILABLE`, `CONFLICT`.
Unexpected errors are masked as `INTERNAL_SERVER_ERROR` and logged with the request id. Another
customer's record is `null` / `NOT_FOUND`, never `FORBIDDEN`, so ids cannot be probed.

## Resilience

Every adapter call goes through `ServiceClient` ([src/resilience/service-client.ts](src/resilience/service-client.ts)):

| Concern | Behaviour |
| --- | --- |
| Timeout | Per attempt, per service (payments 4 s, eSIM and porting 2.5 s, inventory 2 s, notifications 1.5 s); the request is aborted |
| Retries | Up to 2, exponential backoff with equal jitter, honouring `Retry-After`; **only** for GETs, requests with an idempotency key, or reads marked safe |
| Idempotency | Payments and order-creating calls send `Idempotency-Key`; the services store the first response and replay it. Gateway mutations take a client `idempotencyKey` too |
| Circuit breaker | Opens after 5 consecutive failures (3 for notifications), fails fast during the cooldown, then lets one trial through (half-open) |
| Error mapping | 2xx → data · business 4xx → `DomainRejection` → union member · 5xx, timeout, open circuit → `ServiceError` → `ServiceUnavailableError` |
| Compensation | Charge succeeded but the database write failed → refund; stock reserved but charge declined → release |
| Self-healing | If eSIM provisioning or shipment creation fails after payment, the order stands and the next read retries with the same idempotency key |

Try it with `setServiceFault(service, mode)`, which affects only your own requests (it uses a
breaker keyed to you, so other visitors are unaffected):

| Mode | What happens |
| --- | --- |
| `SLOW` | The service answers after 10 s; every attempt times out |
| `FLAKY` | The first attempt fails. For payments the charge goes through but the response is lost; the retry gets the stored result, so you are charged once |
| `DOWN` | Every call returns 503; after a few the circuit opens (`serviceHealth` shows `OPEN`) |
| `REJECT` | Business failure: card declined, eSIM download fails, port rejected, phone out of stock |

## Demo data

| Sign in as | State |
| --- | --- |
| `alex@nimbus.example` | Active Breeze line with usage, a data add-on, auto-pay, order and referral history |
| `jo@nimbus.example` | New customer with no line: run the activation flow |
| `sam@nimbus.example` | Payment due, with a card that declines: failure and recovery paths |

Each sign-in as one of these three gets a **private sandbox**: a fresh copy of the seeded account that
nobody else sees, so two people can explore Alex at once. A sandbox lives an hour after its last sign-in
or token refresh, then it is deleted and its SIM card, number and vouchers go back to the pool
(`me.sandboxExpiresAt` says when). Any other `@nimbus.example` address is a throwaway demo account
kept for a day after last use; any other address signs up a real customer. In demo mode
`requestSignInCode` returns the code as `demoCode`.

Sign-in codes are limited to 5 per address and 20 per IP every 15 minutes. `@nimbus.example`
addresses skip the per-address limit, so the public demo buttons keep working, and share a looser
60 per IP.

A frontend that calls the API from its own server (Activate is Next.js) would otherwise put all
its visitors behind its host's few egress addresses. With `NIMBUS_PROXY_SECRET` set on both sides,
it sends the visitor's address in `x-nimbus-client-ip` with the secret in `x-nimbus-proxy-secret`;
the API checks the secret in constant time and the address with `net.isIP`, and otherwise falls
back to `x-forwarded-for`. Browsers can't send either header: CORS never approves them.

| Input | Values |
| --- | --- |
| Test cards (only these tokenize) | `4242 4242 4242 4242` succeeds · `4000 0000 0000 0002` declines · `4000 0000 0000 9995` insufficient funds · `4000 0000 0000 0119` processor drops the first response · see `testCards` |
| Checkout promos | `WELCOME10` ($10 off first month) · `HALFOFF` · `FREESIM` (shipped SIM only) · `VOUCHER25` ($25 balance credit) |
| Account promos (`applyAccountPromo`) | `CLOUD9` ($9 credit) · `SKYHIGH` (20% of the plan as credit) · `WELCOME10`, `HALFOFF`, `VOUCHER25` also work · once per account |
| Account vouchers | `GIFT10`, `GIFT25`, `1111 2222 3333 4444`, `5555 6666 7777 8888` (once per customer) |
| Your own SIM | Any Luhn-valid 20-digit ICCID starting with 89, e.g. `8999 9000 0000 0000 0015`. The warehouse pool has 500 demo cards; `demoSims` lists free ones |
| Phone numbers | `availableNumbers` offers free numbers in the fictional 555-0100 to 555-0199 range (600 across six area codes; expired sandboxes give theirs back) |
| Phone finishes | Brand-safe ids (`midnight`, `glacier`, `carbon`, `obsidian`, ...). Old ids (`dusk`, `aurora`, `ink`, `night`) still work in SKUs and are listed in `DeviceColor.legacyIds` |
| Port-in rules | Numbers ending `0000` are not portable · account number `000000` does not match · PIN `0000` is wrong |
| IMEI check | TACs `35874211` (compatible, eSIM), `35102233` (no eSIM), `01234567` (incompatible), `35990011` (locked) |

`resetDemoData` puts the signed-in customer back to the seeded state. Every deploy re-seeds the catalogue and demo users.

## Run it locally

Prerequisites: Node 22, Docker.

```bash
cp .env.example .env
docker compose up -d postgres      # Postgres 16 on localhost:5544 (also creates nimbus_test)
npm install                        # also runs prisma generate
npx prisma migrate deploy
npm run db:seed
npm run dev                        # http://localhost:4000/api/graphql
```

```bash
npm test                           # unit + integration (integration uses the nimbus_test database)
npm run test:unit                  # no database needed
npx tsx scripts/smoke.ts http://localhost:4000   # end-to-end flow incl. SSE
```

Useful environment variables (all optional except `DATABASE_URL` and, in production, `JWT_SECRET`):

| Variable | Default | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | | Postgres connection string |
| `JWT_SECRET` | dev-only value | Signs access tokens; keys hashed codes and refresh tokens. Required in production |
| `DEMO_MODE` | `true` | Return sign-in codes in the response; enables fault injection |
| `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_SECONDS` | `120` / `60` | Per-IP request limit without a valid access token (a batch of up to 10 operations counts once) |
| `RATE_LIMIT_AUTH_MAX` | `600` | Per-IP limit for requests with a valid access token |
| `GRAPHQL_MAX_DEPTH` / `GRAPHQL_MAX_COST` / `GRAPHQL_MAX_ALIASES` | `10` / `8000` / `20` | Query limits |
| `TIMELINE_SCALE` | `1` | Speeds up mock-service timelines (tests use `0.01`) |
| `SUBSCRIPTION_MAX_SECONDS` | `50` | How long an SSE stream stays open |
| `SERVICE_TRANSPORT` | `in-process` | `http` calls the services through `/api/mock/*` |
| `CORS_ORIGINS` | | Extra allowed origins, comma-separated |
| `NIMBUS_PROXY_SECRET` | | Shared with a server-side proxy (Activate). A request carrying it in `x-nimbus-proxy-secret` is rate-limited by the visitor IP in `x-nimbus-client-ip` |

## Deploy to Vercel

1. Vercel → **Add New → Project** → import `muzz56/nimbus-api`. Framework preset: **Other**. Leave the build settings alone: `vercel.json` sets them.
2. Project → **Storage → Create Database → Neon (Postgres)** → connect it to the project for all environments. This adds `DATABASE_URL` (pooled) and `DATABASE_URL_UNPOOLED`.
3. Project → **Settings → Environment Variables** → add `JWT_SECRET` (any long random string, e.g. `openssl rand -base64 48`) for all environments.
4. **Deployments → Redeploy** (or push to `main`).
5. Nothing else: the build (`scripts/vercel-build.mjs`) runs `prisma migrate deploy` over the unpooled URL and seeds the catalogue and demo users. To run it by hand instead: `DATABASE_URL="<unpooled url>" npx prisma migrate deploy && DATABASE_URL="<unpooled url>" npm run db:seed`, and set `SKIP_SEED=true`.

Two things Vercel's Node runtime needs, both learned on the first deploy:

- Functions are compiled to **CommonJS** with the project `tsconfig.json`, so it uses
  `module: NodeNext` in a package without `"type": "module"`. `ESNext` output crashes on load.
- The runtime can't `require()` an **ESM-only** package. Every runtime dependency has a CommonJS
  entry, which is why access tokens are signed with `node:crypto` rather than `jose`.

## For frontend developers

The contract lives in [packages/client](packages/client): `schema.graphql`, shared operations in
`operations/*.graphql`, generated `TypedDocumentNode`s in `src/gql`, and a reference Apollo Client
setup (`src/apollo.ts`) with token refresh and an SSE link. [INTEGRATION.md](INTEGRATION.md) walks
through switching Activate and the Nimbus app from their local mocks to this API.

```bash
npm run codegen     # print schema.graphql, then regenerate packages/client/src/gql
npm run docs:schema # regenerate docs/SCHEMA.md and the reference below
```

## Schema reference

<!-- schema:start -->
<!-- Generated by npm run docs:schema. Full type reference: docs/SCHEMA.md -->

### Queries

| Field | Returns | Description |
| --- | --- | --- |
| `health` | `Health!` | Gateway, database and circuit-breaker status. |
| `plans` | `[Plan!]!` | Monthly plans and the free trial, in display order. |
| `plan(id: ID!)` | `Plan` | One plan by id, e.g. breeze. |
| `addOns` | `[AddOn!]!` | Add-ons a line can buy for the current cycle. |
| `devices(maker: String)` | `[Device!]!` | Phone catalogue. Variant price and stock come from the inventory service in one batched call. |
| `device(id: ID!)` | `Device` | One phone by id. |
| `tradeInModels` | `[TradeInModel!]!` | Phones accepted for trade-in. |
| `stores` | `[Store!]!` | Stores for in-store pickup. |
| `mobileProviders` | `[String!]!` | Fictional mobile carriers a number can be transferred from. |
| `landlineProviders` | `[String!]!` | Fictional landline providers a number can be transferred from. |
| `demoUsers` | `[DemoUser!]!` | Demo mode only: seeded accounts you can sign in as. |
| `testCards` | `[CardOption!]!` | Test card numbers accepted by the mock payments service. |
| `checkDevice(imei: String!)` | `DeviceCompatibility!` | Bring-your-own-phone check by IMEI (15 digits). |
| `checkSim(iccid: String!)` | `SimCheck!` | Validates a SIM number (ICCID) and whether it is free to use. |
| `checkPromo(code: String!, quoteId: ID)` | `PromoCheck!` | Checks a promo code, optionally against a quote's plan and SIM choice. |
| `availableNumbers(areaCode: String!)` | `[String!]!` | Up to four free numbers in an area code (from other area codes if it is full). Pass one to startActivation or selectPhoneNumber. |
| `demoSims(first: Int)` | `[String!]!` | Demo: SIM card numbers (ICCIDs) from the warehouse pool that are free to use with HAVE_SIM right now. |
| `portEligibility(phoneNumber: String!, kind: PortKind)` | `PortEligibility!` | Whether a number can be transferred to Nimbus. |
| `me` | `Customer` | The signed-in customer, or null. |
| `quote(id: ID!)` | `Quote` | A quote by id. Anonymous quotes can be read by anyone with the id until a customer claims them. |
| `order(id: ID!)` | `Order` | One of your orders. Syncs status from the downstream services. Null for anyone else's order. |
| `esimProfile(id: ID!)` | `EsimProfile` | One of your eSIM profiles, with the latest download status. |
| `portRequest(id: ID!)` | `PortRequest` | One of your number transfers, with the latest status. |
| `upgradeEligibility` | `UpgradeEligibility!` | Whether you can upgrade your phone now, and why not. |
| `tradeInQuote(input: TradeInInput!)` | `TradeInQuoteResult!` | A signed trade-in quote, valid for 30 minutes. |
| `financingQuote(input: FinancingInput!)` | `FinancingQuote!` | 24-month 0% APR financing for a variant, after down payment and trade-in. |
| `serviceHealth` | `[ServiceHealth!]!` | Circuit-breaker state per downstream service, as seen by your requests. |

### Mutations

| Field | Returns | Description |
| --- | --- | --- |
| `requestSignInCode(email: String!)` | `SignInCodeSent!` | Starts email sign-in. In demo mode the response includes the code. |
| `verifySignInCode(email: String!, code: String!, name: String)` | `VerifySignInResult!` | Verifies the code. Creates the customer on first sign-in. |
| `refreshSession(refreshToken: String!)` | `AuthPayload!` | Rotates the refresh token. Reusing an old refresh token revokes the whole session. |
| `signOut(refreshToken: String!)` | `Boolean!` | Revokes the session the refresh token belongs to. |
| `startActivation(input: StartActivationInput!)` | `QuoteResult!` | Starts an activation checkout for a plan. Works before sign-in; the quote is claimed on first signed-in use. |
| `selectSim(input: SelectSimInput!)` | `QuoteResult!` | Chooses eSIM, a shipped SIM card, or a SIM the customer already has. |
| `setShippingAddress(input: ShippingInput!)` | `QuoteResult!` | Sets the delivery address for a shipped SIM. |
| `applyPromoCode(input: QuotePromoInput!)` | `QuoteResult!` | Applies a checkout promo; returns InvalidCodeError with the reason if it does not apply. |
| `removePromoCode(quoteId: ID!)` | `QuoteResult!` | Removes the promo from a quote. |
| `setQuotePaymentMethod(input: QuotePaymentInput!)` | `QuoteResult!` | Chooses which saved card pays for the activation and future renewals. |
| `selectPhoneNumber(input: SelectPhoneNumberInput!)` | `QuoteResult!` | Chooses a number from availableNumbers for the new line, or clears the choice. |
| `setQuoteDevice(input: QuoteDeviceInput!)` | `QuoteResult!` | Adds a phone to the activation (paid today or financed), or removes it. |
| `renewQuote(quoteId: ID!)` | `QuoteResult!` | Extends an expired or expiring quote and re-prices it. |
| `submitActivation(input: SubmitActivationInput!)` | `OrderResult!` | Charges the card and places the activation order. Safe to retry with the same idempotency key. |
| `retryEsimInstall(orderId: ID!)` | `EsimResult!` | Requests a fresh eSIM profile for an activation order whose download failed. |
| `addPaymentMethod(input: AddPaymentMethodInput!)` | `PaymentMethodResult!` | Saves a card from a token, or tokenizes a test card through the payments service. |
| `setDefaultPaymentMethod(id: ID!)` | `PaymentMethod!` | Makes a saved card the default. |
| `removePaymentMethod(id: ID!)` | `Boolean!` | Deletes a saved card. |
| `placeUpgradeOrder(input: PlaceUpgradeOrderInput!)` | `OrderResult!` | Reserves stock, charges what is due today and places a phone order for shipping or pickup. |
| `cancelOrder(orderId: ID!)` | `Order!` | Cancels an order that has not shipped and refunds its payment. |
| `submitPortRequest(input: SubmitPortRequestInput!)` | `PortRequestResult!` | Starts transferring a number in from another provider. |
| `purchaseAddOn(input: PurchaseAddOnInput!)` | `OrderResult!` | Buys an add-on for this cycle with the account balance or the default card. |
| `setAutopay(enabled: Boolean!, paymentMethodId: ID)` | `Account!` | Turns auto-pay on (requires a card) or off. |
| `addFunds(input: AddFundsInput!)` | `PaymentResult!` | Charges a card and credits the balance. Clears a payment-due status once the balance is paid. |
| `redeemVoucher(code: String!)` | `VoucherResult!` | Redeems a voucher onto the balance. Demo codes (GIFT10, GIFT25, ...) work once per customer. |
| `applyAccountPromo(code: String!)` | `AccountPromoResult!` | Applies a promo code to the account as balance credit, once per code: CLOUD9 ($9), SKYHIGH (20% of the plan), or a checkout code like WELCOME10. |
| `changePlan(input: ChangePlanInput!)` | `Subscription!` | Switches plan now (difference charged to the balance) or at the next cycle. |
| `cancelPendingPlanChange(subscriptionId: ID!)` | `Subscription!` | Cancels a plan change scheduled for the next cycle. |
| `inviteFriend(email: String!)` | `Referral!` | Invites a friend. You earn $25 credit when they sign up. |
| `markNotificationsRead(ids: [ID!])` | `Int!` | Marks notifications read (all of them when ids is omitted). Returns how many changed. |
| `updateProfile(input: UpdateProfileInput!)` | `Customer!` | Updates your name or contact phone. |
| `resetDemoData` | `Customer!` | Restores the signed-in customer's data to its seeded state (a demo sandbox gets its fixture back). |
| `setServiceFault(service: ServiceName!, mode: FaultMode!)` | `[ServiceFault!]!` | Demo: make a mock downstream service misbehave for your requests only. |

### Subscriptions (SSE)

| Field | Returns | Description |
| --- | --- | --- |
| `orderUpdated(orderId: ID!)` | `Order!` | Status of one of your orders. |
| `esimProfileUpdated(profileId: ID!)` | `EsimProfile!` | Download status of one of your eSIM profiles. |
| `portRequestUpdated(portRequestId: ID!)` | `PortRequest!` | Status of one of your number transfers. |

<!-- schema:end -->

## Project structure

```
api/                    Vercel functions: graphql.ts, health.ts, mock.ts
prisma/                 schema.prisma, migrations, seed.ts
src/
  yoga.ts               Yoga server: schema, context, plugins
  graphql/              typeDefs, resolvers/, loaders (DataLoader), validation (zod), results (unions)
  domain/               pricing, async sync of downstream state, notifications, demo fixtures and reset
  adapters/             one adapter per downstream service
  resilience/           ServiceClient, circuit breaker, backoff and timeouts
  transport/            in-process and HTTP transports
  services/             the five mock downstream services
  auth/                 OTP hashing, JWT, refresh-token rotation
  plugins/              rate limiting, CORS, operation logging
packages/client/        schema.graphql, operations, codegen, Apollo reference client
test/unit, test/integration
scripts/                vercel-build, smoke test, schema printing and docs
```

## Honest limits

- Circuit breakers and the in-memory pub/sub live per serverless instance. The breaker still protects
  each instance; cross-instance events reach subscribers through their poll (about one second).
  Rate limits are shared across instances because they live in Postgres.
- Each SSE stream completes after about 110 seconds (the function limit is 120). That covers a shipped
  or picked-up order in the demo, but clients should still resubscribe if the last value is not
  terminal; [INTEGRATION.md](INTEGRATION.md) shows how.
- Stock restocks itself before a variant sells out, so the public demo never runs dry. Variants listed
  as sold out (stock 0) stay sold out.
- The mock services share the gateway's database for convenience, in their own `svc_*` tables.
- Payments accept only published processor test numbers. There is no real payment provider, and no real
  card, carrier, person or phone number anywhere in this project.

## License

MIT
