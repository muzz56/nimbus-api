# Nimbus API schema reference

Generated from the live schema by `npm run docs:schema`. Do not edit by hand.
The SDL lives at [packages/client/schema.graphql](../packages/client/schema.graphql).

## Operations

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

## Types

### Account

| Field | Type | Description |
| --- | --- | --- |
| `id` | `ID!` |  |
| `accountNumber` | `String!` |  |
| `status` | `AccountStatus!` |  |
| `balance` | `Money!` | Positive means money owed; negative means credit on the account. |
| `autopay` | `Boolean!` |  |
| `subscriptions` | `[Subscription!]!` |  |
| `transactions(first: Int, after: String)` | `TransactionConnection!` |  |
| `appliedPromos` | `[AppliedPromo!]!` | Promo codes applied to this account with applyAccountPromo, newest first. |

### AccountPromoResult

One of: `Account` | `InvalidCodeError` | `ValidationError`

### AccountStatus

- `ACTIVE`
- `SUSPENDED`
- `PAYMENT_DUE`

### AddFundsInput

| Field | Type | Description |
| --- | --- | --- |
| `amountCents` | `Int!` |  |
| `paymentMethodId` | `ID!` |  |
| `idempotencyKey` | `String!` |  |

### AddOn

| Field | Type | Description |
| --- | --- | --- |
| `id` | `ID!` |  |
| `name` | `String!` |  |
| `price` | `Money!` |  |
| `description` | `String!` |  |
| `kind` | `AddOnKind!` |  |
| `amount` | `Int!` |  |
| `unit` | `String!` |  |

### AddOnKind

- `DATA`
- `INTL`
- `ROAM`
- `HOTSPOT`

### AddPaymentMethodInput

| Field | Type | Description |
| --- | --- | --- |
| `token` | `String` | A token from POST /api/mock/payments/v1/tokens (preferred: the card never touches the gateway). |
| `card` | `TestCardInput` | Or a test card for the gateway to tokenize on your behalf. |
| `makeDefault` | `Boolean` |  |

### Address

| Field | Type | Description |
| --- | --- | --- |
| `name` | `String!` |  |
| `line1` | `String!` |  |
| `line2` | `String` |  |
| `city` | `String!` |  |
| `state` | `String!` |  |
| `zip` | `String!` |  |

### AddressInput

| Field | Type | Description |
| --- | --- | --- |
| `name` | `String!` |  |
| `line1` | `String!` |  |
| `line2` | `String` |  |
| `city` | `String!` |  |
| `state` | `String!` | Two-letter US state code |
| `zip` | `String!` | 5-digit ZIP |

### AppliedPromo

| Field | Type | Description |
| --- | --- | --- |
| `code` | `String!` |  |
| `label` | `String!` |  |
| `credit` | `Money!` | Credit added to the balance. |
| `appliedAt` | `DateTime!` |  |

### AuthPayload

| Field | Type | Description |
| --- | --- | --- |
| `accessToken` | `String!` |  |
| `refreshToken` | `String!` |  |
| `accessTokenExpiresAt` | `DateTime!` | When the access token expires. Refresh before this. |
| `customer` | `Customer!` |  |
| `isNewCustomer` | `Boolean!` |  |

### BreakerState

- `CLOSED`
- `OPEN`
- `HALF_OPEN`

### CardBrand

- `VISA`
- `MASTERCARD`
- `AMEX`
- `DISCOVER`

### CardOption

| Field | Type | Description |
| --- | --- | --- |
| `number` | `String!` |  |
| `label` | `String!` |  |

### ChangePlanInput

| Field | Type | Description |
| --- | --- | --- |
| `subscriptionId` | `ID!` |  |
| `planId` | `ID!` |  |
| `timing` | `PlanChangeTiming` |  |

### CheckoutStep

- `SIGN_IN`
- `SIM`
- `SHIPPING`
- `PAYMENT`
- `REVIEW`
- `SUBMITTED`

