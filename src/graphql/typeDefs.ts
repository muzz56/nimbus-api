/**
 * Nimbus API schema. `npm run schema:print` writes it to packages/client/schema.graphql
 * for codegen, and `npm run docs:schema` regenerates docs/SCHEMA.md.
 */
export const typeDefs = /* GraphQL */ `
  """
  Nimbus API: the GraphQL gateway for Nimbus Mobile, a fictional carrier.
  Fictional brand and data.
  """
  schema {
    query: Query
    mutation: Mutation
    subscription: Realtime
  }

  scalar DateTime
  scalar JSON

  # ------------------------------------------------------------------ shared

  "An amount of money in US dollars."
  type Money {
    cents: Int!
    "Dollars as a decimal, e.g. 35.0"
    amount: Float!
    "Display string, e.g. $35.00"
    formatted: String!
    currency: String!
  }

  type PageInfo {
    hasNextPage: Boolean!
    endCursor: String
  }

  # ------------------------------------------------------------------ errors
  # Expected business outcomes are returned in result unions. Every member implements UserError.

  interface UserError {
    message: String!
    code: String!
  }

  type FieldIssue {
    field: String!
    message: String!
  }

  type ValidationError implements UserError {
    message: String!
    code: String!
    issues: [FieldIssue!]!
  }

  type PaymentDeclinedError implements UserError {
    message: String!
    code: String!
    declineCode: String
  }

  type QuoteExpiredError implements UserError {
    message: String!
    code: String!
    quoteId: ID!
    expiredAt: DateTime!
  }

  type NotEligibleError implements UserError {
    message: String!
    code: String!
    reason: String!
  }

  type InvalidCodeError implements UserError {
    message: String!
    code: String!
    codeEntered: String!
  }

  type OutOfStockError implements UserError {
    message: String!
    code: String!
    sku: String!
  }

  type ServiceUnavailableError implements UserError {
    message: String!
    code: String!
    service: String!
    retryAfterSeconds: Int!
  }

  # ------------------------------------------------------------------ catalogue

  type Plan {
    id: ID!
    name: String!
    price: Money!
    "null means unlimited"
    dataGb: Int
    minutes: Int
    texts: Int
    hotspotGb: Int!
    network: String!
    speed: String!
    tagline: String!
    perks: [String!]!
    trialDays: Int
    isTrial: Boolean!
    popular: Boolean!
  }

  enum AddOnKind {
    DATA
    INTL
    ROAM
    HOTSPOT
  }

  type AddOn {
    id: ID!
    name: String!
    price: Money!
    description: String!
    kind: AddOnKind!
    amount: Int!
    unit: String!
  }

  type DeviceColor {
    id: ID!
    name: String!
    hex: String!
    "Ids this finish had before the brand-safe rename (e.g. dusk for midnight). SKUs built from them still work."
    legacyIds: [ID!]!
  }

  "A purchasable variant. Price and stock come from the inventory service."
  type DeviceVariant {
    sku: ID!
    colorId: ID!
    storageGb: Int!
    storageLabel: String!
    price: Money!
    inStock: Boolean!
    stock: Int!
  }

  type Device {
    id: ID!
    name: String!
    maker: String!
    blurb: String!
    specs: [String!]!
    foldable: Boolean!
    colors: [DeviceColor!]!
    variants: [DeviceVariant!]!
    "Lowest variant price"
    fromPrice: Money
  }

  type TradeInModel {
    id: ID!
    name: String!
  }

  enum DeviceCondition {
    GOOD
    CRACKED
    DEAD
  }

  type Store {
    id: ID!
    name: String!
    address: String!
    hours: String!
  }

  type DeviceCompatibility {
    imei: String!
    model: String!
    compatible: Boolean!
    esimCapable: Boolean!
    reason: String
  }

  type DemoUser {
    email: String!
    name: String!
    description: String!
  }

  type CardOption {
    number: String!
    label: String!
  }

  # ------------------------------------------------------------------ identity

  type Customer {
    id: ID!
    email: String!
    name: String!
    phone: String
    isDemo: Boolean!
    createdAt: DateTime!
    account: Account
    paymentMethods: [PaymentMethod!]!
    orders(first: Int = 20, after: String, type: OrderType): OrderConnection!
    portRequests: [PortRequest!]!
    esimProfiles: [EsimProfile!]!
    notifications(unreadOnly: Boolean = false, first: Int = 20): [Notification!]!
    unreadNotificationCount: Int!
    referral: ReferralSummary!
    "The newest open activation quote, for resuming a checkout."
    openQuote: Quote
    demoFaults: [ServiceFault!]!
    "Demo data only: when this account and everything in it is deleted. Each sign-in or refresh pushes it back. Null for real accounts."
    sandboxExpiresAt: DateTime
  }

  type AuthPayload {
    accessToken: String!
    refreshToken: String!
    "When the access token expires. Refresh before this."
    accessTokenExpiresAt: DateTime!
    customer: Customer!
    isNewCustomer: Boolean!
  }

  type SignInCodeSent {
    email: String!
    expiresAt: DateTime!
    "Only present in demo mode: the code that would have been emailed."
    demoCode: String
  }

  type InvalidSignInCodeError implements UserError {
    message: String!
    code: String!
    attemptsLeft: Int!
  }

  union VerifySignInResult = AuthPayload | InvalidSignInCodeError | ValidationError

  # ------------------------------------------------------------------ account

  enum AccountStatus {
    ACTIVE
    SUSPENDED
    PAYMENT_DUE
  }

  type Account {
    id: ID!
    accountNumber: String!
    status: AccountStatus!
    "Positive means money owed; negative means credit on the account."
    balance: Money!
    autopay: Boolean!
    subscriptions: [Subscription!]!
    transactions(first: Int = 20, after: String): TransactionConnection!
    "Promo codes applied to this account with applyAccountPromo, newest first."
    appliedPromos: [AppliedPromo!]!
  }

  type AppliedPromo {
    code: String!
    label: String!
    "Credit added to the balance."
    credit: Money!
    appliedAt: DateTime!
  }

  type DeviceFinancing {
    monthlyPayment: Money!
    monthsLeft: Int!
    "Still to pay: monthlyPayment x monthsLeft."
    remaining: Money!
  }

  "The phone on a line."
  type LineDevice {
    sku: ID!
    device: Device!
    color: DeviceColor
    storageGb: Int!
    storageLabel: String!
    "When it arrived. Null if unknown."
    since: DateTime
    "Null when the phone is paid off or was bought outright."
    financing: DeviceFinancing
  }

  enum SubscriptionStatus {
    PENDING_ACTIVATION
    ACTIVE
    SUSPENDED
    CANCELLED
  }

  type Subscription {
    id: ID!
    phoneNumber: String
    status: SubscriptionStatus!
    plan: Plan!
    pendingPlan: Plan
    simType: SimOption
    cycleStart: DateTime!
    cycleEnd: DateTime!
    daysLeftInCycle: Int!
    activatedAt: DateTime
    usage: UsageSummary!
    usageHistory(days: Int = 30): [DailyUsage!]!
    addOns: [OwnedAddOn!]!
    "The phone on this line, if Nimbus knows it (bought with an activation or an upgrade, or seeded)."
    device: LineDevice
  }

  type UsageMeter {
    used: Float!
    "null means unlimited"
    allowance: Float
    unit: String!
    percentUsed: Float
  }

  type UsageSummary {
    data: UsageMeter!
    minutes: UsageMeter!
    texts: UsageMeter!
    hotspot: UsageMeter!
  }

  type DailyUsage {
    date: String!
    dataGb: Float!
    minutes: Int!
    texts: Int!
  }

  type OwnedAddOn {
    id: ID!
    addOn: AddOn!
    purchasedAt: DateTime!
    expiresAt: DateTime!
    used: Int!
  }

  enum TransactionKind {
    PLAN_CHARGE
    ADD_ON
    DEVICE
    TOP_UP
    VOUCHER
    PROMO_CREDIT
    REFERRAL_CREDIT
    REFUND
    ADJUSTMENT
  }

  type Transaction {
    id: ID!
    kind: TransactionKind!
    "Positive is a charge, negative is a credit."
    amount: Money!
    description: String!
    method: String!
    createdAt: DateTime!
  }

  type TransactionEdge {
    cursor: String!
    node: Transaction!
  }

  type TransactionConnection {
    edges: [TransactionEdge!]!
    pageInfo: PageInfo!
  }

  # ------------------------------------------------------------------ payments

  enum CardBrand {
    VISA
    MASTERCARD
    AMEX
    DISCOVER
  }

  type PaymentMethod {
    id: ID!
    brand: CardBrand!
    last4: String!
    expMonth: Int!
    expYear: Int!
    holderName: String!
    isDefault: Boolean!
    createdAt: DateTime!
  }

  enum PaymentStatus {
    SUCCEEDED
    REFUNDED
    PARTIALLY_REFUNDED
  }

  type Payment {
    id: ID!
    amount: Money!
    refunded: Money!
    status: PaymentStatus!
    description: String!
    paymentMethod: PaymentMethod
    createdAt: DateTime!
  }

  union PaymentMethodResult = PaymentMethod | ValidationError | ServiceUnavailableError
  union PaymentResult = Payment | PaymentDeclinedError | ValidationError | ServiceUnavailableError

  # ------------------------------------------------------------------ SIM, eSIM

  enum SimOption {
    ESIM
    SHIP
    HAVE_SIM
  }

  enum EsimStatus {
    REQUESTED
    DOWNLOADING
    INSTALLED
    FAILED
  }

  type EsimProfile {
    id: ID!
    iccid: String!
    "LPA string to encode as a QR code, or paste into the phone's eSIM settings."
    activationCode: String!
    status: EsimStatus!
    progress: Int!
    failureReason: String
    "True once status is INSTALLED or FAILED: stop polling."
    isTerminal: Boolean!
    orderId: ID
    updatedAt: DateTime!
  }

  union EsimResult = EsimProfile | ServiceUnavailableError | NotEligibleError

  type SimCheck {
    iccid: String!
    valid: Boolean!
    available: Boolean!
    message: String
  }

  # ------------------------------------------------------------------ activation checkout

  enum QuoteStatus {
    OPEN
    SUBMITTED
    EXPIRED
  }

  type Address {
    name: String!
    line1: String!
    line2: String
    city: String!
    state: String!
    zip: String!
  }

  input AddressInput {
    name: String!
    line1: String!
    line2: String
    city: String!
    "Two-letter US state code"
    state: String!
    "5-digit ZIP"
    zip: String!
  }

  type LineItem {
    label: String!
    detail: String
    amount: Money!
    monthly: Boolean!
  }

  type PriceBreakdown {
    lines: [LineItem!]!
    subtotal: Money!
    discount: Money!
    tax: Money!
    dueToday: Money!
    monthly: Money!
    "Voucher value credited to the balance after the order."
    balanceCredit: Money!
  }

  enum CheckoutStep {
    SIGN_IN
    SIM
    SHIPPING
    PAYMENT
    REVIEW
    SUBMITTED
  }

  "A phone bought with an activation."
  type QuoteDevice {
    sku: ID!
    device: Device!
    color: DeviceColor
    storageGb: Int!
    storageLabel: String!
    price: Money!
    "True: 0% APR monthly payments. False: paid in full today."
    financing: Boolean!
    monthlyPayment: Money
    months: Int
  }

  "A resumable activation checkout. It expires after a period of inactivity."
  type Quote {
    id: ID!
    status: QuoteStatus!
    plan: Plan!
    simOption: SimOption
    iccid: String
    "The number chosen from availableNumbers. Null means one is assigned at activation."
    phoneNumber: String
    "A phone bought with the activation. It ships, so the quote needs a shipping address."
    device: QuoteDevice
    shippingAddress: Address
    paymentMethod: PaymentMethod
    promoCode: String
    promoLabel: String
    pricing: PriceBreakdown!
    "The next step the customer has to complete."
    nextStep: CheckoutStep!
    expiresAt: DateTime!
    secondsUntilExpiry: Int!
    order: Order
    createdAt: DateTime!
    updatedAt: DateTime!
  }

  union QuoteResult = Quote | ValidationError | QuoteExpiredError | NotEligibleError | InvalidCodeError

  # ------------------------------------------------------------------ orders

  enum OrderType {
    ACTIVATION
    UPGRADE
    ADD_ON
  }

  enum OrderStatus {
    PLACED
    PROCESSING
    SHIPPED
    READY_FOR_PICKUP
    DELIVERED
    COMPLETED
    FAILED
    CANCELLED
  }

  type OrderEvent {
    status: OrderStatus!
    note: String!
    at: DateTime!
  }

  type Tracking {
    carrier: String
    trackingNumber: String
    status: String!
  }

  enum DeliveryMethod {
    SHIP
    PICKUP
    NONE
  }

  type Delivery {
    method: DeliveryMethod!
    address: Address
    store: Store
  }

  type Order {
    id: ID!
    number: String!
    type: OrderType!
    status: OrderStatus!
    "True once the order can no longer change: stop polling."
    isTerminal: Boolean!
    lines: [LineItem!]!
    dueToday: Money!
    monthly: Money!
    tax: Money!
    discount: Money!
    delivery: Delivery
    tracking: Tracking
    events: [OrderEvent!]!
    esimProfile: EsimProfile
    payment: Payment
    "Free-form details per type, e.g. sku, trade-in, financing for upgrades."
    details: JSON!
    canCancel: Boolean!
    placedAt: DateTime!
    updatedAt: DateTime!
  }

  type OrderEdge {
    cursor: String!
    node: Order!
  }

  type OrderConnection {
    edges: [OrderEdge!]!
    pageInfo: PageInfo!
  }

  union OrderResult =
      Order
    | PaymentDeclinedError
    | QuoteExpiredError
    | ValidationError
    | NotEligibleError
    | OutOfStockError
    | ServiceUnavailableError

  # ------------------------------------------------------------------ upgrades

  type UpgradeEligibility {
    eligible: Boolean!
    reason: String
    subscriptionId: ID
    currentPlan: Plan
    devicePaymentsLeft: Money!
  }

  type TradeInQuote {
    id: ID!
    model: TradeInModel!
    condition: DeviceCondition!
    credit: Money!
    expiresAt: DateTime!
  }

  union TradeInQuoteResult = TradeInQuote | NotEligibleError | ServiceUnavailableError

  type FinancingQuote {
    sku: ID!
    devicePrice: Money!
    downPayment: Money!
    tradeInCredit: Money!
    financedAmount: Money!
    months: Int!
    aprPercent: Float!
    monthlyPayment: Money!
    dueToday: Money!
  }

  # ------------------------------------------------------------------ porting

  enum PortKind {
    MOBILE
    LANDLINE
  }

  enum PortStatus {
    SUBMITTED
    VALIDATING
    APPROVED
    SCHEDULED
    COMPLETED
    REJECTED
  }

  type PortRequest {
    id: ID!
    kind: PortKind!
    phoneNumber: String!
    provider: String!
    holderName: String!
    status: PortStatus!
    rejectionReason: String
    isTerminal: Boolean!
    createdAt: DateTime!
    updatedAt: DateTime!
  }

  type PortEligibility {
    phoneNumber: String!
    eligible: Boolean!
    reason: String
  }

  union PortRequestResult = PortRequest | ValidationError | NotEligibleError | ServiceUnavailableError

  # ------------------------------------------------------------------ promos, referrals, notifications

  type PromoCheck {
    code: String!
    valid: Boolean!
    label: String
    reason: String
  }

  union VoucherResult = Account | InvalidCodeError | ValidationError
  union AccountPromoResult = Account | InvalidCodeError | ValidationError

  enum ReferralStatus {
    INVITED
    JOINED
    REWARDED
  }

  type Referral {
    id: ID!
    email: String!
    status: ReferralStatus!
    createdAt: DateTime!
  }

  type ReferralSummary {
    code: String!
    shareUrl: String!
    invited: Int!
    joined: Int!
    creditEarned: Money!
    referrals: [Referral!]!
  }

  enum NotificationChannel {
    EMAIL
    SMS
    PUSH
    IN_APP
  }

  type Notification {
    id: ID!
    channel: NotificationChannel!
    title: String!
    body: String!
    read: Boolean!
    createdAt: DateTime!
  }

  # ------------------------------------------------------------------ platform and demo

  enum ServiceName {
    PAYMENTS
    ESIM
    PORTING
    INVENTORY
    NOTIFICATIONS
  }

  enum FaultMode {
    NONE
    "Responses take longer than the adapter timeout"
    SLOW
    "The first attempt fails; the retry succeeds"
    FLAKY
    "Every call fails; the circuit breaker opens"
    DOWN
    "Business rejection: decline, failed eSIM, rejected port, out of stock"
    REJECT
  }

  type ServiceFault {
    service: ServiceName!
    mode: FaultMode!
  }

  enum BreakerState {
    CLOSED
    OPEN
    HALF_OPEN
  }

  type ServiceHealth {
    service: ServiceName!
    breaker: BreakerState!
    consecutiveFailures: Int!
    retryAfterSeconds: Int!
    timeoutMs: Int!
    retries: Int!
  }

  type Health {
    ok: Boolean!
    database: Boolean!
    version: String!
    demoMode: Boolean!
    time: DateTime!
    services: [ServiceHealth!]!
  }

  # ------------------------------------------------------------------ inputs

  input StartActivationInput {
    planId: ID!
    promoCode: String
    "Optional: a number from availableNumbers."
    phoneNumber: String
    "Optional: a phone to buy with the line (a DeviceVariant sku)."
    deviceSku: ID
    "With deviceSku: pay over 24 months at 0% APR instead of in full today."
    deviceFinancing: Boolean = false
  }

  input SelectPhoneNumberInput {
    quoteId: ID!
    "A number from availableNumbers, or null to have one assigned."
    phoneNumber: String
  }

  input QuoteDeviceInput {
    quoteId: ID!
    "A DeviceVariant sku, or null to remove the phone."
    sku: ID
    financing: Boolean = false
  }

  input SelectSimInput {
    quoteId: ID!
    option: SimOption!
    "Required when option is HAVE_SIM: the 19 or 20 digits printed on the SIM card."
    iccid: String
  }

  input ShippingInput {
    quoteId: ID!
    address: AddressInput!
  }

  input QuotePromoInput {
    quoteId: ID!
    code: String!
  }

  input QuotePaymentInput {
    quoteId: ID!
    paymentMethodId: ID!
  }

  input SubmitActivationInput {
    quoteId: ID!
    "Client-generated UUID. Retrying with the same key never places or charges twice."
    idempotencyKey: String!
  }

  "Publicly documented processor test card numbers only, e.g. 4242 4242 4242 4242."
  input TestCardInput {
    number: String!
    expMonth: Int!
    expYear: Int!
    cvc: String!
    holderName: String!
  }

  input AddPaymentMethodInput {
    "A token from POST /api/mock/payments/v1/tokens (preferred: the card never touches the gateway)."
    token: String
    "Or a test card for the gateway to tokenize on your behalf."
    card: TestCardInput
    makeDefault: Boolean = true
  }

  input TradeInInput {
    modelId: ID!
    condition: DeviceCondition!
  }

  input FinancingInput {
    sku: ID!
    downPaymentCents: Int = 0
    tradeInQuoteId: ID
  }

  input UpgradeDeliveryInput {
    method: DeliveryMethod!
    address: AddressInput
    storeId: ID
  }

  input PlaceUpgradeOrderInput {
    sku: ID!
    financing: Boolean!
    downPaymentCents: Int = 0
    tradeInQuoteId: ID
    protection: Boolean = false
    "Optionally switch plans with the new phone."
    planId: ID
    delivery: UpgradeDeliveryInput!
    paymentMethodId: ID!
    idempotencyKey: String!
  }

  input SubmitPortRequestInput {
    kind: PortKind!
    phoneNumber: String!
    provider: String!
    accountNumber: String!
    "Transfer PIN from the current provider. Sent to the porting service and never stored."
    pin: String!
    holderName: String!
    "Optional: the line that should take this number once the transfer completes."
    subscriptionId: ID
    idempotencyKey: String!
  }

  enum PayWith {
    BALANCE
    CARD
  }

  input PurchaseAddOnInput {
    subscriptionId: ID!
    addOnId: ID!
    payWith: PayWith = CARD
    idempotencyKey: String!
  }

  input AddFundsInput {
    amountCents: Int!
    paymentMethodId: ID!
    idempotencyKey: String!
  }

  enum PlanChangeTiming {
    NOW
    NEXT_CYCLE
  }

  input ChangePlanInput {
    subscriptionId: ID!
    planId: ID!
    timing: PlanChangeTiming = NEXT_CYCLE
  }

  input UpdateProfileInput {
    name: String
    phone: String
  }

  # ------------------------------------------------------------------ root types

  type Query {
    "Gateway, database and circuit-breaker status."
    health: Health!

    "Monthly plans and the free trial, in display order."
    plans: [Plan!]!
    "One plan by id, e.g. breeze."
    plan(id: ID!): Plan
    "Add-ons a line can buy for the current cycle."
    addOns: [AddOn!]!
    "Phone catalogue. Variant price and stock come from the inventory service in one batched call."
    devices(maker: String): [Device!]!
    "One phone by id."
    device(id: ID!): Device
    "Phones accepted for trade-in."
    tradeInModels: [TradeInModel!]!
    "Stores for in-store pickup."
    stores: [Store!]!
    "Fictional mobile carriers a number can be transferred from."
    mobileProviders: [String!]!
    "Fictional landline providers a number can be transferred from."
    landlineProviders: [String!]!
    "Demo mode only: seeded accounts you can sign in as."
    demoUsers: [DemoUser!]!
    "Test card numbers accepted by the mock payments service."
    testCards: [CardOption!]!
    "Bring-your-own-phone check by IMEI (15 digits)."
    checkDevice(imei: String!): DeviceCompatibility!
    "Validates a SIM number (ICCID) and whether it is free to use."
    checkSim(iccid: String!): SimCheck!
    "Checks a promo code, optionally against a quote's plan and SIM choice."
    checkPromo(code: String!, quoteId: ID): PromoCheck!
    "Up to four free numbers in an area code (from other area codes if it is full). Pass one to startActivation or selectPhoneNumber."
    availableNumbers(areaCode: String!): [String!]!
    "Demo: SIM card numbers (ICCIDs) from the warehouse pool that are free to use with HAVE_SIM right now."
    demoSims(first: Int = 5): [String!]!
    "Whether a number can be transferred to Nimbus."
    portEligibility(phoneNumber: String!, kind: PortKind = MOBILE): PortEligibility!

    "The signed-in customer, or null."
    me: Customer
    "A quote by id. Anonymous quotes can be read by anyone with the id until a customer claims them."
    quote(id: ID!): Quote
    "One of your orders. Syncs status from the downstream services. Null for anyone else's order."
    order(id: ID!): Order
    "One of your eSIM profiles, with the latest download status."
    esimProfile(id: ID!): EsimProfile
    "One of your number transfers, with the latest status."
    portRequest(id: ID!): PortRequest
    "Whether you can upgrade your phone now, and why not."
    upgradeEligibility: UpgradeEligibility!
    "A signed trade-in quote, valid for 30 minutes."
    tradeInQuote(input: TradeInInput!): TradeInQuoteResult!
    "24-month 0% APR financing for a variant, after down payment and trade-in."
    financingQuote(input: FinancingInput!): FinancingQuote!
    "Circuit-breaker state per downstream service, as seen by your requests."
    serviceHealth: [ServiceHealth!]!
  }

  type Mutation {
    # --- auth
    "Starts email sign-in. In demo mode the response includes the code."
    requestSignInCode(email: String!): SignInCodeSent!
    "Verifies the code. Creates the customer on first sign-in."
    verifySignInCode(email: String!, code: String!, name: String): VerifySignInResult!
    "Rotates the refresh token. Reusing an old refresh token revokes the whole session."
    refreshSession(refreshToken: String!): AuthPayload!
    "Revokes the session the refresh token belongs to."
    signOut(refreshToken: String!): Boolean!

    # --- activation checkout
    "Starts an activation checkout for a plan. Works before sign-in; the quote is claimed on first signed-in use."
    startActivation(input: StartActivationInput!): QuoteResult!
    "Chooses eSIM, a shipped SIM card, or a SIM the customer already has."
    selectSim(input: SelectSimInput!): QuoteResult!
    "Sets the delivery address for a shipped SIM."
    setShippingAddress(input: ShippingInput!): QuoteResult!
    "Applies a checkout promo; returns InvalidCodeError with the reason if it does not apply."
    applyPromoCode(input: QuotePromoInput!): QuoteResult!
    "Removes the promo from a quote."
    removePromoCode(quoteId: ID!): QuoteResult!
    "Chooses which saved card pays for the activation and future renewals."
    setQuotePaymentMethod(input: QuotePaymentInput!): QuoteResult!
    "Chooses a number from availableNumbers for the new line, or clears the choice."
    selectPhoneNumber(input: SelectPhoneNumberInput!): QuoteResult!
    "Adds a phone to the activation (paid today or financed), or removes it."
    setQuoteDevice(input: QuoteDeviceInput!): QuoteResult!
    "Extends an expired or expiring quote and re-prices it."
    renewQuote(quoteId: ID!): QuoteResult!
    "Charges the card and places the activation order. Safe to retry with the same idempotency key."
    submitActivation(input: SubmitActivationInput!): OrderResult!
    "Requests a fresh eSIM profile for an activation order whose download failed."
    retryEsimInstall(orderId: ID!): EsimResult!

    # --- payments
    "Saves a card from a token, or tokenizes a test card through the payments service."
    addPaymentMethod(input: AddPaymentMethodInput!): PaymentMethodResult!
    "Makes a saved card the default."
    setDefaultPaymentMethod(id: ID!): PaymentMethod!
    "Deletes a saved card."
    removePaymentMethod(id: ID!): Boolean!

    # --- upgrades and orders
    "Reserves stock, charges what is due today and places a phone order for shipping or pickup."
    placeUpgradeOrder(input: PlaceUpgradeOrderInput!): OrderResult!
    "Cancels an order that has not shipped and refunds its payment."
    cancelOrder(orderId: ID!): Order!

    # --- porting
    "Starts transferring a number in from another provider."
    submitPortRequest(input: SubmitPortRequestInput!): PortRequestResult!

    # --- account management
    "Buys an add-on for this cycle with the account balance or the default card."
    purchaseAddOn(input: PurchaseAddOnInput!): OrderResult!
    "Turns auto-pay on (requires a card) or off."
    setAutopay(enabled: Boolean!, paymentMethodId: ID): Account!
    "Charges a card and credits the balance. Clears a payment-due status once the balance is paid."
    addFunds(input: AddFundsInput!): PaymentResult!
    "Redeems a voucher onto the balance. Demo codes (GIFT10, GIFT25, ...) work once per customer."
    redeemVoucher(code: String!): VoucherResult!
    "Applies a promo code to the account as balance credit, once per code: CLOUD9 ($9), SKYHIGH (20% of the plan), or a checkout code like WELCOME10."
    applyAccountPromo(code: String!): AccountPromoResult!
    "Switches plan now (difference charged to the balance) or at the next cycle."
    changePlan(input: ChangePlanInput!): Subscription!
    "Cancels a plan change scheduled for the next cycle."
    cancelPendingPlanChange(subscriptionId: ID!): Subscription!
    "Invites a friend. You earn $25 credit when they sign up."
    inviteFriend(email: String!): Referral!
    "Marks notifications read (all of them when ids is omitted). Returns how many changed."
    markNotificationsRead(ids: [ID!]): Int!
    "Updates your name or contact phone."
    updateProfile(input: UpdateProfileInput!): Customer!

    # --- demo
    "Restores the signed-in customer's data to its seeded state (a demo sandbox gets its fixture back)."
    resetDemoData: Customer!
    "Demo: make a mock downstream service misbehave for your requests only."
    setServiceFault(service: ServiceName!, mode: FaultMode!): [ServiceFault!]!
  }

  """
  Live status over Server-Sent Events (GraphQL over SSE). Each stream emits the current
  state first, then every change, and completes at a terminal state or after about 110 s
  (long enough for a shipped or picked-up order in the demo). If a stream completes and the
  last value has isTerminal false, subscribe again. Clients that cannot hold a connection
  should poll the matching query instead.
  (Named Realtime because Subscription is the mobile line type.)
  """
  type Realtime {
    "Status of one of your orders."
    orderUpdated(orderId: ID!): Order!
    "Download status of one of your eSIM profiles."
    esimProfileUpdated(profileId: ID!): EsimProfile!
    "Status of one of your number transfers."
    portRequestUpdated(portRequestId: ID!): PortRequest!
  }
`;
