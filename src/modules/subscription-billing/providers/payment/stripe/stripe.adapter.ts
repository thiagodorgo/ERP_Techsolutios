import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import {
  BillingHttpError,
  ProviderNotConfiguredError,
  ProviderRateLimitedError,
  ProviderUnavailableError,
  ProviderValidationError,
} from "../../http/billing-errors.js";
import type { BillingHttpClient, BillingHttpRequest, BillingHttpResponse } from "../../http/billing-http.client.js";
import { AmbiguousChargeReferenceError, CheckoutWindowTooShortError, SplitCapabilityError } from "../payment-errors.js";
import type {
  ChargeLookup,
  ChargeResult,
  ChargeStatus,
  ConnectionTestResult,
  CreateChargeInput,
  CustomerProfile,
  ExternalChargeCandidate,
  PaymentMethod,
  PaymentProviderPort,
  PatioChargeLookupContext,
  PatioEventPage,
  PatioEventSearch,
  PatioEventTarget,
  PatioNoticeBinding,
  PatioPaymentObservation,
  PatioProviderEvent,
  ProviderDescription,
  ProviderDisputeMovement,
  ProviderRefundFact,
  RegisterWebhookInput,
  RegisterWebhookResult,
  VerifyWebhookInput,
  VerifyWebhookResult,
} from "../payment-provider.port.js";
import type {
  CreateSplitChargeInput,
  RecoveryPart,
  RefundSplitInput,
  SplitCapabilities,
  SplitChargeResult,
  SplitPaymentProviderPort,
  TransferBetweenRecipientsInput,
  TransferResult,
} from "../split-payment-provider.port.js";
import { stripeStatusToOurs } from "./stripe.state-map.js";

export type StripeSecretKind = "api_token" | "webhook_secret";
export type StripeSecretReader = (kind: StripeSecretKind) => Promise<string | null>;

type StripeBalanceTransaction = {
  readonly id?: string;
  readonly source?: string;
  readonly fee?: number;
  readonly currency?: string;
  readonly amount?: number;
  readonly created?: number;
};

type StripeCharge = {
  readonly id?: string;
  readonly payment_intent?: string;
  readonly currency?: string;
  readonly amount_captured?: number;
  readonly amount_refunded?: number;
  readonly captured?: boolean;
  readonly paid?: boolean;
  readonly disputed?: boolean;
  readonly created?: number;
  readonly metadata?: Readonly<Record<string, string>>;
  readonly payment_method_details?: {
    readonly type?: string;
    readonly card?: { readonly multicapture?: { readonly status?: string } };
  };
  /** Nulo enquanto a captura assíncrona ainda não gerou a movimentação de saldo. */
  readonly balance_transaction?: string | StripeBalanceTransaction | null;
};

type StripeIntent = {
  readonly id: string;
  readonly status?: string;
  readonly amount?: number;
  readonly amount_received?: number;
  readonly currency?: string;
  readonly created?: number;
  readonly customer?: string;
  readonly metadata?: Readonly<Record<string, string>>;
  /** Nulo até a primeira tentativa de confirmação; id quando não expandido. */
  readonly latest_charge?: string | StripeCharge | null;
};

type StripeRefund = {
  readonly id?: string;
  readonly payment_intent?: string;
  readonly charge?: string;
  readonly currency?: string;
  readonly amount?: number;
  readonly status?: string;
  readonly balance_transaction?: string | StripeBalanceTransaction | null;
};

type StripeDispute = {
  readonly id?: string;
  readonly created?: number;
  readonly payment_intent?: string;
  readonly charge?: string;
  readonly currency?: string;
  readonly amount?: number;
  readonly status?: string;
  readonly balance_transactions?: readonly (string | StripeBalanceTransaction)[];
};

type StripeEvent = {
  readonly id?: string;
  readonly type?: string;
  readonly created?: number;
  readonly account?: string;
  readonly livemode?: boolean;
  readonly data?: {
    readonly object?: Partial<StripeIntent> & StripeCharge & Pick<StripeDispute, "charge">;
    readonly previous_attributes?: { readonly amount_captured?: number };
  };
};

const PATIO_EVENT_TYPES: ReadonlySet<string> = new Set([
  "payment_intent.succeeded", "charge.succeeded", "charge.captured", "charge.updated", "charge.refunded",
  "charge.dispute.created", "charge.dispute.closed", "charge.dispute.updated",
  "charge.dispute.funds_withdrawn", "charge.dispute.funds_reinstated",
]);

type CheckoutSession = {
  id: string;
  url?: string | null;
  status?: string;
  payment_status?: string;
  amount_total?: number;
  currency?: string;
  created?: number;
  metadata?: Record<string, string>;
  customer?: string | null;
  client_reference_id?: string | null;
  payment_intent?: string | StripeIntent | null;
};

function checkoutStatus(session: CheckoutSession): ChargeStatus {
  if (session.status === "expired") return "cancelled";
  if (session.status === "open") return "pending";
  const intent = session.payment_intent;
  if (session.status !== "complete" || typeof intent !== "object" || intent === null) return "unknown";
  if (intent.status !== "succeeded") return stripeStatusToOurs(intent.status ?? "");
  if (session.payment_status !== "paid" || !isPositiveCents(session.amount_total) ||
      session.currency !== "brl" || intent.currency !== "brl" ||
      intent.amount !== session.amount_total || intent.amount_received !== session.amount_total ||
      !session.metadata?.external_reference ||
      intent.metadata?.external_reference !== session.metadata.external_reference) {
    throw new ProviderValidationError("Checkout payment mismatch.");
  }
  return "paid";
}

type StripeList = { readonly data?: readonly StripeIntent[]; readonly has_more?: boolean };

function isResourceId(value: unknown, prefix: string): value is string {
  return typeof value === "string" && value.startsWith(prefix) &&
    /^[a-zA-Z0-9_-]+$/.test(value.slice(prefix.length));
}

/** O provedor respondeu tudo, e a cobrança não é do pátio. */
class PatioReferenceAbsentError extends ProviderValidationError {}

function isDisputeEvent(event: StripeEvent): boolean {
  return event.type === "charge.dispute.created" || event.type === "charge.dispute.closed" ||
    event.type === "charge.dispute.updated" || event.type === "charge.dispute.funds_withdrawn" ||
    event.type === "charge.dispute.funds_reinstated";
}

function isPatioAdjustmentEvent(event: StripeEvent): boolean {
  return event.type === "charge.refunded" || isDisputeEvent(event);
}

function captureMovementIdFromEvent(event: StripeEvent): string | undefined {
  if (event.type === "payment_intent.succeeded") return undefined;
  const movement = event.data?.object?.balance_transaction;
  return typeof movement === "string" ? movement : movement?.id;
}

function timestampOf(seconds: unknown): string | undefined {
  if (!isPositiveCents(seconds)) return undefined;
  const instant = new Date(seconds * 1000);
  return Number.isFinite(instant.getTime()) ? instant.toISOString() : undefined;
}