### Customer

| Field | Type | Description |
| --- | --- | --- |
| `id` | `ID!` |  |
| `email` | `String!` |  |
| `name` | `String!` |  |
| `phone` | `String` |  |
| `isDemo` | `Boolean!` |  |
| `createdAt` | `DateTime!` |  |
| `account` | `Account` |  |
| `paymentMethods` | `[PaymentMethod!]!` |  |
| `orders(first: Int, after: String, type: OrderType)` | `OrderConnection!` |  |
| `portRequests` | `[PortRequest!]!` |  |
| `esimProfiles` | `[EsimProfile!]!` |  |
| `notifications(unreadOnly: Boolean, first: Int)` | `[Notification!]!` |  |
| `unreadNotificationCount` | `Int!` |  |
| `referral` | `ReferralSummary!` |  |
| `openQuote` | `Quote` | The newest open activation quote, for resuming a checkout. |
| `demoFaults` | `[ServiceFault!]!` |  |
| `sandboxExpiresAt` | `DateTime` | Demo data only: when this account and everything in it is deleted. Each sign-in or refresh pushes it back. Null for real accounts. |

### DailyUsage

| Field | Type | Description |
| --- | --- | --- |
| `date` | `String!` |  |
| `dataGb` | `Float!` |  |
| `minutes` | `Int!` |  |
| `texts` | `Int!` |  |

### DateTime

ISO-8601 timestamp, e.g. 2026-12-15T18:30:00.000Z

### Delivery

| Field | Type | Description |
| --- | --- | --- |
| `method` | `DeliveryMethod!` |  |
| `address` | `Address` |  |
| `store` | `Store` |  |

### DeliveryMethod

- `SHIP`
- `PICKUP`
- `NONE`

### DemoUser

| Field | Type | Description |
| --- | --- | --- |
| `email` | `String!` |  |
| `name` | `String!` |  |
| `description` | `String!` |  |

### Device

| Field | Type | Description |
| --- | --- | --- |
| `id` | `ID!` |  |
| `name` | `String!` |  |
| `maker` | `String!` |  |
| `blurb` | `String!` |  |
| `specs` | `[String!]!` |  |
| `foldable` | `Boolean!` |  |
| `colors` | `[DeviceColor!]!` |  |
| `variants` | `[DeviceVariant!]!` |  |
| `fromPrice` | `Money` | Lowest variant price |

### DeviceColor

| Field | Type | Description |
| --- | --- | --- |
| `id` | `ID!` |  |
| `name` | `String!` |  |
| `hex` | `String!` |  |
| `legacyIds` | `[ID!]!` | Ids this finish had before the brand-safe rename (e.g. dusk for midnight). SKUs built from them still work. |

### DeviceCompatibility

| Field | Type | Description |
| --- | --- | --- |
| `imei` | `String!` |  |
| `model` | `String!` |  |
| `compatible` | `Boolean!` |  |
| `esimCapable` | `Boolean!` |  |
| `reason` | `String` |  |

### DeviceCondition

- `GOOD`
- `CRACKED`
- `DEAD`

### DeviceFinancing

| Field | Type | Description |
| --- | --- | --- |
| `monthlyPayment` | `Money!` |  |
| `monthsLeft` | `Int!` |  |
| `remaining` | `Money!` | Still to pay: monthlyPayment x monthsLeft. |

### DeviceVariant

A purchasable variant. Price and stock come from the inventory service.

| Field | Type | Description |
| --- | --- | --- |
| `sku` | `ID!` |  |
| `colorId` | `ID!` |  |
| `storageGb` | `Int!` |  |
| `storageLabel` | `String!` |  |
| `price` | `Money!` |  |
| `inStock` | `Boolean!` |  |
| `stock` | `Int!` |  |

### EsimProfile

