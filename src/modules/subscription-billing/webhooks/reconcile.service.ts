// B-ASS-08 · F5 — `billing.reconcile-webhook` (plano §3.8, §4.8 R-WH-4/5, R-SET-1). O CORPO do webhook NUNCA decide:
// o reconcile RECONSULTA o recurso no provedor e baixa pelo valor da reconsulta. A organização é resolvida pelo NOSSO
// `statement_id` via `billing_statement_refs` (NUNCA pelo payload); o `customer id` do provedor tem de bater com o
// perfil da organização, senão `rejected` sem baixa.
// B-ASS-08b (c2): o webhook do provedor de NOTA entra pela mesma porta — a `ref` `<statement_id>:<seq>` leva ao nosso
// `statement_id`, e a reconsulta (`getInvoice`) decide `authorized`/`rejected`/`cancelled`. A intenção de nota (`invoice_issue`
// na baixa, `invoice_cancel` na reversão) nasce DENTRO da transação do settlement (conserto da J-530), nunca aqui (R-INTX-10).

import type { InvoiceProviderPort } from "../providers/invoice/invoice-provider.port.js";
import { ProviderValidationError } from "../providers/http/billing-errors.js";
import type { ChargeLookup, PaymentProviderPort } from "../providers/payment/payment-provider.port.js";
import type { StatementInvoiceRepository } from "../invoices/invoices.repository.js";
import { sanitizeInvoiceError, statementIdOfInvoiceRef } from "../invoices/invoices.types.js";
import type { ProviderSource, StatementSettlementService } from "../statements/statement-settlement.service.js";
import type { WebhookEventRepository } from "./webhook-events.repository.js";
import type { BillingWebhookEvent } from "./webhook-events.types.js";
import type { StatementRefRepository } from "./statement-refs.repository.js";
import type { ImpoundSettlementPort, ResolvedImpoundPayment, TrustedImpoundPayment } from "../../impound-payments/impound-payment.types.js";
import { PATIO_CHARGE_PROVIDER } from "../../impound-payments/patio-charge.dispatch.js";

type PatioWebhookPort = Pick<PaymentProviderPort, "getCharge" | "resolvePatioNotice">;

export type ReconcileDeps = {
  readonly events: WebhookEventRepository;
  readonly refs: StatementRefRepository;
  /** Um adaptador por provedor de pagamento LIGADO (para a reconsulta). */
  readonly ports: Readonly<Record<string, PaymentProviderPort>>;
  readonly patioPorts?: Readonly<Record<string, PatioWebhookPort>>;
  readonly settlement: StatementSettlementService;
  /** A perna da NOTA: um adaptador por provedor de nota LIGADO e o repositório da nota (c2). */
  readonly invoicePorts?: Readonly<Record<string, InvoiceProviderPort>>;
  readonly invoices?: StatementInvoiceRepository;
  /** `tenant_billing_profiles.<provedor>_customer_id` — o cliente do provedor tem de bater (R-WH-5). */
  resolveExpectedCustomerId?: (tenantId: string, provider: string) => Promise<string | null>;
  /** A organização marcou "manter a nota" na reversão (N4, R-D) — default false. */
  resolveKeepInvoice?: (tenantId: string, statementId: string) => Promise<boolean>;
  /** A perna do PÁTIO (06a): o consumidor fail-closed que recebe o envelope CONFIÁVEL. Ausente → `pending_reconciliation`. */
  readonly impoundPayments?: ImpoundSettlementPort;
  /** Resolve `patio:<intentId>` → vínculo interno (dono → intenção) no índice GLOBAL do pátio (sem RLS, por desenho). */
  readonly resolvePatioPort?: (payment: ResolvedImpoundPayment, provider: string) => Promise<PaymentProviderPort | undefined>;
  readonly resolveImpoundPaymentReference?: (ref: string) => Promise<ResolvedImpoundPayment | null>;
  readonly holdVerifiedNotice?: (event: BillingWebhookEvent) => Promise<boolean>;
  readonly now?: () => Date;
};

export type ReconcileOutcome =
  | "settled"
  | "ignored"
  | "rejected"
  | "reversed"
  | "disputed"
  | "no_op"
  | "invoice_authorized"
  | "invoice_rejected"
  | "invoice_cancelled"
  | "pending_reconciliation";

function rawCustomerId(raw: Readonly<Record<string, unknown>>): string | null {
  const value = raw.customer ?? raw.customerId ?? raw.payer;
  return typeof value === "string" && value ? value : null;
}

