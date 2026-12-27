import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import {
  BillingHttpError,
  ProviderNotConfiguredError,
  ProviderRateLimitedError,
  ProviderUnavailableError,
  ProviderValidationError,
} from "../../http/billing-errors.js";
import type { BillingHttpClient, BillingHttpRequest, BillingHttpResponse } from "../../http/billing-http.client.js";
import { SplitCapabilityError } from "../payment-errors.js";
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
  ProviderDescription,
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

type StripeCaptureEvent = {
  readonly id?: string;
  readonly type?: string;
  readonly created?: number;
  readonly account?: string;
  readonly data?: {
    readonly object?: StripeIntent & StripeCharge;
    readonly previous_attributes?: { readonly amount_captured?: number };
  };
};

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
      if (candidates.length > 1) throw new ProviderValidationError("Ambiguous Checkout reference.");
      if (candidates[0]) {
        if (!candidates[0].chargeId.startsWith("cs_")) throw new ProviderValidationError("Existing legacy payment.");
        const existing = await this.session(candidates[0].chargeId);
        return this.checkoutResult(existing, input, reference);
      }
    }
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
        "metadata[external_reference]": reference,
        ...(input.reconciliationReference ? { "metadata[ledger_reference]": input.externalReference } : {}),
        "payment_intent_data[metadata][external_reference]": reference,
        "payment_method_types[0]": input.method === "credit_card" ? "card" : input.method,
      },
      cardTimeout: input.method === "credit_card",
    });
    return this.checkoutResult(session, input, reference);
  }

  private checkoutResult(session: CheckoutSession, input: CreateChargeInput, reference: string): ChargeResult {
    if (!session.id?.startsWith("cs_") || session.amount_total !== input.amountCents || session.currency !== "brl" ||
        session.metadata?.external_reference !== reference ||
        (input.reconciliationReference && session.metadata?.ledger_reference !== input.externalReference)) {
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
    if (!providerIntentId?.startsWith("pi_") || !patio.externalReference.startsWith("patio:") ||
        (session && (session.currency !== "brl" || session.metadata?.external_reference !== patio.externalReference))) return pending;

    const headers = await this.authHeaders();
    const intent = await this.call<StripeIntent>({
      op: "getCharge", method: "GET",
      path: `/payment_intents/${pathId(providerIntentId)}?expand[]=latest_charge.balance_transaction`,
      headers,
    });
    if (intent.id !== providerIntentId || intent.currency !== "brl" ||
        intent.metadata?.external_reference !== patio.externalReference ||
        (session && session.amount_total !== intent.amount)) return pending;

    const raw = {
      id: resourceId, externalReference: patio.externalReference, providerIntentId,
      ledgerReference: session?.metadata?.ledger_reference,
    };
    if (intent.amount_received === 0) return { status: "pending", paidCents: 0, raw };
    const charge = intent.latest_charge;
    if (!isPositiveCents(intent.amount_received) || typeof charge !== "object" || !charge?.id?.startsWith("ch_") ||
        charge.payment_intent !== providerIntentId || charge.currency !== "brl" ||
        charge.captured !== true || charge.paid !== true || charge.amount_captured !== intent.amount_received ||
        charge.payment_method_details?.card?.multicapture?.status === "available") return pending;

    const capture = await this.lookupCaptureEvidence(patio, intent, charge, headers);
    if (!capture || intent.status !== "succeeded" || charge.amount_refunded !== 0 || charge.disputed !== false) return pending;
    let transaction: StripeBalanceTransaction | null | undefined;
    const feeMatchesCapture = capture.capturedCents === charge.amount_captured && capture.previousCapturedCents === undefined;
    if (feeMatchesCapture && typeof charge.balance_transaction === "string") {
      try {
        const movement = await this.client.request({
          op: "getBalanceTransaction", method: "GET",
          path: `/balance_transactions/${pathId(charge.balance_transaction)}`, headers,
        });
        if (movement.status >= 200 && movement.status < 300) {
          const candidate = await movement.json<StripeBalanceTransaction>();
          if (candidate.id === charge.balance_transaction) transaction = candidate;
        }
      } catch (error) {
        if (!(error instanceof BillingHttpError)) throw error;
      }
    } else if (feeMatchesCapture && typeof charge.balance_transaction === "object") {
      transaction = charge.balance_transaction;
    }
    const feeMovementId = transaction?.id?.startsWith("txn_") && transaction.source === charge.id &&
      transaction.currency === "brl" ? transaction.id : undefined;
    const providerFeeCents = feeMovementId && transaction ? feeCentsOf(transaction) : undefined;
    return {
      status: stripeStatusToOurs(intent.status ?? ""),
      paidCents: capture.capturedCents,
      paidAt: capture.paidAt,
      ...(providerFeeCents === undefined ? {} : { providerFeeCents }),
      raw: {
        ...raw, providerChargeId: charge.id, method: charge.payment_method_details?.type, feeMovementId,
        ...(capture.previousCapturedCents === undefined ? {} : { previousCapturedCents: capture.previousCapturedCents }),
        adjustmentPending: false,
      },
    };
  }

  private async lookupCaptureEvidence(
    patio: PatioChargeLookupContext,
    intent: StripeIntent,
    charge: StripeCharge,
    headers: Readonly<Record<string, string>>,
  ): Promise<{ paidAt: string; capturedCents: number; previousCapturedCents?: number } | undefined> {
    if (!patio.externalEventId?.startsWith("evt_")) return undefined;
    // The receipt retains the event id only. Fetch the event from the same Stripe account as the PaymentIntent.
    const response = await this.client.request({
      op: "getCaptureEvent", method: "GET", path: `/events/${pathId(patio.externalEventId)}`, headers,
    });
    if (response.status === 404) return undefined;
    if (response.status < 200 || response.status >= 300) {
      throw new ProviderUnavailableError("Stripe capture evidence could not be retrieved.");
    }
    const event = await response.json<StripeCaptureEvent>();
    if (event.id !== patio.externalEventId || event.account !== undefined || !isPositiveCents(event.created)) return undefined;
    const object = event.data?.object;
    const intentSucceeded = event.type === "payment_intent.succeeded";
    const capturedCents = intentSucceeded ? object?.amount_received : object?.amount_captured;
    if (!isPositiveCents(capturedCents) || charge.amount_captured === undefined || charge.amount_captured < capturedCents) return undefined;

    const previous = event.data?.previous_attributes?.amount_captured;
    const captureUpdate = event.type === "charge.updated" && isPositiveCents(previous) && previous < capturedCents;
    const proof = intentSucceeded
      ? object?.id === intent.id && object?.status === "succeeded" && object?.currency === "brl" &&
        object?.metadata?.external_reference === patio.externalReference && object?.latest_charge === charge.id
      : (event.type === "charge.captured" || event.type === "charge.succeeded" || captureUpdate) && object?.id === charge.id &&
        object?.payment_intent === intent.id && object?.currency === "brl" && object?.captured === true && object?.paid === true;
    const at = new Date(event.created * 1000);
    if (!proof || !Number.isFinite(at.getTime())) return undefined;
    return { capturedCents, paidAt: at.toISOString(), ...(captureUpdate ? { previousCapturedCents: previous } : {}) };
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
    // Página sem lista ou com valor inválido não prova ausência de cobrança: falha inteira, para não liberar outra.
    if (!Array.isArray(page.data)) throw new ProviderUnavailableError("The provider returned an invalid charge list.");
    return (page.data as readonly StripeIntent[]).map((intent) => {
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
    const { received, refunded, stripeChargeId } = await this.assertRefundable(intentId, amountCents);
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
    let event;
    try {
      event = JSON.parse(input.rawBody) as {
        id?: string; type?: string; livemode?: boolean; account?: string; data?: { object?: StripeIntent & StripeCharge };
      };
    } catch {
      return { ok: false };
    }
    if (!event || (this.expectedWebhookLivemode !== undefined &&
        (event.livemode !== this.expectedWebhookLivemode || event.account !== undefined))) return { ok: false };
    const object = event.data?.object;
    let chargeId = object?.id;
    const reference = object?.metadata?.external_reference;
    if (event.type === "charge.updated" && reference?.startsWith("patio:") && chargeId?.startsWith("ch_")) {
      chargeId = object?.payment_intent;
      if (!chargeId?.startsWith("pi_")) return { ok: false };
    }
    if (chargeId?.startsWith("pi_") && reference?.startsWith("patio:")) {
      const page = await this.call<{ data?: CheckoutSession[]; has_more?: boolean }>({
        op: "resolveSession", method: "GET",
        path: `/checkout/sessions?payment_intent=${pathId(chargeId)}`,
        headers: await this.authHeaders(),
      });
      const session = page.data?.[0];
      if (page.has_more !== false || page.data?.length !== 1 || !session?.id?.startsWith("cs_") ||
          session.payment_intent !== chargeId || session.metadata?.external_reference !== reference) return { ok: false };
      chargeId = session.id;
    }
    return { ok: true, eventId: event.id, kind: event.type, chargeId, externalReference: reference };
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

  /** Valida a cobrança em BRL e lê sua identidade e os valores usados na conferência. */
  private async assertRefundable(chargeId: string, amountCents: number | undefined): Promise<{
    readonly received: number; readonly refunded: number; readonly stripeChargeId: string;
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
    return { received, refunded, stripeChargeId: charge.id };
  }

  private nativeSplitDisabled(): never {
    throw new SplitCapabilityError("native_split_disabled_mvp");
  }

  private async authHeaders(): Promise<Readonly<Record<string, string>>> {
    const token = await this.readSecret("api_token");
    if (!token) throw new ProviderNotConfiguredError("Stripe api_token is not configured.");
    return { Authorization: `Bearer ${token}` };
  }

  private async call<T = unknown>(request: BillingHttpRequest): Promise<T> {
    const response = await this.client.request(request);
    if (response.status === 429) throw new ProviderRateLimitedError(response.retryAfterMs ?? 0);
    if (response.status === 401 || response.status === 403) throw new ProviderNotConfiguredError("Stripe rejected the configured credential.");
    if (response.status < 200 || response.status >= 300) throw new ProviderUnavailableError("Stripe returned an unavailable response.");
    return response.json<T>();
  }
}