| Field | Type | Description |
| --- | --- | --- |
| `id` | `ID!` |  |
| `iccid` | `String!` |  |
| `activationCode` | `String!` | LPA string to encode as a QR code, or paste into the phone's eSIM settings. |
| `status` | `EsimStatus!` |  |
| `progress` | `Int!` |  |
| `failureReason` | `String` |  |
| `isTerminal` | `Boolean!` | True once status is INSTALLED or FAILED: stop polling. |
| `orderId` | `ID` |  |
| `updatedAt` | `DateTime!` |  |

### EsimResult

One of: `EsimProfile` | `ServiceUnavailableError` | `NotEligibleError`

### EsimStatus

- `REQUESTED`
- `DOWNLOADING`
- `INSTALLED`
- `FAILED`

### FaultMode

- `NONE`
- `SLOW`: Responses take longer than the adapter timeout
- `FLAKY`: The first attempt fails; the retry succeeds
- `DOWN`: Every call fails; the circuit breaker opens
- `REJECT`: Business rejection: decline, failed eSIM, rejected port, out of stock

### FieldIssue

| Field | Type | Description |
| --- | --- | --- |
| `field` | `String!` |  |
| `message` | `String!` |  |

### FinancingInput

| Field | Type | Description |
| --- | --- | --- |
| `sku` | `ID!` |  |
| `downPaymentCents` | `Int` |  |
| `tradeInQuoteId` | `ID` |  |

### FinancingQuote

| Field | Type | Description |
| --- | --- | --- |
| `sku` | `ID!` |  |
| `devicePrice` | `Money!` |  |
| `downPayment` | `Money!` |  |
| `tradeInCredit` | `Money!` |  |
| `financedAmount` | `Money!` |  |
| `months` | `Int!` |  |
| `aprPercent` | `Float!` |  |
| `monthlyPayment` | `Money!` |  |
| `dueToday` | `Money!` |  |

### Health

| Field | Type | Description |
| --- | --- | --- |
| `ok` | `Boolean!` |  |
| `database` | `Boolean!` |  |
| `version` | `String!` |  |
| `demoMode` | `Boolean!` |  |
| `time` | `DateTime!` |  |
| `services` | `[ServiceHealth!]!` |  |

### InvalidCodeError

Implements `UserError`.

| Field | Type | Description |
| --- | --- | --- |
| `message` | `String!` |  |
| `code` | `String!` |  |
| `codeEntered` | `String!` |  |

### InvalidSignInCodeError

Implements `UserError`.

| Field | Type | Description |
| --- | --- | --- |
| `message` | `String!` |  |
| `code` | `String!` |  |
| `attemptsLeft` | `Int!` |  |

### JSON

Arbitrary JSON value

### LineDevice

The phone on a line.

| Field | Type | Description |
| --- | --- | --- |
| `sku` | `ID!` |  |
| `device` | `Device!` |  |
| `color` | `DeviceColor` |  |
| `storageGb` | `Int!` |  |
| `storageLabel` | `String!` |  |
| `since` | `DateTime` | When it arrived. Null if unknown. |
| `financing` | `DeviceFinancing` | Null when the phone is paid off or was bought outright. |

### LineItem

| Field | Type | Description |
| --- | --- | --- |
| `label` | `String!` |  |
| `detail` | `String` |  |
| `amount` | `Money!` |  |
| `monthly` | `Boolean!` |  |

### Money

An amount of money in US dollars.

| Field | Type | Description |
| --- | --- | --- |
| `cents` | `Int!` |  |
| `amount` | `Float!` | Dollars as a decimal, e.g. 35.0 |
| `formatted` | `String!` | Display string, e.g. $35.00 |
| `currency` | `String!` |  |

### NotEligibleError

Implements `UserError`.

| Field | Type | Description |
| --- | --- | --- |
| `message` | `String!` |  |
| `code` | `String!` |  |
| `reason` | `String!` |  |

### Notification