function isPositiveCents(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

/** Tarifa em centavos de BRL. Desconhecida, inválida ou em outra moeda é ausente, nunca zero. */
function feeCentsOf(transaction: StripeBalanceTransaction): number | undefined {
  if (transaction.currency !== undefined && transaction.currency !== "brl") return undefined;
  const fee = transaction.fee;
  return fee !== undefined && Number.isSafeInteger(fee) && fee >= 0 ? fee : undefined;
}

function pathId(id: string): string {
  if (!id || id.includes("/") || id.includes("..") || id.includes("?")) {
    throw new ProviderValidationError("Invalid provider resource id.");
  }
  return encodeURIComponent(id);
}

function headerOf(headers: VerifyWebhookInput["headers"], name: string): string | undefined {
  const value = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function safeEqualHex(left: string, right: string): boolean {
  if (!/^[a-f0-9]+$/i.test(left) || !/^[a-f0-9]+$/i.test(right) || left.length !== right.length) return false;
  const a = Buffer.from(left, "hex");
  const b = Buffer.from(right, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

const CHECKOUT_MIN_MS = 30 * 60 * 1000;
const CHECKOUT_MAX_MS = 24 * 60 * 60 * 1000;

export class StripePaymentAdapter implements PaymentProviderPort, SplitPaymentProviderPort {
  constructor(
    private readonly client: BillingHttpClient,
    private readonly readSecret: StripeSecretReader,
    private readonly clock: () => Date = () => new Date(),
    private readonly returnUrl = process.env.STRIPE_CHECKOUT_RETURN_URL,
    private readonly expectedWebhookLivemode?: boolean,
  ) {}

  async ensureCustomer(profile: CustomerProfile): Promise<{ readonly customerId: string }> {
    const customer = await this.call<{ readonly id: string }>({
      op: "ensureCustomer.create",
      method: "POST",
      path: "/customers",
      headers: {
        ...(await this.authHeaders()),
        ...(profile.idempotencyKey ? { "Idempotency-Key": "customer:" + profile.idempotencyKey } : {}),
      },
      formBody: {
        name: profile.name,
        "metadata[document_reference]": profile.document,
        ...(profile.email ? { email: profile.email } : {}),
        ...(profile.phone ? { phone: profile.phone } : {}),
      },
    });
    return { customerId: customer.id };
  }

  async createCharge(input: CreateChargeInput): Promise<ChargeResult> {
    if (!this.supportedMethods().includes(input.method)) {
      throw new ProviderValidationError("Payment method is not available.");
    }
    if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) {
      throw new ProviderValidationError("Invalid charge amount.");
    }
    const returnUrl = this.returnUrl && URL.canParse(this.returnUrl) ? new URL(this.returnUrl) : undefined;
    if (!returnUrl || returnUrl.protocol !== "https:" || returnUrl.username || returnUrl.password) {
      throw new ProviderNotConfiguredError("Checkout requires an HTTPS return URL.");
    }
    const reference = input.reconciliationReference ?? input.externalReference;
    // Depois de uma queda, a listagem encontra a mesma Session mesmo se a chave já foi removida pelo Stripe.
    if (input.recoverFromReference) {
      const candidates = await this.listChargesByExternalReference(input.externalReference);
      if (candidates.length > 1) throw new AmbiguousChargeReferenceError();
      if (candidates[0]) {
        if (!candidates[0].chargeId.startsWith("cs_")) throw new ProviderValidationError("Existing legacy payment.");
        const existing = await this.session(candidates[0].chargeId);
        return this.checkoutResult(existing, input, reference);
      }
    }
    const expiresAt = input.expiresAt && this.checkoutExpiry(input.expiresAt);
    const session = await this.call<CheckoutSession>({
      op: "createCharge",
      method: "POST",
      path: "/checkout/sessions",
      headers: {
        ...(await this.authHeaders()),
        "Idempotency-Key": input.idempotencyKey ?? input.externalReference,
      },
      formBody: {
        mode: "payment",
        success_url: returnUrl.href,
        cancel_url: returnUrl.href,
        "adaptive_pricing[enabled]": "false",
        "line_items[0][price_data][unit_amount]": String(input.amountCents),
        "line_items[0][price_data][currency]": "brl",
        "line_items[0][price_data][product_data][name]": "Pagamento",
        "line_items[0][quantity]": "1",
        customer: input.customerId,
        ...(input.reconciliationReference ? { client_reference_id: input.reconciliationReference } : {}),
        ...(expiresAt === undefined ? {} : { expires_at: String(expiresAt) }),
        "metadata[external_reference]": reference,
        ...(input.reconciliationReference ? { "metadata[ledger_reference]": input.externalReference } : {}),
        "payment_intent_data[metadata][external_reference]": reference,
        "payment_method_types[0]": input.method === "credit_card" ? "card" : input.method,
        ...(input.method === "credit_card" && input.reconciliationReference?.startsWith("patio:")
          ? { "payment_method_options[card][installments][enabled]": "false" } : {}),
      },
      cardTimeout: input.method === "credit_card",
    });
    return this.checkoutResult(session, input, reference);
  }

  // O Stripe aceita de 30 minutos a 24 horas. O valor nasce do vencimento gravado, para a repetição mandar o mesmo.
  private checkoutExpiry(expiresAt: Date): number {
    const now = this.clock().getTime();
    const seconds = Math.floor(Math.min(expiresAt.getTime(), now + CHECKOUT_MAX_MS) / 1000);
    if (!(seconds * 1000 >= now + CHECKOUT_MIN_MS)) throw new CheckoutWindowTooShortError();
    return seconds;
  }

  private checkoutResult(session: CheckoutSession, input: CreateChargeInput, reference: string): ChargeResult {
    if (!session.id?.startsWith("cs_") || session.amount_total !== input.amountCents || session.currency !== "brl" ||
        session.metadata?.external_reference !== reference ||
        (input.reconciliationReference && (session.metadata?.ledger_reference !== input.externalReference ||
          (session.client_reference_id != null && session.client_reference_id !== input.reconciliationReference)))) {
      throw new ProviderUnavailableError("Invalid Checkout Session.");
    }
    const status = checkoutStatus(session);
    if (status === "unknown") throw new ProviderUnavailableError("Unconfirmed Checkout status.");
    // Checkout cria o PaymentIntent mais tarde. A Session é a identidade estável da cobrança no ERP.
    if (session.status !== "open") return { chargeId: session.id, status };
    if (!session.url?.startsWith("https://checkout.stripe.com/")) throw new ProviderUnavailableError("Missing Checkout URL.");
    return { chargeId: session.id, status, payUrl: session.url };
  }

  private async session(id: string): Promise<CheckoutSession> {
    const session = await this.call<CheckoutSession>({
      op: "getSession", method: "GET",
      path: `/checkout/sessions/${pathId(id)}?expand[]=payment_intent.latest_charge.balance_transaction`,
      headers: await this.authHeaders(),
    });
    if (session.id !== id) throw new ProviderValidationError("Unexpected Checkout Session.");
    return session;
  }

  async listPatioEvents(input: PatioEventSearch): Promise<PatioEventPage> {
    // Stripe timestamps têm resolução de segundos. Inclua o segundo em que a cobrança nasceu.
    const from = Math.floor(+input.from / 1000);
    const through = Math.floor(+input.through / 1000);
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(through) || from <= 0 || input.from > input.through ||
        through > Math.floor(+this.clock() / 1000) ||
        (input.cursor !== undefined && !isResourceId(input.cursor, "evt_"))) {
      throw new ProviderValidationError("Invalid Stripe event scan window.");
    }
    const headers = await this.authHeaders();
    const { intent } = await this.resolvePatioEventTarget(input, headers);
    const params = new URLSearchParams({ limit: "100", "created[gte]": String(from), "created[lte]": String(through) });
    for (const kind of PATIO_EVENT_TYPES) params.append("types[]", kind);
    if (input.cursor) params.set("starting_after", input.cursor);
    const page = await this.call<{ data?: StripeEvent[]; has_more?: boolean }>({
      op: "listPatioEvents", method: "GET", path: `/events?${params}`, headers,
    });
    if (!Array.isArray(page?.data) || page.data.length > 100 || typeof page.has_more !== "boolean" ||
        (page.has_more && !page.data.length)) {
      throw new ProviderValidationError("Incomplete Stripe event page.");
    }
    const seen = new Set(input.cursor ? [input.cursor] : []);
    const events: PatioProviderEvent[] = [];
    for (const event of page.data) {
      if (!isResourceId(event?.id, "evt_") || !isPositiveCents(event.created) ||
          event.created < from || event.created > through || seen.has(event.id)) {
        throw new ProviderValidationError("Invalid event in Stripe page.");
      }
      seen.add(event.id);
      const candidate = this.patioEventCandidate(event, input, intent.id);
      if (candidate) events.push(candidate);
    }
    return { events, ...(page.has_more ? { nextCursor: page.data.at(-1)!.id! } : {}) };
  }

  async readPatioEvent(target: PatioEventTarget, eventId: string): Promise<PatioProviderEvent | null> {
    const snapshot = await this.readPatioEventSnapshot(target, eventId);
    if (!snapshot) return null;
    const { candidate, event, headers, intent } = snapshot;
    if (isPatioAdjustmentEvent(event)) {
      const binding = await this.lookupAdjustmentBinding(event, headers, intent);
      return binding.charge.id === candidate.providerChargeId && binding.reference === target.externalReference ? candidate : null;
    }
    const charge = await this.readStripeCharge(candidate.providerChargeId, headers);
    if (charge.payment_intent !== intent.id || charge.currency !== intent.currency || !this.captureEvidence(event, target, intent, charge)) {
      return null;
    }
    return candidate;
  }

  async observePatioPayment(target: PatioEventTarget, eventId?: string): Promise<PatioPaymentObservation> {
    const pending = { status: "pending" } as const;
    if (!isResourceId(eventId, "evt_")) return pending;
    const snapshot = await this.readPatioEventSnapshot(target, eventId);
    if (!snapshot || isPatioAdjustmentEvent(snapshot.event)) return pending;
    const { candidate, event, headers, intent, session } = snapshot;
    let charge: ChargeLookup;
    try {
      charge = await this.lookupPatioChargeFromEvent(target.resourceId, target, headers, intent, event, session);
    } catch (error) {
      if (error instanceof ProviderValidationError) return pending;
      throw error;
    }
    if (charge.raw.adjustmentPending === true) return pending;
    if (charge.status !== "paid" || !isPositiveCents(charge.paidCents) || charge.paidAt !== candidate.occurredAt) return pending;
    return { status: "confirmed", event: candidate, charge };
  }

  private async readPatioEventSnapshot(target: PatioEventTarget, eventId: string) {
    if (!isResourceId(eventId, "evt_")) throw new ProviderValidationError("Invalid Stripe event identity.");
    const headers = await this.authHeaders();
    const { intent, session } = await this.resolvePatioEventTarget(target, headers);
    const response = await this.client.request({
      op: "readPatioEvent", method: "GET", path: `/events/${pathId(eventId)}`, headers,
    });
    if (response.status === 404) return null;
    if (response.status === 429) throw new ProviderRateLimitedError(response.retryAfterMs ?? 0);
    if (response.status === 401 || response.status === 403) throw new ProviderNotConfiguredError("Stripe rejected the configured credential.");
    if (response.status < 200 || response.status >= 300) throw new ProviderUnavailableError("Stripe event could not be retrieved.");
    const event = await response.json<StripeEvent>();
    if (event?.id !== eventId) throw new ProviderValidationError("Unexpected Stripe event identity.");

    const candidate = this.patioEventCandidate(event, target, intent.id);
    return candidate ? { candidate, event, headers, intent, session } : null;
  }

  private async resolvePatioEventTarget(target: PatioEventTarget, headers: Readonly<Record<string, string>>) {
    if (!/^patio:[A-Za-z0-9_-]+$/.test(target.externalReference) ||
        (target.providerChargeId !== undefined && !isResourceId(target.providerChargeId, "ch_")) ||
        (target.providerIntentId !== undefined && !isResourceId(target.providerIntentId, "pi_"))) {
      throw new ProviderValidationError("Invalid Stripe patio event target.");
    }
    const session = isResourceId(target.resourceId, "cs_") ? await this.call<CheckoutSession>({
      op: "readPatioEventSession", method: "GET", path: `/checkout/sessions/${pathId(target.resourceId)}`, headers,
    }) : undefined;
    const intentId = session ? session.payment_intent : target.resourceId;
    if (!isResourceId(intentId, "pi_") ||
        (target.providerIntentId !== undefined && target.providerIntentId !== intentId) ||
        (session && (session.id !== target.resourceId || session.currency !== "brl" ||
          session.metadata?.external_reference !== target.externalReference))) {
      throw new ProviderValidationError("Unexpected Stripe patio session binding.");
    }

    const intent = await this.call<StripeIntent>({
      op: "readPatioEventIntent", method: "GET", path: `/payment_intents/${pathId(intentId)}`, headers,
    });
    const reference = intent?.metadata?.external_reference;
    if (intent?.id !== intentId || intent.currency !== "brl" || (session && session.amount_total !== intent.amount) ||
        (reference !== target.externalReference && (!session || reference !== undefined))) {
      throw new ProviderValidationError("Unexpected Stripe patio PaymentIntent binding.");
    }
    return { intent, session };
  }

  private patioEventCandidate(event: StripeEvent, target: PatioEventTarget, intentId: string): PatioProviderEvent | null {
    const occurredAt = timestampOf(event.created);
    const object = event.data?.object;
    const live = this.expectedWebhookLivemode ?? this.client.environment === "production";
    if (!isResourceId(event.id, "evt_") || !occurredAt || !event.type || !PATIO_EVENT_TYPES.has(event.type) ||
        event.account !== undefined || event.livemode !== live || !object) return null;
    const adjustment = isPatioAdjustmentEvent(event);
    const chargeId = adjustment
      ? isDisputeEvent(event) ? object.charge : object.id
      : this.captureEventChargeId(event, intentId);
    if (!isResourceId(chargeId, "ch_") || (target.providerChargeId !== undefined && chargeId !== target.providerChargeId)) return null;
    if (adjustment && object.payment_intent !== intentId &&
        (object.payment_intent != null || target.providerChargeId !== chargeId)) return null;
    if (event.type === "charge.updated") {
      const before = event.data?.previous_attributes?.amount_captured;
      if (!isPositiveCents(before) || !isPositiveCents(object.amount_captured) || before >= object.amount_captured) return null;
    }
    return {
      eventId: event.id, kind: event.type, occurredAt, externalReference: target.externalReference,
      chargeId: target.resourceId, providerIntentId: intentId, providerChargeId: chargeId,
    };
  }

  async getCharge(chargeId: string, patio?: PatioChargeLookupContext): Promise<ChargeLookup> {
    if (patio) return this.lookupPatioCharge(chargeId, patio);
    if (chargeId.startsWith("cs_")) {
      const session = await this.session(chargeId);
      const status = checkoutStatus(session);
      const raw = { id: chargeId, status, externalReference: session.metadata?.external_reference, customer: session.customer };
      if (status !== "paid" || typeof session.payment_intent !== "object" || session.payment_intent === null) {
        return { status, raw };
      }
      return this.lookupIntent(session.payment_intent, raw);
    }
    const intent = await this.call<StripeIntent>({
      op: "getCharge",
      method: "GET",
      path: `/payment_intents/${pathId(chargeId)}?expand[]=latest_charge.balance_transaction`,
      headers: await this.authHeaders(),
    });
    return this.lookupIntent(intent, { id: intent.id, status: intent.status ?? "unknown" });
  }

  private async lookupPatioCharge(resourceId: string, patio: PatioChargeLookupContext): Promise<ChargeLookup> {
    const pending: ChargeLookup = { status: "pending", raw: {} };
    const session = resourceId.startsWith("cs_") ? await this.session(resourceId) : undefined;
    const providerIntentId = session
      ? typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id
      : resourceId;
    if (!isResourceId(providerIntentId, "pi_") || !patio.externalReference.startsWith("patio:") ||
        (session && (session.currency !== "brl" || session.metadata?.external_reference !== patio.externalReference))) return pending;

    const headers = await this.authHeaders();
    const intent = await this.call<StripeIntent>({
      op: "getCharge", method: "GET",
      path: `/payment_intents/${pathId(providerIntentId)}?expand[]=latest_charge.balance_transaction`,
      headers,
    });
    if (intent.id !== providerIntentId || intent.currency !== "brl" ||
        (session && session.amount_total !== intent.amount)) return pending;

    const event = await this.lookupPatioEvent(patio.externalEventId, headers);
    if (!event) return pending;
    return this.lookupPatioChargeFromEvent(resourceId, patio, headers, intent, event, session);
  }

  private async lookupPatioChargeFromEvent(
    resourceId: string, patio: PatioChargeLookupContext, headers: Readonly<Record<string, string>>,
    intent: StripeIntent, event: StripeEvent, session?: CheckoutSession,
  ): Promise<ChargeLookup> {
    const pending: ChargeLookup = { status: "pending", raw: {} };
    const providerIntentId = intent.id;
    const adjustmentEvent = isPatioAdjustmentEvent(event);
    const binding = adjustmentEvent ? await this.lookupAdjustmentBinding(event, headers, intent) : undefined;
    const checkout = binding?.session ?? session ?? (intent.metadata?.external_reference
      ? undefined : await this.lookupPatioSession(intent, headers));
    const reference = binding?.reference ?? intent.metadata?.external_reference ?? checkout?.metadata?.external_reference;
    if (reference !== patio.externalReference) return pending;

    const raw = {
      id: resourceId, externalReference: reference, providerIntentId,
      ...(checkout ? { providerSessionId: checkout.id } : {}),
      ledgerReference: checkout?.metadata?.ledger_reference ?? intent.metadata?.ledger_reference,
    };
    if (intent.amount_received === 0 && !binding) return { status: "pending", paidCents: 0, raw };

    const latest = intent.latest_charge;
    const latestId = typeof latest === "string" ? latest : latest?.id;
    const eventChargeId = this.captureEventChargeId(event, intent.id);
    if (!binding && !eventChargeId) return pending;
    const charge = binding?.charge ?? (eventChargeId && eventChargeId !== latestId
      ? await this.readStripeCharge(eventChargeId, headers)
      : typeof latest === "string" ? await this.readStripeCharge(latest, headers) : latest);
    if (!isPositiveCents(intent.amount_received) || !charge || !isResourceId(charge.id, "ch_") ||
        charge.payment_intent !== providerIntentId || charge.currency !== intent.currency ||
        charge.captured !== true || charge.paid !== true || !isPositiveCents(charge.amount_captured) ||
        charge.amount_captured > intent.amount_received ||
        (!binding && charge.id === latestId && charge.amount_captured !== intent.amount_received) ||
        charge.payment_method_details?.card?.multicapture?.status === "available") return pending;

    const { amount_refunded: refundedCents, disputed } = charge;
    if (refundedCents === undefined || !Number.isSafeInteger(refundedCents) || refundedCents < 0 ||
        refundedCents > charge.amount_captured || typeof disputed !== "boolean" ||
        (event.type === "charge.refunded" && (refundedCents === 0 ||
          (event.data?.object?.amount_refunded ?? 0) > refundedCents))) {
      throw new ProviderValidationError("Stripe charge adjustment values could not be confirmed.");
    }
    const refunds = refundedCents > 0 ? await this.lookupRefunds(charge.id, intent.id, refundedCents, headers) : [];
    const dispute = binding?.dispute ?? (disputed ? await this.lookupChargeDispute(charge.id, headers) : undefined);
    const disputeFacts = dispute ? await this.lookupDisputeFacts(dispute, charge, headers) : undefined;
    if (disputeFacts) {
      const movements = new Map(refunds.map(refund => [
        refund.movementId, { at: refund.refundedAt, key: refund.refundId, delta: -refund.amountCents },
      ]));
      for (const movement of disputeFacts.disputeMovements) {
        const at = movement.occurredAt;
        const delta = movement.kind === "credit" ? movement.amountCents : -movement.amountCents;
        const prior = movements.get(movement.movementId);
        if (prior && (prior.at !== at || prior.delta !== delta)) {
          throw new ProviderValidationError("Conflicting Stripe adjustment movement identity.");
        }
        if (!prior) movements.set(movement.movementId, { at, key: movement.movementId, delta });
      }
      const ordered = [...movements.values()].sort((left, right) => left.at.localeCompare(right.at) ||
        Number(left.delta > 0) - Number(right.delta > 0) || left.key.localeCompare(right.key));
      let remaining = charge.amount_captured;
      for (const { delta } of ordered) {
        remaining += delta;
        if (remaining < 0 || remaining > charge.amount_captured) {
          throw new ProviderValidationError("Stripe charge adjustments exceed the confirmed capture balance.");
        }
      }
    }
    const adjustmentPending = refundedCents > 0 || disputeFacts !== undefined;
    const capture = this.captureEvidence(event, patio, intent, charge);
    if (!adjustmentPending && (!capture || intent.status !== "succeeded")) return pending;

    const fullCapture = capture?.capturedCents === charge.amount_captured && capture.previousCapturedCents === undefined;
    // Para um incremento, a associação precisa vir da fotografia do evento, não do acumulado atual.
    const eventMovementId = !adjustmentEvent && capture ? captureMovementIdFromEvent(event) : undefined;
    const specific = isResourceId(eventMovementId, "txn_") && capture && !fullCapture;
    const transaction = specific
      ? await this.lookupCaptureMovement({ ...charge, balance_transaction: eventMovementId }, headers)
      : fullCapture || adjustmentEvent ? await this.lookupCaptureMovement(charge, headers) : undefined;
    const increment = capture && capture.capturedCents - (capture.previousCapturedCents ?? 0);
    const feeMovementId = isResourceId(transaction?.id, "txn_") && transaction.source === charge.id &&
      transaction.currency === "brl" && (specific ? transaction.amount === increment :
        fullCapture ? transaction.amount === undefined || transaction.amount === charge.amount_captured :
          transaction.amount === charge.amount_captured)
      ? transaction.id : undefined;
    const providerFeeCents = feeMovementId && transaction ? feeCentsOf(transaction) : undefined;
    const paidAt = capture?.paidAt ?? (adjustmentEvent && feeMovementId ? timestampOf(transaction?.created) : undefined);
    const status = disputeFacts?.disputeResult === "lost" ? "charged_back"
      : disputeFacts?.open ? "chargeback_disputed"
      : refundedCents === charge.amount_captured ? "refunded"
      : refundedCents > 0 ? "partially_refunded"
      : stripeStatusToOurs(intent.status ?? "");
    return {
      status,
      paidCents: adjustmentPending ? charge.amount_captured : capture?.capturedCents,
      refundedCents,
      refunds,
      disputed,
      ...(disputeFacts ? {
        disputeId: disputeFacts.disputeId, disputedCents: disputeFacts.disputedCents, disputedAt: disputeFacts.disputedAt,
        disputeResult: disputeFacts.disputeResult, disputeMovements: disputeFacts.disputeMovements,
      } : {}),
      ...(paidAt ? { paidAt } : {}),
      ...(providerFeeCents === undefined ? {} : { providerFeeCents }),
      raw: {
        ...raw, providerChargeId: charge.id, method: charge.payment_method_details?.type, feeMovementId,
        ...(capture?.previousCapturedCents === undefined ? {} : { previousCapturedCents: capture.previousCapturedCents }),
        ...(adjustmentPending && capture ? { capturedOnEventCents: capture.capturedCents } : {}),
        adjustmentPending,
      },
    };
  }

  private async lookupPatioEvent(id: string | undefined, headers: Readonly<Record<string, string>>): Promise<StripeEvent | undefined> {
    if (!isResourceId(id, "evt_")) return undefined;
    // O recibo guarda evt_, e a releitura usa a mesma credencial da cobrança, sem delegação Connect.
    const response = await this.client.request({
      op: "getCaptureEvent", method: "GET", path: `/events/${pathId(id)}`, headers,
    });
    if (response.status === 404) return undefined;
    if (response.status === 429) throw new ProviderRateLimitedError(response.retryAfterMs ?? 0);
    if (response.status < 200 || response.status >= 300) {
      throw new ProviderUnavailableError("Stripe event could not be retrieved.");
    }
    const event = await response.json<StripeEvent>();
    if (event?.id !== id || typeof event.type !== "string" || !this.isWebhookAccount(event) || !event.data?.object) {
      throw new ProviderValidationError("Unexpected Stripe event binding.");
    }
    return event;
  }

  private isWebhookAccount(event: StripeEvent): boolean {
    return event.account === undefined &&
      (this.expectedWebhookLivemode === undefined || event.livemode === this.expectedWebhookLivemode);
  }

  private captureEventChargeId(event: StripeEvent, intentId: string): string | undefined {
    const object = event.data?.object;
    if (event.type === "payment_intent.succeeded" && object?.id === intentId) {
      const id = typeof object.latest_charge === "string" ? object.latest_charge : object.latest_charge?.id;
      return isResourceId(id, "ch_") ? id : undefined;
    }
    if ((event.type === "charge.succeeded" || event.type === "charge.captured" || event.type === "charge.updated") &&
        object?.payment_intent === intentId && isResourceId(object.id, "ch_")) return object.id;
    return undefined;
  }

  private captureEvidence(
    event: StripeEvent, patio: PatioChargeLookupContext, intent: StripeIntent, charge: StripeCharge,
  ): { paidAt: string; capturedCents: number; previousCapturedCents?: number } | undefined {
    if (this.captureEventChargeId(event, intent.id) !== charge.id) return undefined;
    const object = event.data?.object;
    const intentSucceeded = event.type === "payment_intent.succeeded";
    const capturedCents = intentSucceeded ? object?.amount_received : object?.amount_captured;
    if (!isPositiveCents(capturedCents) || charge.amount_captured === undefined || capturedCents > charge.amount_captured) {
      return undefined;
    }

    const previous = event.data?.previous_attributes?.amount_captured;
    const captureUpdate = event.type === "charge.updated" && isPositiveCents(previous) && previous < capturedCents;
    const proof = intentSucceeded
      ? object?.status === "succeeded" && object.currency === "brl" &&
        object.metadata?.external_reference === patio.externalReference
      : (event.type === "charge.captured" || event.type === "charge.succeeded" || captureUpdate) &&
        object?.currency === "brl" && object.captured === true && object.paid === true;
    const paidAt = timestampOf(event.created);
    if (!proof || !paidAt) return undefined;
    return { capturedCents, paidAt, ...(captureUpdate ? { previousCapturedCents: previous } : {}) };
  }

  private async lookupCaptureMovement(
    charge: StripeCharge, headers: Readonly<Record<string, string>>,
  ): Promise<StripeBalanceTransaction | null | undefined> {
    const id = charge.balance_transaction;
    if (typeof id !== "string") return id;
    try {
      const response = await this.client.request({
        op: "getBalanceTransaction", method: "GET", path: `/balance_transactions/${pathId(id)}`, headers,
      });
      if (response.status >= 200 && response.status < 300) {
        const candidate = await response.json<StripeBalanceTransaction>();
        if (candidate?.id === id) return candidate;
      }
    } catch (error) {
      if (!(error instanceof BillingHttpError)) throw error;
    }
    return undefined;
  }

  private async readStripeCharge(id: string, headers: Readonly<Record<string, string>>): Promise<StripeCharge> {
    if (!isResourceId(id, "ch_")) throw new ProviderValidationError("Invalid Stripe charge identity.");
    const charge = await this.call<StripeCharge>({
      op: "getEventCharge", method: "GET", path: `/charges/${pathId(id)}?expand[]=balance_transaction`, headers,
    }, "Stripe charge was not found.");
    if (charge?.id !== id) throw new ProviderValidationError("Unexpected Stripe charge.");
    return charge;
  }

  private async lookupPatioSession(
    intent: StripeIntent, headers: Readonly<Record<string, string>>,
  ): Promise<CheckoutSession | undefined> {
    const page = await this.call<{ data?: CheckoutSession[]; has_more?: boolean }>({
      op: "resolveSession", method: "GET", path: `/checkout/sessions?payment_intent=${pathId(intent.id)}`, headers,
    }, "Stripe Checkout could not be confirmed.");
    if (page?.has_more !== false || !Array.isArray(page.data) || page.data.length > 1) {
      throw new ProviderValidationError("Stripe Checkout identity is ambiguous.");
    }
    if (page.data.length === 0) return undefined;
    const session = page.data[0];
    if (!session || !isResourceId(session.id, "cs_") || session.payment_intent !== intent.id ||
        session.currency !== intent.currency || !isPositiveCents(session.amount_total) ||
        session.amount_total !== intent.amount ||
        (session.metadata?.external_reference !== undefined && intent.metadata?.external_reference !== undefined &&
          session.metadata.external_reference !== intent.metadata.external_reference)) {
      throw new ProviderValidationError("Unexpected Stripe Checkout binding.");
    }
    return session;
  }

  private async lookupAdjustmentBinding(
    event: StripeEvent, headers: Readonly<Record<string, string>>, knownIntent?: StripeIntent,
  ): Promise<{ charge: StripeCharge; intent: StripeIntent; dispute?: StripeDispute; session?: CheckoutSession; reference: string }> {
    const object = event.data?.object;
    let dispute: StripeDispute | undefined;
    let chargeId = object?.id;
    if (isDisputeEvent(event)) {
      if (!isResourceId(object?.id, "dp_")) throw new ProviderValidationError("Invalid Stripe dispute identity.");
      dispute = await this.call<StripeDispute>({
        op: "getDispute", method: "GET", path: `/disputes/${pathId(object.id)}`, headers,
      }, "Stripe dispute was not found.");
      if (dispute?.id !== object.id || dispute.charge !== object.charge) {
        throw new ProviderValidationError("Unexpected Stripe dispute binding.");
      }
      chargeId = dispute.charge;
    }
    if (!isResourceId(chargeId, "ch_")) throw new ProviderValidationError("Invalid Stripe event charge identity.");
    const charge = await this.readStripeCharge(chargeId, headers);
    const intentId = charge.payment_intent;
    if (!isResourceId(intentId, "pi_") || (object?.payment_intent != null && object.payment_intent !== intentId) ||
        (dispute && (dispute.payment_intent !== intentId || dispute.currency !== charge.currency))) {
      throw new ProviderValidationError("Unexpected Stripe event PaymentIntent binding.");
    }
    const intent = knownIntent ?? await this.call<StripeIntent>({
      op: "getEventIntent", method: "GET", path: `/payment_intents/${pathId(intentId)}`, headers,
    }, "Stripe PaymentIntent was not found.");
    if (intent?.id !== intentId || intent.currency !== "brl" || charge.currency !== intent.currency) {
      throw new ProviderValidationError("Unexpected Stripe PaymentIntent.");
    }
    const session = await this.lookupPatioSession(intent, headers);
    const reference = intent.metadata?.external_reference ?? session?.metadata?.external_reference;
    if (typeof reference !== "string" || !reference.startsWith("patio:") || reference.length <= "patio:".length) {
      throw new PatioReferenceAbsentError("Stripe yard reference could not be confirmed.");
    }
    return { charge, intent, dispute, session, reference };
  }

  private async readAdjustmentMovement(
    movement: string | StripeBalanceTransaction | null | undefined,
    source: string, headers: Readonly<Record<string, string>>,
  ): Promise<{ id: string; amount: number; at: string }> {
    const id = typeof movement === "string" ? movement : movement?.id;
    if (!isResourceId(id, "txn_")) throw new ProviderValidationError("Missing Stripe adjustment movement.");
    const transaction = typeof movement === "string" ? await this.call<StripeBalanceTransaction>({
      op: "getAdjustmentMovement", method: "GET", path: `/balance_transactions/${pathId(id)}`, headers,
    }, "Stripe adjustment movement was not found.") : movement;
    const at = timestampOf(transaction?.created);
    const amount = transaction?.amount;
    if (transaction?.id !== id || transaction.source !== source || transaction.currency !== "brl" ||
        amount === undefined || !Number.isSafeInteger(amount) || amount === 0 || !at) {
      throw new ProviderValidationError("Stripe adjustment movement is inconsistent.");
    }
    return { id, amount, at };
  }

  private async lookupRefunds(
    chargeId: string, intentId: string, total: number, headers: Readonly<Record<string, string>>,
  ): Promise<readonly ProviderRefundFact[]> {
    const seen = new Map<string, string>();
    const movementOwners = new Map<string, string>();
    const facts: ProviderRefundFact[] = [];
    const cursors = new Set<string>();
    let cursor: string | undefined;
    for (;;) {
      const page = await this.call<{ data?: StripeRefund[]; has_more?: boolean }>({
        op: "listChargeRefunds", method: "GET",
        path: `/refunds?charge=${pathId(chargeId)}&limit=100&expand[]=data.balance_transaction` +
          (cursor ? "&starting_after=" + pathId(cursor) : ""),
        headers,
      }, "Stripe refund page was not found.");
      if (!Array.isArray(page?.data) || typeof page.has_more !== "boolean" || (cursor && page.data.length === 0)) {
        throw new ProviderValidationError("Incomplete Stripe refund list.");
      }
      for (const refund of page.data) {
        if (!isResourceId(refund?.id, "re_") || refund.charge !== chargeId || refund.payment_intent !== intentId ||
            refund.currency !== "brl" || !isPositiveCents(refund.amount) ||
            !["succeeded", "pending", "failed", "canceled", "requires_action"].includes(refund.status ?? "")) {
          throw new ProviderValidationError("Unexpected Stripe refund binding or amount.");
        }
        const movement = refund.status === "succeeded"
          ? await this.readAdjustmentMovement(refund.balance_transaction, refund.id, headers)
          : undefined;
        if (movement) {
          const owner = movementOwners.get(movement.id);
          if (movement.amount !== -refund.amount || (owner !== undefined && owner !== refund.id)) {
            throw new ProviderValidationError("Stripe refund movement does not match the refund.");
          }
          movementOwners.set(movement.id, refund.id);
        }
        const proof = JSON.stringify([refund.status, refund.amount, movement?.id, movement?.at]);
        const previous = seen.get(refund.id);
        if (previous !== undefined) {
          if (previous !== proof) throw new ProviderValidationError("Conflicting Stripe refund identity.");
          continue;
        }
        seen.set(refund.id, proof);
        if (movement) facts.push({
          refundId: refund.id, movementId: movement.id, amountCents: refund.amount, refundedAt: movement.at,
        });
      }
      if (!page.has_more) break;
      const next = page.data.at(-1)?.id;
      if (!next || cursors.has(next)) throw new ProviderValidationError("Incomplete Stripe refund pagination.");
      cursors.add(next);
      cursor = next;
    }
    if (facts.reduce((sum, fact) => sum + fact.amountCents, 0) !== total) {
      throw new ProviderValidationError("Stripe refund total does not match the confirmed movements.");
    }
    return facts.sort((left, right) => left.refundedAt.localeCompare(right.refundedAt) || left.refundId.localeCompare(right.refundId));
  }

  private async lookupChargeDispute(chargeId: string, headers: Readonly<Record<string, string>>): Promise<StripeDispute> {
    const page = await this.call<{ data?: StripeDispute[]; has_more?: boolean }>({
      op: "listChargeDisputes", method: "GET", path: `/disputes?charge=${pathId(chargeId)}`, headers,
    }, "Stripe dispute list was not found.");
    if (page?.has_more !== false || !Array.isArray(page.data) || page.data.length !== 1 || !page.data[0]) {
      throw new ProviderValidationError("Stripe charge dispute identity could not be confirmed.");
    }
    return page.data[0];
  }

  private async lookupDisputeFacts(
    dispute: StripeDispute, charge: StripeCharge, headers: Readonly<Record<string, string>>,
  ): Promise<{
    disputeId: string; disputedCents: number; disputedAt: string; disputeResult?: "won" | "lost";
    disputeMovements: ProviderDisputeMovement[]; open: boolean;
  }> {
    const disputedAt = timestampOf(dispute.created);
    if (!disputedAt || !isResourceId(dispute.id, "dp_") || dispute.charge !== charge.id ||
        dispute.payment_intent !== charge.payment_intent || dispute.currency !== charge.currency ||
        !isPositiveCents(dispute.amount) || dispute.amount > (charge.amount_captured ?? 0) ||
        !Array.isArray(dispute.balance_transactions)) {
      throw new ProviderValidationError("Stripe dispute values could not be confirmed.");
    }
    const disputeResult = dispute.status === "won" || dispute.status === "lost" ? dispute.status : undefined;
    const financialOpen = dispute.status === "needs_response" || dispute.status === "under_review";
    const open = financialOpen || dispute.status === "warning_needs_response" || dispute.status === "warning_under_review";
    if (!open && !disputeResult && dispute.status !== "warning_closed" && dispute.status !== "prevented") {
      throw new ProviderValidationError("Unknown Stripe dispute status.");
    }

    const movements = new Map<string, ProviderDisputeMovement>();
    for (const transaction of dispute.balance_transactions) {
      const movement = await this.readAdjustmentMovement(transaction, dispute.id, headers);
      const fact: ProviderDisputeMovement = {
        movementId: movement.id, kind: movement.amount < 0 ? "debit" : "credit",
        amountCents: Math.abs(movement.amount), occurredAt: movement.at,
      };
      const prior = movements.get(movement.id);
      if (prior && (prior.kind !== fact.kind || prior.amountCents !== fact.amountCents || prior.occurredAt !== fact.occurredAt)) {
        throw new ProviderValidationError("Conflicting Stripe dispute movement identity.");
      }
      movements.set(movement.id, fact);
    }
    const disputeMovements = [...movements.values()].sort((left, right) =>
      left.occurredAt.localeCompare(right.occurredAt) || left.movementId.localeCompare(right.movementId));
    const debited = disputeMovements.filter(fact => fact.kind === "debit").reduce((sum, fact) => sum + fact.amountCents, 0);
    const credited = disputeMovements.filter(fact => fact.kind === "credit").reduce((sum, fact) => sum + fact.amountCents, 0);
    if (debited > dispute.amount || credited > debited || ((financialOpen || disputeResult) && debited !== dispute.amount) ||
        (disputeResult === "won" ? credited === 0 : credited !== 0)) {
      throw new ProviderValidationError("Stripe dispute movements do not prove the dispute balance.");
    }
    return { disputeId: dispute.id, disputedCents: dispute.amount, disputedAt, disputeResult, disputeMovements, open };
  }

  private async lookupIntent(intent: StripeIntent, raw: ChargeLookup["raw"]): Promise<ChargeLookup> {
    let providerFeeCents: number | undefined;
    const charge = intent.latest_charge;
    const transaction = typeof charge === "object" && charge !== null ? charge.balance_transaction : undefined;
    if (typeof transaction === "object" && transaction !== null) {
      providerFeeCents = feeCentsOf(transaction);
    } else if (typeof transaction === "string") {
      const balance = await this.call<StripeBalanceTransaction>({
        op: "getBalanceTransaction",
        method: "GET",
        path: `/balance_transactions/${pathId(transaction)}`,
        headers: await this.authHeaders(),
      });
      providerFeeCents = feeCentsOf(balance);
    }
    return {
      status: stripeStatusToOurs(intent.status ?? ""),
      ...(Number.isSafeInteger(intent.amount_received) ? { paidCents: intent.amount_received } : {}),
      ...(providerFeeCents === undefined ? {} : { providerFeeCents }),
      raw,
    };
  }

  async listChargesByExternalReference(ref: string): Promise<readonly ExternalChargeCandidate[]> {
    if (!/^[A-Za-z0-9:_-]{1,120}$/.test(ref)) throw new ProviderValidationError("Invalid external reference.");
    const candidates = await this.listCheckoutSessions(ref);
    if (candidates.length > 0 || ref.startsWith("patio:")) return candidates;
    // Cobranças anteriores ao Checkout guardavam o PaymentIntent como identidade.
    const query = encodeURIComponent(`metadata['external_reference']:'${ref}'`);
    const page = await this.call<StripeList>({
      op: "listChargesByExternalReference",
      method: "GET",
      path: `/payment_intents/search?query=${query}`,
      headers: await this.authHeaders(),
    });
    if (page.has_more === true) throw new ProviderUnavailableError("The provider list did not prove it is complete.");
    // Uma página inválida não prova ausência de cobrança: falha inteira, para não liberar outra.
    if (!Array.isArray(page.data)) throw new ProviderUnavailableError("The provider returned an invalid charge list.");
    return (page.data as readonly StripeIntent[]).map((intent) => {
      if (!isResourceId(intent?.id, "pi_") || intent.currency !== "brl") {
        throw new ProviderUnavailableError("The provider returned an invalid charge identity or currency.");
      }
      if (!isPositiveCents(intent.amount)) {
        throw new ProviderUnavailableError("The provider returned an invalid charge amount.");
      }
      return {
        chargeId: intent.id,
        status: stripeStatusToOurs(intent.status ?? ""),
        amountCents: intent.amount,
        createdAt: new Date((intent.created ?? 0) * 1000).toISOString(),
      };
    });
  }

  private async listCheckoutSessions(ref: string): Promise<ExternalChargeCandidate[]> {
    // Checkout não oferece filtro de metadata. A lista completa inclui sessões sem PaymentIntent.
    const candidates: ExternalChargeCandidate[] = [];
    const visited = new Set<string>();
    const headers = await this.authHeaders();
    let cursor: string | undefined;
    for (let pageNumber = 0; pageNumber < 100; pageNumber++) {
      const page = await this.call<{ data?: CheckoutSession[]; has_more?: boolean }>({
        op: "listCheckoutSessions", method: "GET",
        path: "/checkout/sessions?limit=100&expand[]=data.payment_intent" +
          (cursor ? "&starting_after=" + pathId(cursor) : ""),
        headers,
      });
      if (!Array.isArray(page.data) || typeof page.has_more !== "boolean") break;
      for (const session of page.data) {
        if (session.metadata?.ledger_reference !== ref && session.metadata?.external_reference !== ref) continue;
        if (!session.id?.startsWith("cs_") || !isPositiveCents(session.amount_total) ||
            session.currency !== "brl" || !isPositiveCents(session.created)) {
          throw new ProviderUnavailableError("Invalid Checkout candidate.");
        }
        candidates.push({
          chargeId: session.id, status: checkoutStatus(session), amountCents: session.amount_total,
          createdAt: new Date(session.created * 1000).toISOString(),
        });
      }
      if (!page.has_more) return candidates;
      const next = page.data.at(-1)?.id;
      if (!next || visited.has(next)) break;
      visited.add(next);
      cursor = next;
    }
    throw new ProviderUnavailableError("Incomplete Checkout list.");
  }

  async cancelCharge(chargeId: string): Promise<{ readonly chargeId: string; readonly status: ChargeStatus }> {
    if (chargeId.startsWith("cs_")) {
      const current = await this.session(chargeId);
      if (current.status === "expired") return { chargeId, status: "cancelled" };
      if (current.status !== "open") throw new ProviderValidationError("Checkout cannot be expired.");
      const expired = await this.call<CheckoutSession>({
        op: "cancelCharge", method: "POST", path: `/checkout/sessions/${pathId(chargeId)}/expire`,
        headers: await this.authHeaders(), formBody: {},
      });
      if (expired.id !== chargeId || expired.status !== "expired") throw new ProviderUnavailableError("Expiration unconfirmed.");
      return { chargeId, status: "cancelled" };
    }
    const intent = await this.call<StripeIntent>({
      op: "cancelCharge",
      method: "POST",
      path: `/payment_intents/${pathId(chargeId)}/cancel`,
      headers: await this.authHeaders(),
      formBody: {},
    });
    return { chargeId: intent.id, status: stripeStatusToOurs(intent.status ?? "") };
  }

  async refund(
    chargeId: string,
    amountCents?: number,
    options?: { readonly idempotencyKey: string },
  ): Promise<{ readonly chargeId: string; readonly status: ChargeStatus }> {
    if (amountCents !== undefined && !isPositiveCents(amountCents)) {
      throw new ProviderValidationError("Invalid refund amount.");
    }
    const requestedKey = options?.idempotencyKey;
    if (amountCents !== undefined && requestedKey === undefined) {
      throw new ProviderValidationError("A partial refund requires an idempotency key.");
    }
    if (requestedKey !== undefined && (typeof requestedKey !== "string" || !/^[!-~]{1,240}$/.test(requestedKey))) {
      throw new ProviderValidationError("Invalid refund idempotency key.");
    }
    let intentId = chargeId;
    if (chargeId.startsWith("cs_")) {
      const session = await this.session(chargeId);
      if (checkoutStatus(session) !== "paid" || typeof session.payment_intent !== "object" || session.payment_intent === null) {
        throw new ProviderValidationError("Unpaid Checkout.");
      }
      intentId = session.payment_intent.id;
    }
    const { received, refunded, stripeChargeId, disputed } = await this.assertRefundable(intentId, amountCents);
    const key = requestedKey === undefined ? `refund:full:${intentId}` : `refund:request:${requestedKey}`;
    const keyHash = createHash("sha256").update(key).digest("hex");
    const refundKind = amountCents === undefined ? "total" : "partial";
    const headers = await this.authHeaders();
    type RefundResult = {
      readonly payment_intent?: string;
      readonly amount?: number;
      readonly status?: string;
    };
    type ListedRefund = RefundResult & {
      readonly id?: string;
      readonly charge?: string;
      readonly metadata?: Readonly<Record<string, string>>;
    };
    const resultOf = (refund: RefundResult, chargeRefunded: number | undefined): {
      readonly chargeId: string; readonly status: ChargeStatus;
    } => {
      if (refund.payment_intent !== intentId) throw new ProviderUnavailableError("Unexpected refund payment.");
      if (!isPositiveCents(refund.amount) || refund.amount > received ||
          (amountCents !== undefined && refund.amount !== amountCents)) {
        throw new ProviderUnavailableError("Unexpected refund amount.");
      }
      if (refund.status !== "succeeded") return { chargeId, status: "unknown" };
      if (!isPositiveCents(chargeRefunded) || chargeRefunded < refund.amount || chargeRefunded > received ||
          (amountCents === undefined && chargeRefunded !== received)) {
        throw new ProviderUnavailableError("Unexpected refunded amount on the charge.");
      }
      return { chargeId, status: chargeRefunded === received ? "refunded" : "partially_refunded" };
    };

    // A metadata permanece disponível depois que o Stripe descarta a chave de idempotência.
    const query = new URLSearchParams({ payment_intent: intentId });
    const cursors = new Set<string>();
    while (true) {
      const page = await this.call<{ data?: readonly ListedRefund[]; has_more?: boolean }>({
        op: "refund.list",
        method: "GET",
        path: `/refunds?${query}`,
        headers,
      }).catch((error: unknown) => {
        if (error instanceof ProviderRateLimitedError) throw error;
        throw new ProviderUnavailableError("Stripe refunds could not be listed.");
      });
      if (!Array.isArray(page?.data) || typeof page.has_more !== "boolean" ||
          page.data.some((entry) => typeof entry?.id !== "string" || !entry.id)) {
        throw new ProviderUnavailableError("Unexpected Stripe refund list.");
      }
      const match = page.data.find((entry) => entry.metadata?.refund_key_hash === keyHash);
      if (match) {
        if (match.charge !== stripeChargeId || match.metadata?.refund_kind !== refundKind) {
          throw new ProviderUnavailableError("Unexpected charge or kind on the listed refund.");
        }
        return resultOf(match, refunded);
      }
      if (!page.has_more) break;
      const cursor = page.data.at(-1)?.id;
      if (!cursor || cursors.has(cursor)) throw new ProviderUnavailableError("Incomplete Stripe refund list.");
      cursors.add(cursor);
      query.set("starting_after", cursor);
    }

    await this.assertNoOpenRefundDispute(stripeChargeId, intentId, disputed, headers);

    // O cabeçalho continua protegendo chamadas concorrentes dentro da janela do Stripe.
    const response = await this.client.request({
      op: "refund",
      method: "POST",
      path: "/refunds",
      headers: { ...headers, "Idempotency-Key": key },
      formBody: {
        payment_intent: intentId,
        ...(amountCents === undefined ? {} : { amount: String(amountCents) }),
        "expand[]": "charge",
        "metadata[refund_key_hash]": keyHash,
        "metadata[refund_kind]": refundKind,
      },
    });
    if (response.status === 400) {
      const problem = await response.json<{ readonly error?: { readonly code?: string } }>().catch(() => undefined);
      if (problem?.error?.code === "amount_too_large" || problem?.error?.code === "charge_already_refunded") {
        throw new ProviderValidationError("The refund exceeds the remaining amount.");
      }
    }
    if (response.status === 429) throw new ProviderRateLimitedError(response.retryAfterMs ?? 0);
    if (response.status === 401 || response.status === 403) throw new ProviderNotConfiguredError("Stripe rejected the configured credential.");
    if (response.status < 200 || response.status >= 300) throw new ProviderUnavailableError("Stripe returned an unavailable response.");
    const refund = await response.json<RefundResult & {
      readonly charge?: string | (StripeCharge & { readonly id?: string }) | null;
    }>();
    const returnedCharge = refund?.charge;
    if (typeof returnedCharge !== "object" || returnedCharge === null || returnedCharge.id !== stripeChargeId) {
      throw new ProviderUnavailableError("Unexpected charge on the Stripe refund response.");
    }
    return resultOf(refund, returnedCharge.amount_refunded);
  }

  async registerWebhook(_input: RegisterWebhookInput): Promise<RegisterWebhookResult> {
    return { manual: true };
  }

  async verifyWebhook(input: VerifyWebhookInput): Promise<VerifyWebhookResult> {
    const secret = await this.readSecret("webhook_secret");
    const signature = headerOf(input.headers, "stripe-signature");
    if (!secret || !signature) return { ok: false };
    const pieces = signature.split(",").map((part) => part.trim().split("=", 2));
    const timestamp = pieces.find(([key]) => key === "t")?.[1];
    const signatures = pieces.filter(([key]) => key === "v1").map(([, value]) => value ?? "");
    if (!timestamp || !/^\d+$/.test(timestamp)) return { ok: false };
    const ageSeconds = Math.abs(Math.floor(this.clock().getTime() / 1000) - Number(timestamp));
    if (ageSeconds > 300) return { ok: false };
    const expected = createHmac("sha256", secret).update(`${timestamp}.${input.rawBody}`, "utf8").digest("hex");
    if (!signatures.some((candidate) => safeEqualHex(candidate, expected))) return { ok: false };
    let event: StripeEvent;
    try {
      event = JSON.parse(input.rawBody) as StripeEvent;
    } catch {
      return { ok: false };
    }
    if (!event || !this.isWebhookAccount(event)) return { ok: false };
    const object = event.data?.object;
    // O ingresso só prova a assinatura: nenhuma chamada ao provedor. O job relê o evt_ e decide o vínculo.
    if (isPatioAdjustmentEvent(event)) {
      const chargeId = isResourceId(object?.payment_intent, "pi_") ? object.payment_intent
        : isDisputeEvent(event) ? object?.charge : object?.id;
      if (!isResourceId(event.id, "evt_") || !(isResourceId(chargeId, "pi_") || isResourceId(chargeId, "ch_"))) return { ok: false };
      // Ajuste não traz a referência gravada na intenção; a que vier no corpo é ignorada.
      return { ok: true, eventId: event.id, kind: event.type, chargeId };
    }
    let chargeId = object?.id;
    const reference = object?.metadata?.external_reference;
    if (event.type === "charge.updated" && reference?.startsWith("patio:") && chargeId?.startsWith("ch_")) {
      chargeId = object?.payment_intent;
      if (!chargeId?.startsWith("pi_")) return { ok: false };
    }
    return { ok: true, eventId: event.id, kind: event.type, chargeId, externalReference: reference };
  }

  async resolvePatioNotice(eventId: string, externalReference?: string): Promise<PatioNoticeBinding> {
    const headers = await this.authHeaders();
    try {
      const event = await this.lookupPatioEvent(eventId, headers);
      if (!event) return { kind: "pending" };
      if (isPatioAdjustmentEvent(event)) {
        const { intent, reference } = await this.lookupAdjustmentBinding(event, headers);
        return { kind: "bound", resourceId: intent.id, externalReference: reference };
      }
      const object = event.data?.object;
      // Quem decide a referência é a intenção guardada no provedor, não o objeto do aviso.
      const intentId = object?.id?.startsWith("ch_") ? object.payment_intent : object?.id;
      if (!isResourceId(intentId, "pi_")) return { kind: "pending" };
      const intent = await this.call<StripeIntent>({
        op: "getEventIntent", method: "GET", path: `/payment_intents/${pathId(intentId)}`, headers,
      }, "Stripe PaymentIntent was not found.");
      if (intent?.id !== intentId || intent.currency !== "brl") return { kind: "pending" };
      const session = await this.lookupPatioSession(intent, headers);
      const confirmed = session?.metadata?.external_reference ?? intent.metadata?.external_reference;
      if (!confirmed?.startsWith("patio:")) return { kind: "foreign" };
      if (externalReference !== undefined && confirmed !== externalReference) return { kind: "mismatch" };
      return { kind: "bound", resourceId: session?.id ?? intentId, externalReference: confirmed };
    } catch (error) {
      if (error instanceof PatioReferenceAbsentError) return { kind: "foreign" };
      if (error instanceof ProviderValidationError) return { kind: "pending" };
      throw error;
    }
  }

  async testConnection(): Promise<ConnectionTestResult> {
    try {
      await this.call({ op: "testConnection", method: "GET", path: "/account", headers: await this.authHeaders() });
      return { ok: true };
    } catch (error) {
      if (error instanceof ProviderNotConfiguredError) return { ok: false, code: "not_configured" };
      if (error instanceof ProviderRateLimitedError) return { ok: false, code: "rate_limited" };
      return { ok: false, code: "provider_unavailable" };
    }
  }

  supportedMethods(): readonly PaymentMethod[] {
    return ["pix", "credit_card", "boleto"];
  }

  describe(): ProviderDescription {
    return {
      provider: "stripe",
      supportedMethods: this.supportedMethods(),
      pendingHomologation: ["confirmation_event_delay"],
      webhookRegistration: "manual",
    };
  }

  async createSplitCharge(_input: CreateSplitChargeInput): Promise<SplitChargeResult> { return this.nativeSplitDisabled(); }
  async getSplitStatus(_chargeId: string): Promise<SplitChargeResult> { return this.nativeSplitDisabled(); }
  async transferBetweenRecipients(_input: TransferBetweenRecipientsInput): Promise<TransferResult> { return this.nativeSplitDisabled(); }
  async getTransferStatus(_transferRef: string): Promise<TransferResult> { return this.nativeSplitDisabled(); }
  async refundSplit(_input: RefundSplitInput): Promise<readonly RecoveryPart[]> { return this.nativeSplitDisabled(); }
  async getRefundStatus(_chargeId: string, _idempotencyKey: string): Promise<readonly RecoveryPart[]> { return this.nativeSplitDisabled(); }

  describeSplitCapabilities(): SplitCapabilities {
    return {
      provider: "stripe",
      split: false,
      perRecipientConfirmation: false,
      transferBetweenRecipients: false,
      proportionalRefund: false,
      pendingHomologation: ["native_split_disabled_mvp"],
    };
  }

  private async assertNoOpenRefundDispute(
    stripeChargeId: string,
    intentId: string,
    disputed: boolean | undefined,
    headers: Readonly<Record<string, string>>,
  ): Promise<void> {
    if (disputed === false) return;
    if (disputed !== true) throw new ProviderValidationError("Stripe charge dispute flag could not be confirmed.");

    const dispute = await this.lookupChargeDispute(stripeChargeId, headers);
    if (!isResourceId(dispute.id, "dp_") || dispute.charge !== stripeChargeId ||
        dispute.payment_intent !== intentId || dispute.currency !== "brl") {
      throw new ProviderValidationError("Stripe charge dispute identity could not be confirmed.");
    }

    // A cobrança continua marcada depois que a disputa encerra.
    switch (dispute.status) {
      case "needs_response":
      case "under_review":
      case "warning_needs_response":
      case "warning_under_review":
        throw new ProviderValidationError("The charge has an open Stripe dispute.");
      case "won":
      case "lost":
      case "warning_closed":
      case "prevented":
        return;
      default:
        throw new ProviderValidationError("Unknown Stripe dispute status.");
    }
  }

  /** Valida a cobrança em BRL e lê sua identidade e os valores usados na conferência. */
  private async assertRefundable(chargeId: string, amountCents: number | undefined): Promise<{
    readonly received: number; readonly refunded: number; readonly stripeChargeId: string; readonly disputed: boolean | undefined;
  }> {
    const intent = await this.call<StripeIntent & {
      readonly latest_charge?: string | (StripeCharge & { readonly id?: string }) | null;
    }>({
      op: "refund.getCharge",
      method: "GET",
      path: `/payment_intents/${pathId(chargeId)}?expand[]=latest_charge`,
      headers: await this.authHeaders(),
    });
    if (intent.id !== chargeId || intent.currency !== "brl") throw new ProviderValidationError("Unexpected refund payment or currency.");
    const received = intent.amount_received;
    if (!isPositiveCents(received)) throw new ProviderValidationError("The charge has no received amount to refund.");
    const charge = intent.latest_charge;
    if (typeof charge !== "object" || charge === null || typeof charge.id !== "string" || !charge.id) {
      throw new ProviderValidationError("The identity of the charge to refund is unknown.");
    }
    const refunded = charge.amount_refunded;
    if (refunded === undefined || !Number.isSafeInteger(refunded) || refunded < 0 || refunded > received) {
      throw new ProviderValidationError("The refunded amount of the charge is unknown.");
    }
    if (amountCents !== undefined && amountCents > received) {
      throw new ProviderValidationError("The refund exceeds the received amount.");
    }
    return { received, refunded, stripeChargeId: charge.id, disputed: charge.disputed };
  }

  private nativeSplitDisabled(): never {
    throw new SplitCapabilityError("native_split_disabled_mvp");
  }

  private async authHeaders(): Promise<Readonly<Record<string, string>>> {
    const token = await this.readSecret("api_token");
    if (!token) throw new ProviderNotConfiguredError("Stripe api_token is not configured.");
    return { Authorization: `Bearer ${token}` };
  }

  private async call<T = unknown>(request: BillingHttpRequest, missingMessage?: string): Promise<T> {
    const response = await this.client.request(request);
    if (response.status === 404 && missingMessage) throw new ProviderValidationError(missingMessage);
    if (response.status === 429) throw new ProviderRateLimitedError(response.retryAfterMs ?? 0);
    if (response.status === 401 || response.status === 403) throw new ProviderNotConfiguredError("Stripe rejected the configured credential.");
    if (response.status < 200 || response.status >= 300) throw new ProviderUnavailableError("Stripe returned an unavailable response.");
    return response.json<T>();
  }
}
