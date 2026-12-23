import { createHmac, timingSafeEqual } from "node:crypto";

import {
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

type StripeBalanceTransaction = { readonly fee?: number; readonly currency?: string };

type StripeCharge = {
  readonly amount_refunded?: number;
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

function paymentMethod(method: PaymentMethod): string {
  return method === "credit_card" || method === "debit_card" ? "card" : method;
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
  ) {}

  async ensureCustomer(profile: CustomerProfile): Promise<{ readonly customerId: string }> {
    const customer = await this.call<{ readonly id: string }>({
      op: "ensureCustomer.create",
      method: "POST",
      path: "/customers",
      headers: await this.authHeaders(),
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
    if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) {
      throw new ProviderValidationError("Invalid charge amount.");
    }
    const intent = await this.call<StripeIntent>({
      op: "createCharge",
      method: "POST",
      path: "/payment_intents",
      headers: {
        ...(await this.authHeaders()),
        "Idempotency-Key": input.idempotencyKey ?? input.externalReference,
      },
      formBody: {
        amount: String(input.amountCents),
        currency: "brl",
        customer: input.customerId,
        "metadata[external_reference]": input.externalReference,
        "payment_method_types[0]": paymentMethod(input.method),
      },
      cardTimeout: input.method === "credit_card",
    });
    return { chargeId: intent.id, status: stripeStatusToOurs(intent.status ?? "") };
  }

  async getCharge(chargeId: string): Promise<ChargeLookup> {
    const intent = await this.call<StripeIntent>({
      op: "getCharge",
      method: "GET",
      path: `/payment_intents/${pathId(chargeId)}?expand[]=latest_charge.balance_transaction`,
      headers: await this.authHeaders(),
    });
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
      raw: { id: intent.id, status: intent.status ?? "unknown" },
    };
  }

  async listChargesByExternalReference(ref: string): Promise<readonly ExternalChargeCandidate[]> {
    if (!/^[A-Za-z0-9:_-]{1,120}$/.test(ref)) throw new ProviderValidationError("Invalid external reference.");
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

  async cancelCharge(chargeId: string): Promise<{ readonly chargeId: string; readonly status: ChargeStatus }> {
    const intent = await this.call<StripeIntent>({
      op: "cancelCharge",
      method: "POST",
      path: `/payment_intents/${pathId(chargeId)}/cancel`,
      headers: await this.authHeaders(),
      formBody: {},
    });
    return { chargeId: intent.id, status: stripeStatusToOurs(intent.status ?? "") };
  }

  async refund(chargeId: string, amountCents?: number): Promise<{ readonly chargeId: string; readonly status: ChargeStatus }> {
    if (amountCents !== undefined && !isPositiveCents(amountCents)) {
      throw new ProviderValidationError("Invalid refund amount.");
    }
    const remaining = await this.assertRefundable(chargeId, amountCents);
    const refund = await this.call<{ readonly payment_intent?: string; readonly status?: string }>({
      op: "refund",
      method: "POST",
      path: "/refunds",
      headers: await this.authHeaders(),
      formBody: {
        payment_intent: chargeId,
        ...(amountCents === undefined ? {} : { amount: String(amountCents) }),
      },
    });
    const settled: ChargeStatus = amountCents !== undefined && amountCents < remaining ? "partially_refunded" : "refunded";
    return { chargeId: refund.payment_intent ?? chargeId, status: refund.status === "succeeded" ? settled : "unknown" };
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
    try {
      const event = JSON.parse(input.rawBody) as { id?: string; type?: string; data?: { object?: StripeIntent } };
      return {
        ok: true,
        eventId: event.id,
        kind: event.type,
        chargeId: event.data?.object?.id,
        externalReference: event.data?.object?.metadata?.external_reference,
      };
    } catch {
      return { ok: false };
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
    return ["pix", "credit_card", "debit_card", "boleto"];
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

  /**
   * Relê a cobrança antes do reembolso e recusa o que passar do saldo ainda não reembolsado. Os parciais anteriores
   * vêm de `amount_refunded`. Devolve o saldo restante. Entre esta leitura e o POST o
   * Stripe continua sendo a autoridade sobre o saldo.
   */
  private async assertRefundable(chargeId: string, amountCents: number | undefined): Promise<number> {
    const intent = await this.call<StripeIntent>({
      op: "refund.getCharge",
      method: "GET",
      path: `/payment_intents/${pathId(chargeId)}?expand[]=latest_charge`,
      headers: await this.authHeaders(),
    });
    if (intent.currency !== "brl") throw new ProviderValidationError("Unsupported refund currency.");
    const received = intent.amount_received;
    if (!isPositiveCents(received)) throw new ProviderValidationError("The charge has no received amount to refund.");
    const charge = intent.latest_charge;
    const refunded = typeof charge === "object" && charge !== null ? charge.amount_refunded : undefined;
    if (refunded === undefined || !Number.isSafeInteger(refunded) || refunded < 0) {
      throw new ProviderValidationError("The refunded amount of the charge is unknown.");
    }
    const remaining = received - refunded;
    if (remaining <= 0 || (amountCents !== undefined && amountCents > remaining)) {
      throw new ProviderValidationError("The refund exceeds the remaining amount.");
    }
    return remaining;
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