| Field | Type | Description |
| --- | --- | --- |
| `id` | `ID!` |  |
| `channel` | `NotificationChannel!` |  |
| `title` | `String!` |  |
| `body` | `String!` |  |
| `read` | `Boolean!` |  |
| `createdAt` | `DateTime!` |  |

### NotificationChannel

- `EMAIL`
- `SMS`
- `PUSH`
- `IN_APP`

### Order

| Field | Type | Description |
| --- | --- | --- |
| `id` | `ID!` |  |
| `number` | `String!` |  |
| `type` | `OrderType!` |  |
| `status` | `OrderStatus!` |  |
| `isTerminal` | `Boolean!` | True once the order can no longer change: stop polling. |
| `lines` | `[LineItem!]!` |  |
| `dueToday` | `Money!` |  |
| `monthly` | `Money!` |  |
| `tax` | `Money!` |  |
| `discount` | `Money!` |  |
| `delivery` | `Delivery` |  |
| `tracking` | `Tracking` |  |
| `events` | `[OrderEvent!]!` |  |
| `esimProfile` | `EsimProfile` |  |
| `payment` | `Payment` |  |
| `details` | `JSON!` | Free-form details per type, e.g. sku, trade-in, financing for upgrades. |
| `canCancel` | `Boolean!` |  |
| `placedAt` | `DateTime!` |  |
| `updatedAt` | `DateTime!` |  |

### OrderConnection

| Field | Type | Description |
| --- | --- | --- |
| `edges` | `[OrderEdge!]!` |  |
| `pageInfo` | `PageInfo!` |  |

### OrderEdge

| Field | Type | Description |
| --- | --- | --- |
| `cursor` | `String!` |  |
| `node` | `Order!` |  |

### OrderEvent

| Field | Type | Description |
| --- | --- | --- |
| `status` | `OrderStatus!` |  |
| `note` | `String!` |  |
| `at` | `DateTime!` |  |

### OrderResult

One of: `Order` | `PaymentDeclinedError` | `QuoteExpiredError` | `ValidationError` | `NotEligibleError` | `OutOfStockError` | `ServiceUnavailableError`

### OrderStatus

- `PLACED`
- `PROCESSING`
- `SHIPPED`
- `READY_FOR_PICKUP`
- `DELIVERED`
- `COMPLETED`
- `FAILED`
- `CANCELLED`

### OrderType

- `ACTIVATION`
- `UPGRADE`
- `ADD_ON`

### OutOfStockError

Implements `UserError`.

| Field | Type | Description |
| --- | --- | --- |
| `message` | `String!` |  |
| `code` | `String!` |  |
| `sku` | `String!` |  |

### OwnedAddOn

| Field | Type | Description |
| --- | --- | --- |
| `id` | `ID!` |  |
| `addOn` | `AddOn!` |  |
| `purchasedAt` | `DateTime!` |  |
| `expiresAt` | `DateTime!` |  |
| `used` | `Int!` |  |

### PageInfo

| Field | Type | Description |
| --- | --- | --- |
| `hasNextPage` | `Boolean!` |  |
| `endCursor` | `String` |  |

### Payment

| Field | Type | Description |
| --- | --- | --- |
| `id` | `ID!` |  |
| `amount` | `Money!` |  |
| `refunded` | `Money!` |  |
| `status` | `PaymentStatus!` |  |
| `description` | `String!` |  |
| `paymentMethod` | `PaymentMethod` |  |
| `createdAt` | `DateTime!` |  |

### PaymentDeclinedError

Implements `UserError`.

| Field | Type | Description |
| --- | --- | --- |
| `message` | `String!` |  |
| `code` | `String!` |  |
| `declineCode` | `String` |  |

### PaymentMethod

| Field | Type | Description |
| --- | --- | --- |
| `id` | `ID!` |  |
| `brand` | `CardBrand!` |  |
| `last4` | `String!` |  |
| `expMonth` | `Int!` |  |
| `expYear` | `Int!` |  |
| `holderName` | `String!` |  |
| `isDefault` | `Boolean!` |  |
| `createdAt` | `DateTime!` |  |