/** R4/E1 — a tarifa do PROVEDOR (distinta da margem da plataforma) vem da reconsulta, pela porta ou pelo legado `raw.providerFeeCents`. Só é aceita
 * quando inteiro seguro não-negativo; ausência NUNCA vira zero. */
function validProviderFeeCents(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** Devolução ou contestação do Stripe recebida sem referência: o vínculo ainda depende da reconsulta. */
function awaitsPatioBinding(event: BillingWebhookEvent): boolean {
  return event.provider === PATIO_CHARGE_PROVIDER && event.externalReference === null;
}

export function paymentPortForEvent(deps: Pick<ReconcileDeps, "ports" | "patioPorts">, event: BillingWebhookEvent) {
  const ports = event.externalReference?.startsWith("patio:") || awaitsPatioBinding(event) ? deps.patioPorts ?? deps.ports : deps.ports;
  return ports[event.provider];
}

export async function reconcileWebhookEvent(deps: ReconcileDeps, input: { provider: string; externalEventId: string }): Promise<ReconcileOutcome> {
  let event = await deps.events.find(input.provider, input.externalEventId);
  if (!event) return "no_op";
  const bound = await bindPatioNotice(deps, event);
  if (typeof bound === "string") return bound;
  event = bound;
  if (await deps.holdVerifiedNotice?.(event)) return "pending_reconciliation";
  if (event.status !== "received") {
    if (event.status === "processed" && event.provider === PATIO_CHARGE_PROVIDER && event.externalReference?.startsWith("patio:") &&
        deps.impoundPayments?.reprojectTrustedImpoundPayment) {
      const port = paymentPortForEvent(deps, event);
      if (deps.resolvePatioPort || port) await reconcileImpoundEvent(deps, event, port);
    }
    return "no_op";
  }

  // Provedor de NOTA ligado: a referência é `<statement_id>:<seq>` e a reconsulta é da nota.
  if (deps.invoicePorts?.[input.provider]) return reconcileInvoiceEvent(deps, event);

  const port = paymentPortForEvent(deps, event);
  const isPatio = event.externalReference?.startsWith("patio:");
  if (isPatio && (deps.resolvePatioPort || port)) return reconcileImpoundEvent(deps, event, port);

  // Provedor não ligado: deixa `received` (o poll-pending retoma ao religar). Nada de baixa.
  if (!port) {
    await deps.events.markStatus(event.id, { error: "provider_not_enabled", incrementAttempts: true });
    return "no_op";
  }

  const statementId = event.externalReference;
  if (!statementId) {
    await deps.events.markStatus(event.id, { status: "ignored", error: "no_reference", incrementAttempts: true });
    return "ignored";
  }
  // R-WH-5: a organização vem do NOSSO índice, nunca do corpo.
  const ref = await deps.refs.resolve(statementId);
  if (!ref) {
    await deps.events.markStatus(event.id, { status: "ignored", error: "unresolved_reference", incrementAttempts: true });
    return "ignored";
  }
  if (!event.externalResourceId) {
    await deps.events.markStatus(event.id, { status: "ignored", error: "no_resource", incrementAttempts: true });
    return "ignored";
  }

  const applied = await applyReconsultedChargeState(deps, {
    provider: input.provider,
    tenantId: ref.tenantId,
    statementId,
    chargeId: event.externalResourceId,
  });
  const resolved = { resolvedTenantId: ref.tenantId, resolvedStatementId: statementId, incrementAttempts: true } as const;
  if (applied.outcome === "rejected") {
    await deps.events.markStatus(event.id, { status: "rejected", error: applied.reason ?? "rejected", ...resolved });
  } else if (applied.outcome === "ignored") {
    await deps.events.markStatus(event.id, { status: "ignored", error: applied.reason ?? "ignored", ...resolved });
  } else {
    await deps.events.markStatus(event.id, { status: "processed", ...resolved });
  }
  return applied.outcome;
}

/**
 * O ingresso não usa rede: guarda o que o aviso assinado disse. Aqui o job relê o evt_ no provedor, troca a intenção de
 * pagamento pela sessão da cobrança e descobre a referência da devolução e da contestação. O vínculo provado fica gravado
 * com a organização, e as próximas rodadas não repetem a releitura. Sem prova, o recibo segue `received`.
 */
async function bindPatioNotice(deps: ReconcileDeps, event: BillingWebhookEvent): Promise<BillingWebhookEvent | ReconcileOutcome> {
  const reference = event.externalReference;
  if (event.provider !== PATIO_CHARGE_PROVIDER || event.status !== "received" || event.provenance !== "webhook" ||
      event.resolvedTenantId !== null || (reference !== null && !reference.startsWith("patio:")) ||
      (reference !== null && event.externalResourceId?.startsWith("cs_"))) return event;
  const known = reference !== null ? await deps.resolveImpoundPaymentReference?.(reference) : undefined;
  if (known === null) return event;
  const port = known && deps.resolvePatioPort
    ? await deps.resolvePatioPort(known, event.provider)
    : paymentPortForEvent(deps, event);
  if (!port?.resolvePatioNotice) return reference === null ? "pending_reconciliation" : event;
  const binding = await port.resolvePatioNotice(event.externalEventId, reference ?? undefined);
  if (binding.kind === "foreign") {
    await deps.events.markStatus(event.id, { status: "ignored", error: "no_reference", incrementAttempts: true });
    return "ignored";
  }
  if (binding.kind === "mismatch") {
    await deps.events.markStatus(event.id, { status: "rejected", error: "reference_mismatch", incrementAttempts: true });
    return "rejected";
  }
  if (binding.kind !== "bound") return "pending_reconciliation";
  const owner = await deps.resolveImpoundPaymentReference?.(binding.externalReference);
  return await deps.events.markStatus(event.id, {
    externalReference: binding.externalReference,
    externalResourceId: binding.resourceId,
    ...(owner ? { resolvedTenantId: owner.tenantId } : {}),
  }) ?? event;
}

/** A perna do PÁTIO (06a): `patio:<intentId>` → vínculo interno → reconsulta server-side → consumidor do pátio (R3.6/R4.5).
 * O corpo NUNCA decide (R-WH-4): o valor e a tarifa vêm da reconsulta; a organização vem do NOSSO índice (R-WH-5). Sem o
 * consumidor do pátio, o recibo fica `received` retomável (fail-closed), SEM efeito financeiro. */
async function reconcileImpoundEvent(deps: ReconcileDeps, event: BillingWebhookEvent, configuredPort?: PatioWebhookPort): Promise<ReconcileOutcome> {
  // Sem o consumidor do pátio (05b ainda ausente), nada a aplicar: fica `received` retomável (zero efeito financeiro).
  if (!deps.impoundPayments) return "pending_reconciliation";
  const replay = event.status === "processed";
  const reference = event.externalReference;
  if (!reference) {
    await deps.events.markStatus(event.id, { status: "ignored", error: "no_reference", incrementAttempts: true });
    return "ignored";
  }
  const resolved = deps.resolveImpoundPaymentReference ? await deps.resolveImpoundPaymentReference(reference) : null;
  if (!resolved) {
    if (!replay) await deps.events.markStatus(event.id, { status: "rejected", error: "unresolved_reference", incrementAttempts: true });
    return "rejected";
  }
  if (replay && event.resolvedTenantId !== resolved.tenantId) return "no_op";
  if (!event.externalResourceId) {
    if (!replay) await deps.events.markStatus(event.id, { status: "ignored", error: "no_resource", incrementAttempts: true });
    return "ignored";
  }
  const port = deps.resolvePatioPort ? await deps.resolvePatioPort(resolved, event.provider) : configuredPort;
  if (!port) return "pending_reconciliation";

  // R-WH-4: RECONSULTA — o corpo nunca decide (o provedor responde o estado e o valor que guardou).
  const stripe = event.provider === PATIO_CHARGE_PROVIDER;
  let lookup: ChargeLookup;
  try {
    lookup = stripe
      ? await port.getCharge(event.externalResourceId, { externalReference: reference, externalEventId: event.externalEventId })
      : await port.getCharge(event.externalResourceId);
  } catch (error) {
    if (stripe && error instanceof ProviderValidationError) return "pending_reconciliation";
    throw error;
  }
  const fee = validProviderFeeCents(lookup.providerFeeCents) ?? validProviderFeeCents(lookup.raw.providerFeeCents);
  const raw = lookup.raw;
  const providerPaidAt = lookup.paidAt ? new Date(lookup.paidAt) : undefined;
  if (stripe && (raw.externalReference !== reference || raw.id !== event.externalResourceId ||
      typeof raw.providerIntentId !== "string" || !raw.providerIntentId.startsWith("pi_"))) return "pending_reconciliation";
  const trusted: TrustedImpoundPayment = {
    tenantId: resolved.tenantId,
    intentId: resolved.intentId,
    provider: event.provider,
    externalEventId: event.externalEventId,
    externalResourceId: event.externalResourceId,
    receivedAt: event.receivedAt,
    ...(stripe ? {
      chargeStatus: lookup.status,
      refundedCents: lookup.refundedCents,
      refunds: lookup.refunds,
      disputed: lookup.disputed,
      disputeId: lookup.disputeId,
      disputedCents: lookup.disputedCents,
      disputedAt: lookup.disputedAt,
      disputeResult: lookup.disputeResult,
      disputeMovements: lookup.disputeMovements,
    } : {}),
    ...(providerPaidAt && Number.isFinite(providerPaidAt.getTime()) ? { providerPaidAt } : {}),
    ...(stripe && typeof raw.providerIntentId === "string" ? {
      stripeCharge: {
        intentId: raw.providerIntentId,
        chargeId: typeof raw.providerChargeId === "string" ? raw.providerChargeId : undefined,
        ...(typeof raw.providerSessionId === "string" ? { sessionId: raw.providerSessionId } : {}),
        method: typeof raw.method === "string" ? raw.method : undefined,
        ledgerReference: typeof raw.ledgerReference === "string" ? raw.ledgerReference : undefined,
        feeMovementId: typeof raw.feeMovementId === "string" ? raw.feeMovementId : undefined,
        ...(providerPaidAt && Number.isFinite(providerPaidAt.getTime()) && typeof raw.previousCapturedCents === "number"
          ? { previousCapturedCents: raw.previousCapturedCents } : {}),
        ...(typeof raw.capturedOnEventCents === "number" ? { capturedOnEventCents: raw.capturedOnEventCents } : {}),
        adjustmentPending: raw.adjustmentPending !== false,
      },
    } : {}),
    ...(typeof lookup.paidCents === "number" ? { paidCents: lookup.paidCents } : {}),
    ...(fee === undefined ? {} : { providerFeeCents: fee }),
  };
  const adjustment = stripe && (raw.adjustmentPending === true || lookup.disputeId !== undefined ||
    lookup.disputed === true || (lookup.refundedCents !== undefined && lookup.refundedCents > 0) ||
    lookup.status === "refunded" || lookup.status === "partially_refunded" ||
    lookup.status === "chargeback_disputed" || lookup.status === "charged_back");
  // Uma tarifa comprovada pode ser reparada no ato já gravado enquanto o ajuste segue pendente.
  if (adjustment && fee !== undefined && trusted.stripeCharge?.feeMovementId) {
    await deps.impoundPayments.reprojectTrustedImpoundPayment?.(trusted);
  }
  if (replay && !adjustment) {
    await deps.impoundPayments.reprojectTrustedImpoundPayment?.(trusted);
    return "no_op";
  }
  const impoundOutcome = adjustment
    ? await deps.impoundPayments.reconcileTrustedImpoundPaymentAdjustment?.(trusted) ?? "pending_reconciliation"
    : await deps.impoundPayments.reconcileTrustedImpoundPayment(trusted);
  if (replay) return "no_op";
  if (impoundOutcome === "pending_reconciliation") return "pending_reconciliation";
  const resolvedMeta = { resolvedTenantId: resolved.tenantId, incrementAttempts: true } as const;
  if (impoundOutcome === "rejected") {
    await deps.events.markStatus(event.id, { status: "rejected", error: "rejected", ...resolvedMeta });
    return "rejected";
  }
  if (impoundOutcome === "ignored") {
    await deps.events.markStatus(event.id, { status: "ignored", error: "ignored", ...resolvedMeta });
    return "ignored";
  }
  // `applied` → `processed` (o recibo global só tem o léxico de demonstrativo; a aplicação financeira é da 05b).
  await deps.events.markStatus(event.id, { status: "processed", ...resolvedMeta });
  return "settled";
}

/** O webhook da NOTA: `ref = <statement_id>:<seq>` → o NOSSO demonstrativo pelo índice (R-WH-5) → reconsulta (R-WH-4). */
async function reconcileInvoiceEvent(deps: ReconcileDeps, event: BillingWebhookEvent): Promise<ReconcileOutcome> {
  const externalRef = event.externalReference;
  if (!externalRef) {
    await deps.events.markStatus(event.id, { status: "ignored", error: "no_reference", incrementAttempts: true });
    return "ignored";
  }
  const statementId = statementIdOfInvoiceRef(externalRef);
  if (!statementId) {
    await deps.events.markStatus(event.id, { status: "ignored", error: "invalid_reference", incrementAttempts: true });
    return "ignored";
  }
  const ref = await deps.refs.resolve(statementId);
  if (!ref) {
    await deps.events.markStatus(event.id, { status: "ignored", error: "unresolved_reference", incrementAttempts: true });
    return "ignored";
  }
  const applied = await applyReconsultedInvoiceState(deps, { provider: event.provider, tenantId: ref.tenantId, statementId, externalRef });
  const resolved = { resolvedTenantId: ref.tenantId, resolvedStatementId: statementId, incrementAttempts: true } as const;
  if (applied.outcome === "ignored" || applied.outcome === "no_op") {
    await deps.events.markStatus(event.id, { status: "ignored", error: applied.reason ?? "ignored", ...resolved });
  } else {
    await deps.events.markStatus(event.id, { status: "processed", ...resolved });
  }
  return applied.outcome;
}

/**
 * A MÁQUINA DE ESTADO DA RECONSULTA — uma só para o webhook, o `poll-pending` e o `poll-settled` (plano §3.8: estado
 * achado sem evento recebe "o mesmo tratamento do webhook"). Reconsulta o provedor (o corpo nunca decide, R-WH-4), confere o
 * cliente do provedor contra o da organização (R-WH-5) e aplica: pago → baixa monotônica; chargeback → reversão (e
 * `invoice_cancel` se a nota estiver autorizada); estorno → reversão; disputa → `chargeback_disputed`. Idempotente: repetir a
 * mesma reconsulta não muda nada (baixa monotônica, reversão limitada ao que falta, disputa é atribuição).
 */
export async function applyReconsultedChargeState(
  deps: Pick<ReconcileDeps, "ports" | "settlement" | "resolveExpectedCustomerId" | "resolveKeepInvoice" | "now">,
  input: { readonly provider: string; readonly tenantId: string; readonly statementId: string; readonly chargeId: string },
): Promise<{ readonly outcome: ReconcileOutcome; readonly reason?: string }> {
  const now = deps.now ?? (() => new Date());
  const port = deps.ports[input.provider];
  if (!port) return { outcome: "no_op", reason: "provider_not_enabled" };
  const source = input.provider as ProviderSource;

  // R-WH-4: RECONSULTA — o corpo não decide. A baixa/reversão usa o estado e o valor BRUTO da reconsulta.
  const lookup = await port.getCharge(input.chargeId);

  // R-WH-5: o cliente do provedor tem de ser o da organização dona do demonstrativo (vale antes de qualquer efeito).
  const expected = deps.resolveExpectedCustomerId ? await deps.resolveExpectedCustomerId(input.tenantId, input.provider) : null;
  const rawCustomer = rawCustomerId(lookup.raw);
  if (expected && rawCustomer && rawCustomer !== expected) return { outcome: "rejected", reason: "customer_mismatch" };
  // C2-A4 (conserto da J-530): a cobrança reconsultada tem de ser DESTE demonstrativo — o único criador manda
  // `externalReference = statementId`, e o provedor devolve o que guardou. Sem a referência, ou com outra, nada se aplica.
  // [WH-5]
  const rawRef = typeof lookup.raw.externalReference === "string" ? lookup.raw.externalReference : null; if (rawRef !== input.statementId) return { outcome: "rejected", reason: rawRef ? "reference_mismatch" : "reference_missing" };

  const keepInvoice = async () => (deps.resolveKeepInvoice ? deps.resolveKeepInvoice(input.tenantId, input.statementId) : false);
  // A reconsulta de estorno/chargeback pode não trazer valor: o teto é o pagamento (a reversão limita ao que falta).
  const reversalCeiling = typeof lookup.paidCents === "number" && lookup.paidCents > 0 ? lookup.paidCents : Number.MAX_SAFE_INTEGER;

  // Chargeback FINAL (R-CB-1): reverte; o `invoice_cancel` da nota viva nasce na transação da reversão (R-SET-2).
  if (lookup.status === "charged_back") {
    await deps.settlement.applyReversal({
      tenantId: input.tenantId,
      statementId: input.statementId,
      externalChargeId: input.chargeId,
      reversedCents: reversalCeiling,
      kind: "chargeback",
      keepInvoice: await keepInvoice(),
      now: now(),
    });
    return { outcome: "reversed" };
  }

  // Estorno confirmado (R-CB-1): reverte pelo valor da reconsulta (ou pelo pagamento, se ela não trouxer valor).
  if (lookup.status === "refunded") {
    await deps.settlement.applyReversal({
      tenantId: input.tenantId,
      statementId: input.statementId,
      externalChargeId: input.chargeId,
      reversedCents: reversalCeiling,
      kind: "refund",
      keepInvoice: await keepInvoice(),
      now: now(),
    });
    return { outcome: "reversed" };
  }

  // D3/R-CB-2: disputa em aberto não derruba "em dia" nem cancela nota; só marca `chargeback_disputed`.
  if (lookup.status === "chargeback_disputed") {
    await deps.settlement.markChargebackDisputed({ tenantId: input.tenantId, statementId: input.statementId, now: now() });
    return { outcome: "disputed" };
  }

  const paysNow = (lookup.status === "paid" || lookup.status === "partially_paid") && typeof lookup.paidCents === "number" && lookup.paidCents > 0;
  if (!paysNow) return { outcome: "ignored", reason: `reconsult_${lookup.status}` };

  await deps.settlement.settle({
    tenantId: input.tenantId,
    statementId: input.statementId,
    source,
    externalChargeId: input.chargeId,
    paidCents: lookup.paidCents!,
    method: null,
    now: now(),
  });
  // R-SET-2: ficou `paid` → o `invoice_issue` já nasceu na transação da baixa (DURÁVEL; idempotente por `invoice_issue:<id>:1`).
  return { outcome: "settled" };
}

/**
 * A RECONSULTA DA NOTA — uma só para o webhook do provedor de nota, o `poll-pending` (nota `pending` sem retorno) e o
 * `poll-settled` (`cancel_pending` sem o webhook de cancelamento). O corpo do webhook nunca decide (R-WH-4): `getInvoice`
 * pela nossa `ref`. `authorized` só avança a partir de `pending` (uma `cancel_pending` não volta); `rejected` só de
 * `pending`; `cancelled` fecha qualquer estado. Idempotente.
 */
export async function applyReconsultedInvoiceState(
  deps: Pick<ReconcileDeps, "invoicePorts" | "invoices" | "now">,
  input: { readonly provider: string; readonly tenantId: string; readonly statementId: string; readonly externalRef: string },
): Promise<{ readonly outcome: ReconcileOutcome; readonly reason?: string }> {
  const port = deps.invoicePorts?.[input.provider];
  if (!port || !deps.invoices) return { outcome: "no_op", reason: "provider_not_enabled" };
  const invoice = await deps.invoices.findByRef(input.tenantId, input.provider, input.externalRef);
  if (!invoice || invoice.statementId !== input.statementId) return { outcome: "ignored", reason: "unknown_invoice" };
  const now = (deps.now ?? (() => new Date()))();

  // R-WH-4: RECONSULTA — o corpo não decide.
  const lookup = await port.getInvoice(input.externalRef);
  if (lookup.status === "authorized") {
    if (invoice.status === "pending") {
      await deps.invoices.markAuthorized(
        input.tenantId,
        invoice.id,
        {
          ...(lookup.number ? { number: lookup.number } : {}),
          ...(lookup.verificationCode ? { verificationCode: lookup.verificationCode } : {}),
          ...(lookup.pdfUrl ? { pdfUrl: lookup.pdfUrl } : {}),
          ...(lookup.xmlUrl ? { xmlUrl: lookup.xmlUrl } : {}),
          pdfSource: port.describe().pdfSource,
        },
        now,
      );
    }
    return { outcome: "invoice_authorized" };
  }
  if (lookup.status === "rejected") {
    if (invoice.status === "pending") await deps.invoices.markRejected(input.tenantId, invoice.id, sanitizeInvoiceError(lookup.errors), now);
    return { outcome: "invoice_rejected" };
  }
  if (lookup.status === "cancelled") {
    if (invoice.status !== "cancelled") await deps.invoices.markCancelled(input.tenantId, invoice.id, now);
    return { outcome: "invoice_cancelled" };
  }
  return { outcome: "ignored", reason: `reconsult_${lookup.status}` };
}