### PaymentMethodResult

One of: `PaymentMethod` | `ValidationError` | `ServiceUnavailableError`

### PaymentResult

One of: `Payment` | `PaymentDeclinedError` | `ValidationError` | `ServiceUnavailableError`

### PaymentStatus

- `SUCCEEDED`
- `REFUNDED`
- `PARTIALLY_REFUNDED`

### PayWith

- `BALANCE`
- `CARD`

### PlaceUpgradeOrderInput

| Field | Type | Description |
| --- | --- | --- |
| `sku` | `ID!` |  |
| `financing` | `Boolean!` |  |
| `downPaymentCents` | `Int` |  |
| `tradeInQuoteId` | `ID` |  |
| `protection` | `Boolean` |  |
| `planId` | `ID` | Optionally switch plans with the new phone. |
| `delivery` | `UpgradeDeliveryInput!` |  |
| `paymentMethodId` | `ID!` |  |
| `idempotencyKey` | `String!` |  |

### Plan

| Field | Type | Description |
| --- | --- | --- |
| `id` | `ID!` |  |
| `name` | `String!` |  |
| `price` | `Money!` |  |
| `dataGb` | `Int` | null means unlimited |
| `minutes` | `Int` |  |
| `texts` | `Int` |  |
| `hotspotGb` | `Int!` |  |
| `network` | `String!` |  |
| `speed` | `String!` |  |
| `tagline` | `String!` |  |
| `perks` | `[String!]!` |  |
| `trialDays` | `Int` |  |
| `isTrial` | `Boolean!` |  |
| `popular` | `Boolean!` |  |

### PlanChangeTiming

- `NOW`
- `NEXT_CYCLE`

### PortEligibility

| Field | Type | Description |
| --- | --- | --- |
| `phoneNumber` | `String!` |  |
| `eligible` | `Boolean!` |  |
| `reason` | `String` |  |

### PortKind

- `MOBILE`
- `LANDLINE`

### PortRequest

| Field | Type | Description |
| --- | --- | --- |
| `id` | `ID!` |  |
| `kind` | `PortKind!` |  |
| `phoneNumber` | `String!` |  |
| `provider` | `String!` |  |
| `holderName` | `String!` |  |
| `status` | `PortStatus!` |  |
| `rejectionReason` | `String` |  |
| `isTerminal` | `Boolean!` |  |
| `createdAt` | `DateTime!` |  |
| `updatedAt` | `DateTime!` |  |

### PortRequestResult

One of: `PortRequest` | `ValidationError` | `NotEligibleError` | `ServiceUnavailableError`

### PortStatus

- `SUBMITTED`
- `VALIDATING`
- `APPROVED`
- `SCHEDULED`
- `COMPLETED`
- `REJECTED`

### PriceBreakdown

| Field | Type | Description |
| --- | --- | --- |
| `lines` | `[LineItem!]!` |  |
| `subtotal` | `Money!` |  |
| `discount` | `Money!` |  |
| `tax` | `Money!` |  |
| `dueToday` | `Money!` |  |
| `monthly` | `Money!` |  |
| `balanceCredit` | `Money!` | Voucher value credited to the balance after the order. |

### PromoCheck

| Field | Type | Description |
| --- | --- | --- |
| `code` | `String!` |  |
| `valid` | `Boolean!` |  |
| `label` | `String` |  |
| `reason` | `String` |  |

### PurchaseAddOnInput

| Field | Type | Description |
| --- | --- | --- |
| `subscriptionId` | `ID!` |  |
| `addOnId` | `ID!` |  |
| `payWith` | `PayWith` |  |
| `idempotencyKey` | `String!` |  |

### Quote

A resumable activation checkout. It expires after a period of inactivity.

| Field | Type | Description |
| --- | --- | --- |
| `id` | `ID!` |  |
| `status` | `QuoteStatus!` |  |
| `plan` | `Plan!` |  |
| `simOption` | `SimOption` |  |
| `iccid` | `String` |  |
| `phoneNumber` | `String` | The number chosen from availableNumbers. Null means one is assigned at activation. |
| `device` | `QuoteDevice` | A phone bought with the activation. It ships, so the quote needs a shipping address. |
| `shippingAddress` | `Address` |  |
| `paymentMethod` | `PaymentMethod` |  |
| `promoCode` | `String` |  |
| `promoLabel` | `String` |  |
| `pricing` | `PriceBreakdown!` |  |
| `nextStep` | `CheckoutStep!` | The next step the customer has to complete. |
| `expiresAt` | `DateTime!` |  |
| `secondsUntilExpiry` | `Int!` |  |
| `order` | `Order` |  |
| `createdAt` | `DateTime!` |  |
| `updatedAt` | `DateTime!` |  |

### QuoteDevice

A phone bought with an activation.

| Field | Type | Description |
| --- | --- | --- |
| `sku` | `ID!` |  |
| `device` | `Device!` |  |
| `color` | `DeviceColor` |  |
| `storageGb` | `Int!` |  |
| `storageLabel` | `String!` |  |
| `price` | `Money!` |  |
| `financing` | `Boolean!` | True: 0% APR monthly payments. False: paid in full today. |
| `monthlyPayment` | `Money` |  |
| `months` | `Int` |  |

### QuoteDeviceInput

| Field | Type | Description |
| --- | --- | --- |
| `quoteId` | `ID!` |  |
| `sku` | `ID` | A DeviceVariant sku, or null to remove the phone. |
| `financing` | `Boolean` |  |

### QuoteExpiredError

Implements `UserError`.

| Field | Type | Description |
| --- | --- | --- |
| `message` | `String!` |  |
| `code` | `String!` |  |
| `quoteId` | `ID!` |  |
| `expiredAt` | `DateTime!` |  |

### QuotePaymentInput

| Field | Type | Description |
| --- | --- | --- |
| `quoteId` | `ID!` |  |
| `paymentMethodId` | `ID!` |  |

### QuotePromoInput

| Field | Type | Description |
| --- | --- | --- |
| `quoteId` | `ID!` |  |
| `code` | `String!` |  |

### QuoteResult

One of: `Quote` | `ValidationError` | `QuoteExpiredError` | `NotEligibleError` | `InvalidCodeError`

### QuoteStatus

- `OPEN`
- `SUBMITTED`
- `EXPIRED`

### Referral

| Field | Type | Description |
| --- | --- | --- |
| `id` | `ID!` |  |
| `email` | `String!` |  |
| `status` | `ReferralStatus!` |  |
| `createdAt` | `DateTime!` |  |

### ReferralStatus

- `INVITED`
- `JOINED`
- `REWARDED`

### ReferralSummary

| Field | Type | Description |
| --- | --- | --- |
| `code` | `String!` |  |
| `shareUrl` | `String!` |  |
| `invited` | `Int!` |  |
| `joined` | `Int!` |  |
| `creditEarned` | `Money!` |  |
| `referrals` | `[Referral!]!` |  |

### SelectPhoneNumberInput

| Field | Type | Description |
| --- | --- | --- |
| `quoteId` | `ID!` |  |
| `phoneNumber` | `String` | A number from availableNumbers, or null to have one assigned. |

### SelectSimInput

| Field | Type | Description |
| --- | --- | --- |
| `quoteId` | `ID!` |  |
| `option` | `SimOption!` |  |
| `iccid` | `String` | Required when option is HAVE_SIM: the 19 or 20 digits printed on the SIM card. |

### ServiceFault

| Field | Type | Description |
| --- | --- | --- |
| `service` | `ServiceName!` |  |
| `mode` | `FaultMode!` |  |

### ServiceHealth

| Field | Type | Description |
| --- | --- | --- |
| `service` | `ServiceName!` |  |
| `breaker` | `BreakerState!` |  |
| `consecutiveFailures` | `Int!` |  |
| `retryAfterSeconds` | `Int!` |  |
| `timeoutMs` | `Int!` |  |
| `retries` | `Int!` |  |

### ServiceName

- `PAYMENTS`
- `ESIM`
- `PORTING`
- `INVENTORY`
- `NOTIFICATIONS`

### ServiceUnavailableError

Implements `UserError`.

| Field | Type | Description |
| --- | --- | --- |
| `message` | `String!` |  |
| `code` | `String!` |  |
| `service` | `String!` |  |
| `retryAfterSeconds` | `Int!` |  |

### ShippingInput

| Field | Type | Description |
| --- | --- | --- |
| `quoteId` | `ID!` |  |
| `address` | `AddressInput!` |  |

### SignInCodeSent

| Field | Type | Description |
| --- | --- | --- |
| `email` | `String!` |  |
| `expiresAt` | `DateTime!` |  |
| `demoCode` | `String` | Only present in demo mode: the code that would have been emailed. |

### SimCheck

| Field | Type | Description |
| --- | --- | --- |
| `iccid` | `String!` |  |
| `valid` | `Boolean!` |  |
| `available` | `Boolean!` |  |
| `message` | `String` |  |

### SimOption

- `ESIM`
- `SHIP`
- `HAVE_SIM`

### StartActivationInput

| Field | Type | Description |
| --- | --- | --- |
| `planId` | `ID!` |  |
| `promoCode` | `String` |  |
| `phoneNumber` | `String` | Optional: a number from availableNumbers. |
| `deviceSku` | `ID` | Optional: a phone to buy with the line (a DeviceVariant sku). |
| `deviceFinancing` | `Boolean` | With deviceSku: pay over 24 months at 0% APR instead of in full today. |

### Store

| Field | Type | Description |
| --- | --- | --- |
| `id` | `ID!` |  |
| `name` | `String!` |  |
| `address` | `String!` |  |
| `hours` | `String!` |  |

### SubmitActivationInput

| Field | Type | Description |
| --- | --- | --- |
| `quoteId` | `ID!` |  |
| `idempotencyKey` | `String!` | Client-generated UUID. Retrying with the same key never places or charges twice. |

### SubmitPortRequestInput

| Field | Type | Description |
| --- | --- | --- |
| `kind` | `PortKind!` |  |
| `phoneNumber` | `String!` |  |
| `provider` | `String!` |  |
| `accountNumber` | `String!` |  |
| `pin` | `String!` | Transfer PIN from the current provider. Sent to the porting service and never stored. |
| `holderName` | `String!` |  |
| `subscriptionId` | `ID` | Optional: the line that should take this number once the transfer completes. |
| `idempotencyKey` | `String!` |  |

### Subscription

| Field | Type | Description |
| --- | --- | --- |
| `id` | `ID!` |  |
| `phoneNumber` | `String` |  |
| `status` | `SubscriptionStatus!` |  |
| `plan` | `Plan!` |  |
| `pendingPlan` | `Plan` |  |
| `simType` | `SimOption` |  |
| `cycleStart` | `DateTime!` |  |
| `cycleEnd` | `DateTime!` |  |
| `daysLeftInCycle` | `Int!` |  |
| `activatedAt` | `DateTime` |  |
| `usage` | `UsageSummary!` |  |
| `usageHistory(days: Int)` | `[DailyUsage!]!` |  |
| `addOns` | `[OwnedAddOn!]!` |  |
| `device` | `LineDevice` | The phone on this line, if Nimbus knows it (bought with an activation or an upgrade, or seeded). |

### SubscriptionStatus

- `PENDING_ACTIVATION`
- `ACTIVE`
- `SUSPENDED`
- `CANCELLED`

### TestCardInput

Publicly documented processor test card numbers only, e.g. 4242 4242 4242 4242.

| Field | Type | Description |
| --- | --- | --- |
| `number` | `String!` |  |
| `expMonth` | `Int!` |  |
| `expYear` | `Int!` |  |
| `cvc` | `String!` |  |
| `holderName` | `String!` |  |

### Tracking

| Field | Type | Description |
| --- | --- | --- |
| `carrier` | `String` |  |
| `trackingNumber` | `String` |  |
| `status` | `String!` |  |

### TradeInInput

| Field | Type | Description |
| --- | --- | --- |
| `modelId` | `ID!` |  |
| `condition` | `DeviceCondition!` |  |

### TradeInModel

| Field | Type | Description |
| --- | --- | --- |
| `id` | `ID!` |  |
| `name` | `String!` |  |

### TradeInQuote

| Field | Type | Description |
| --- | --- | --- |
| `id` | `ID!` |  |
| `model` | `TradeInModel!` |  |
| `condition` | `DeviceCondition!` |  |
| `credit` | `Money!` |  |
| `expiresAt` | `DateTime!` |  |

### TradeInQuoteResult

One of: `TradeInQuote` | `NotEligibleError` | `ServiceUnavailableError`

### Transaction

| Field | Type | Description |
| --- | --- | --- |
| `id` | `ID!` |  |
| `kind` | `TransactionKind!` |  |
| `amount` | `Money!` | Positive is a charge, negative is a credit. |
| `description` | `String!` |  |
| `method` | `String!` |  |
| `createdAt` | `DateTime!` |  |

### TransactionConnection

| Field | Type | Description |
| --- | --- | --- |
| `edges` | `[TransactionEdge!]!` |  |
| `pageInfo` | `PageInfo!` |  |

### TransactionEdge

| Field | Type | Description |
| --- | --- | --- |
| `cursor` | `String!` |  |
| `node` | `Transaction!` |  |

### TransactionKind

- `PLAN_CHARGE`
- `ADD_ON`
- `DEVICE`
- `TOP_UP`
- `VOUCHER`
- `PROMO_CREDIT`
- `REFERRAL_CREDIT`
- `REFUND`
- `ADJUSTMENT`

### UpdateProfileInput

| Field | Type | Description |
| --- | --- | --- |
| `name` | `String` |  |
| `phone` | `String` |  |

### UpgradeDeliveryInput

| Field | Type | Description |
| --- | --- | --- |
| `method` | `DeliveryMethod!` |  |
| `address` | `AddressInput` |  |
| `storeId` | `ID` |  |

### UpgradeEligibility

| Field | Type | Description |
| --- | --- | --- |
| `eligible` | `Boolean!` |  |
| `reason` | `String` |  |
| `subscriptionId` | `ID` |  |
| `currentPlan` | `Plan` |  |
| `devicePaymentsLeft` | `Money!` |  |

### UsageMeter

| Field | Type | Description |
| --- | --- | --- |
| `used` | `Float!` |  |
| `allowance` | `Float` | null means unlimited |
| `unit` | `String!` |  |
| `percentUsed` | `Float` |  |

### UsageSummary

| Field | Type | Description |
| --- | --- | --- |
| `data` | `UsageMeter!` |  |
| `minutes` | `UsageMeter!` |  |
| `texts` | `UsageMeter!` |  |
| `hotspot` | `UsageMeter!` |  |

### UserError

| Field | Type | Description |
| --- | --- | --- |
| `message` | `String!` |  |
| `code` | `String!` |  |

### ValidationError

Implements `UserError`.

| Field | Type | Description |
| --- | --- | --- |
| `message` | `String!` |  |
| `code` | `String!` |  |
| `issues` | `[FieldIssue!]!` |  |

### VerifySignInResult

One of: `AuthPayload` | `InvalidSignInCodeError` | `ValidationError`

### VoucherResult

One of: `Account` | `InvalidCodeError` | `ValidationError`
