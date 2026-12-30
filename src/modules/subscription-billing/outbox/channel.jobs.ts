// B-ASS-08b · (c) — os EXECUTORES dos 4 jobs do canal (plano §3.8), puros e injetáveis: a composição de produção
// (channel.runtime.ts) e os testes passam os repositórios e as portas. Nenhum deles decide se o canal está ligado — quem
// chama (o handler do job) só os executa com `BILLING_PROVIDERS_ENABLED=true`; as portas são SÓ as dos provedores LIGADOS,
// então provedor desligado nunca é alcançado (R-OBX-4). O `fetch` acontece dentro das portas, nunca em transação (R-OBX-1).
// (c2): a perna da NOTA entra pelos mesmos 4 jobs — `invoice_issue`/`invoice_cancel` no dispatch, o webhook do provedor de
// nota no reconcile, a nota `pending` sem retorno no poll-pending e a `cancel_pending` no poll-settled.

import type { PatioChargeDispatchDeps } from "../../impound-payments/patio-charge.dispatch.js";
import { runPatioRecoveryTick, type PatioRecoveryTickDeps } from "../../impound-payments/impound-payment.recovery-tick.js";
import { createLogger } from "../../../infra/logging/logger.js";
import type { InvoiceProviderPort } from "../providers/invoice/invoice-provider.port.js";
import type { PaymentProviderPort } from "../providers/payment/payment-provider.port.js";
import { CHARGE_RULES } from "../charges/charge-rules.js";
import type { StatementChargeRepository } from "../charges/charges.repository.js";
import type { StatementInvoiceRepository } from "../invoices/invoices.repository.js";
import type { StatementRepository } from "../statements/statement.repository.js";
import type { StatementSettlementService } from "../statements/statement-settlement.service.js";
import type { WebhookEventRepository } from "../webhooks/webhook-events.repository.js";
import type { StatementRefRepository } from "../webhooks/statement-refs.repository.js";
import { PATIO_CHARGE_PROVIDER } from "../../impound-payments/patio-charge.dispatch.js";
import type { ImpoundSettlementPort, ResolvedImpoundPayment } from "../../impound-payments/impound-payment.types.js";
import {
  applyReconsultedChargeState,
  applyReconsultedInvoiceState,
  paymentPortForEvent,
  reconcileWebhookEvent,
  type ReconcileDeps,
  type ReconcileOutcome,
} from "../webhooks/reconcile.service.js";
import { InvoiceOutboxHandler, type InvoiceIssueContextResolver } from "./invoice.dispatch.js";
import { runInvoiceRecoverySweep } from "./invoice-sweep.js";
import { runDispatchOutbox, type DispatcherDeps, type DispatchRunResult } from "./outbox.dispatcher.js";
import type { OutboxRepository } from "./outbox.repository.js";

/** Evento `received` sem job há mais que isto é órfão (R-WH-8); cobrança `pending` (ou nota `pending`) há mais que isto é reconsultada. */
export const POLL_PENDING_STALE_MS = 30 * 60 * 1000;
/** Quanto tempo atrás o poll-pending procura cobranças ainda pendentes. */
export const POLL_PENDING_LOOKBACK_MS = 45 * 24 * 60 * 60 * 1000;
/** Janela de chargeback de cartão (G9): o poll-settled reconsulta o que foi confirmado nos últimos 120 dias. */
export const POLL_SETTLED_WINDOW_MS = 120 * 24 * 60 * 60 * 1000;

export type ChannelDeps = {
  readonly outbox: OutboxRepository;
  readonly events: WebhookEventRepository;
  readonly refs: StatementRefRepository;
  readonly charges: StatementChargeRepository;
  /** SÓ as portas dos provedores de PAGAMENTO LIGADOS. */
  readonly ports: Readonly<Record<string, PaymentProviderPort>>;
  readonly patioDispatch?: PatioChargeDispatchDeps;
  /** R-PRF-1 — OBRIGATÓRIO, como no `DispatcherDeps` (2º conserto do #522): o cliente no provedor vem do PERFIL
   * (`profileCustomerResolver`), nunca do payload; em produção, envolto em `persistingCustomerResolver` (G12). */
  readonly resolveCustomer: DispatcherDeps["resolveCustomer"];
  readonly settlement: StatementSettlementService;
  readonly statements: Pick<StatementRepository, "findStatement" | "transaction">;
  /** A perna da NOTA (c2): SÓ as portas dos provedores de nota LIGADOS, o repositório da nota e o contexto fiscal. Ausentes =
   * sem perna de nota (os `invoice_*` da outbox ficam visíveis como `provider_disabled`). */
  readonly invoicePorts?: Readonly<Record<string, InvoiceProviderPort>>;
  readonly invoices?: StatementInvoiceRepository;
  readonly resolveIssueContext?: InvoiceIssueContextResolver;
  readonly resolveExpectedCustomerId?: ReconcileDeps["resolveExpectedCustomerId"];
  readonly resolveKeepInvoice?: ReconcileDeps["resolveKeepInvoice"];
  /** B-LEG-M03-06a — a perna do PÁTIO: o consumidor fail-closed e o resolvedor do índice GLOBAL do pátio. Ausentes = sem
   * perna de pátio (os eventos `patio:` ficam `received` retomáveis, `pending_reconciliation`). */
  readonly impoundPayments?: ImpoundSettlementPort;
  readonly resolvePatioPort?: ReconcileDeps["resolvePatioPort"];
  readonly resolveImpoundPaymentReference?: (ref: string) => Promise<ResolvedImpoundPayment | null>;
  readonly holdVerifiedNotice?: ReconcileDeps["holdVerifiedNotice"];
  readonly expireImpoundPayments?: (tenantId: string, now: Date) => Promise<void>;
  readonly patioRecovery?: Omit<PatioRecoveryTickDeps, "now" | "reconcile">;
  /** B-ASS-08c2 (plano §4.5, §4.6): as organizações da plataforma (sem a de sistema), para a varredura da nota e o poll da
   * nota por organização. OBRIGATÓRIO: no caminho de produção a varredura sempre roda quando há perna de nota. */
  readonly listTenantIds: () => Promise<readonly string[]>;
  /** B-ASS-08c2 (plano §4.5): as intenções de nota que faltam numa organização, sob a trava de cada demonstrativo. */
  readonly invoiceRecovery: { recoverInvoiceIntents(tenantId: string, now: Date): Promise<{ readonly inserted: number }> };
  readonly onAudit: DispatcherDeps["onAudit"];
  readonly now?: () => Date;
};

const logger = createLogger();

function reconcileDepsOf(deps: ChannelDeps): ReconcileDeps {
  return {
    events: deps.events,
    refs: deps.refs,
    ports: deps.ports,
    ...(deps.patioDispatch ? { patioPorts: deps.patioDispatch.ports } : {}),
    ...(deps.resolvePatioPort ? { resolvePatioPort: deps.resolvePatioPort } : {}),
    settlement: deps.settlement,
    ...(deps.invoicePorts ? { invoicePorts: deps.invoicePorts } : {}),
    ...(deps.invoices ? { invoices: deps.invoices } : {}),
    ...(deps.resolveExpectedCustomerId ? { resolveExpectedCustomerId: deps.resolveExpectedCustomerId } : {}),
    ...(deps.resolveKeepInvoice ? { resolveKeepInvoice: deps.resolveKeepInvoice } : {}),
    ...(deps.impoundPayments ? { impoundPayments: deps.impoundPayments } : {}),
    ...(deps.resolveImpoundPaymentReference ? { resolveImpoundPaymentReference: deps.resolveImpoundPaymentReference } : {}),
    ...(deps.holdVerifiedNotice ? { holdVerifiedNotice: deps.holdVerifiedNotice } : {}),
    ...(deps.now ? { now: deps.now } : {}),
  };
}

function invoiceHandlerOf(deps: ChannelDeps): InvoiceOutboxHandler | undefined {
  if (!deps.invoicePorts || !deps.invoices || !deps.resolveIssueContext) return undefined;
  return new InvoiceOutboxHandler({ ports: deps.invoicePorts, invoices: deps.invoices, statements: deps.statements, resolveIssueContext: deps.resolveIssueContext });
}

/** `billing.dispatch-outbox`: claim–chamada–registro; a cobrança criada vira `subscription_statement_charges` (G11) e o
 * id do provedor entra no índice `billing_statement_refs` (para os polls a acharem). A nota entra pelo mesmo claim. */
export async function runBillingDispatch(deps: ChannelDeps): Promise<DispatchRunResult> {
  const invoices = invoiceHandlerOf(deps);
  deps.outbox.configureChargeOutcomeSink?.(async (charge, at) => {
    await deps.charges.insert(charge, at);
    await deps.refs.setExternalChargeId(charge.statementId, charge.externalChargeId, at);
  });
  // B-ASS-08c2 (plano §4.5): com perna de nota, a varredura de recuperação SEMPRE vai ao despacho (que a roda antes do claim).
  const invoiceSweep = invoices
    ? (now: Date) => runInvoiceRecoverySweep({ listTenantIds: deps.listTenantIds, sweepTenant: (tenantId, at) => deps.invoiceRecovery.recoverInvoiceIntents(tenantId, at), now })
    : undefined;
  const result = await runDispatchOutbox({
    repo: deps.outbox,
    ports: deps.ports,
    resolveCustomer: deps.resolveCustomer,
    ...(invoices ? { invoices } : {}),
    ...(invoiceSweep ? { invoiceSweep } : {}),
    onAudit: deps.onAudit, // [TRILHA-01]
    ...(deps.now ? { now: deps.now } : {}),
  });
  // A falha da varredura também vai à trilha persistida pelo `onAudit` (o repasse acima, `dispatch-audit.ts`; a
  // `P-ASS08-TRILHA-DO-DESPACHO-SEM-DESTINO` fechou no B-ASS-08c3); o log continua mostrando a falha na hora.
  for (const failure of result.invoiceSweep?.failures ?? []) logger.warn({ code: failure.code }, "billing.dispatch-outbox: a varredura da nota falhou; as emissões da rodada ficam adiadas");
  return result;
}

/** `billing.reconcile-webhook`: um evento aceito → reconsulta e efeito (R-WH-4/5) — de cobrança ou de nota. */
export async function runBillingReconcileEvent(deps: ChannelDeps, input: { provider: string; externalEventId: string }): Promise<ReconcileOutcome> {
  return reconcileWebhookEvent(reconcileDepsOf(deps), input);
}

export type PollResult = {
  readonly events: number;
  readonly charges: number;
  /** Notas reconsultadas (`pending` sem retorno no poll-pending; `cancel_pending` no poll-settled). */
  readonly invoices: number;
  readonly outcomes: Readonly<Partial<Record<ReconcileOutcome, number>>>;
  /** B-ASS-08c2 (plano §4.6): as organizações cuja perna de NOTA falhou nesta rodada (só o código); o laço seguiu. */
  readonly failures: readonly { readonly tenantId: string | null; readonly code: string }[];
};

function pollFailureCode(error: unknown): string {
  if (error && typeof error === "object") {
    const candidate = error as { code?: unknown; name?: unknown };
    if (typeof candidate.code === "string" && candidate.code) return candidate.code;
    if (typeof candidate.name === "string" && candidate.name) return candidate.name;
  }
  return "unknown_error";
}

/**
 * B-ASS-08c2 (plano §4.6) — a perna de NOTA dos dois polls, POR ORGANIZAÇÃO (não pelo índice de cobrança): a nota da
 * organização sem cobrança pelo provedor também é reconsultada, e a emitida depois da janela do índice também. Cada leitura roda
 * sob a RLS da própria organização; a falha de uma é isolada (vai a `failures`) e o laço segue. Só com provedor de nota ligado;
 * só notas de provedor LIGADO; `staleCutoffMs` = parada há tempo suficiente (`issuedAt ?? createdAt`, a régua de sempre).
 */
async function pollInvoicesByTenant(
  deps: ChannelDeps,
  tenantIds: readonly string[],
  status: "pending" | "cancel_pending",
  staleCutoffMs: number | undefined,
  count: (outcome: ReconcileOutcome) => void,
  failures: Array<{ readonly tenantId: string | null; readonly code: string }>,
): Promise<number> {
  const invoicePorts = deps.invoicePorts;
  const store = deps.invoices;
  if (!store || !invoicePorts || Object.keys(invoicePorts).length === 0) return 0;
  let reconsulted = 0;
  for (const tenantId of tenantIds) {
    try {
      for (const invoice of await store.listLiveForTenant(tenantId, status)) {
        if (!invoicePorts[invoice.provider]) continue;
        if (staleCutoffMs !== undefined && (invoice.issuedAt ?? invoice.createdAt).getTime() > staleCutoffMs) continue;
        count((await applyReconsultedInvoiceState(reconcileDepsOf(deps), { provider: invoice.provider, tenantId, statementId: invoice.statementId, externalRef: invoice.externalRef })).outcome);
        reconsulted += 1;
      }
    } catch (error) {
      failures.push({ tenantId, code: pollFailureCode(error) });
    }
  }
  return reconsulted;
}

/** A lista de organizações da perna de nota, só com provedor de nota ligado; a falha da enumeração vai a `failures`. */
async function invoicePollTenants(deps: ChannelDeps, failures: Array<{ readonly tenantId: string | null; readonly code: string }>): Promise<readonly string[]> {
  if (!deps.invoices || !deps.invoicePorts || Object.keys(deps.invoicePorts).length === 0) return [];
  try {
    return await deps.listTenantIds();
  } catch (error) {
    failures.push({ tenantId: null, code: pollFailureCode(error) });
    return [];
  }
}

/** `billing.poll-pending`: (a) evento `received` órfão há > 30 min (o job dele se perdeu — R-WH-8) é reconciliado; (b)
 * cobrança ainda `pending` num demonstrativo `closed`, sem evento há > 30 min, é reconsultada (webhook perdido); (c) nota
 * `pending` emitida há > 30 min sem retorno é reconsultada (webhook perdido; cobre a janela de 6 h do PlugNotas). */
export async function runBillingPollPending(
  deps: ChannelDeps,
  patioTenantCursor?: string,
): Promise<PollResult & { readonly patioTenantCursor?: string }> {
  const now = (deps.now ?? (() => new Date()))();
  const outcomes: Partial<Record<ReconcileOutcome, number>> = {};
  const count = (outcome: ReconcileOutcome) => (outcomes[outcome] = (outcomes[outcome] ?? 0) + 1);

  const failures: Array<{ readonly tenantId: string | null; readonly code: string }> = [];
  if (deps.expireImpoundPayments) {
    try {
      for (const tenantId of await deps.listTenantIds()) {
        try {
          await deps.expireImpoundPayments(tenantId, now);
        } catch (error) {
          failures.push({ tenantId, code: pollFailureCode(error) });
        }
      }
    } catch (error) {
      failures.push({ tenantId: null, code: pollFailureCode(error) });
    }
  }

  let events = 0;
  const reconcile = reconcileDepsOf(deps);
  for (const event of await deps.events.listStale(POLL_PENDING_STALE_MS, now)) {
    const resolveRecorded = reconcile.resolvePatioPort && event.externalReference?.startsWith("patio:");
    if (!resolveRecorded && !paymentPortForEvent(reconcile, event) && !deps.invoicePorts?.[event.provider]) continue;
    try {
      count(await reconcileWebhookEvent(reconcile, { provider: event.provider, externalEventId: event.externalEventId }));
      events += 1;
    } catch (error) {
      const patio = event.externalReference?.startsWith("patio:") ||
        (event.provider === PATIO_CHARGE_PROVIDER && event.externalReference === null);
      if (!patio) throw error;
      failures.push({ tenantId: event.resolvedTenantId, code: pollFailureCode(error) });
    }
  }

  let charges = 0;
  const staleCutoff = now.getTime() - POLL_PENDING_STALE_MS;
  for (const ref of await deps.refs.listWithCharge(new Date(now.getTime() - POLL_PENDING_LOOKBACK_MS))) {
    if (ref.createdAt.getTime() > staleCutoff) continue;
    const statement = await deps.statements.findStatement(ref.tenantId, ref.statementId);
    if (!statement) continue;
    if (ref.provider && ref.externalChargeId && deps.ports[ref.provider] && statement.status === "closed" && (await deps.charges.listByStatement(ref.tenantId, ref.statementId)).some((charge) => charge.provider === ref.provider && charge.externalChargeId === ref.externalChargeId && CHARGE_RULES[charge.status].payable)) { // [POLL-TABLE]
      count((await applyReconsultedChargeState(reconcileDepsOf(deps), { provider: ref.provider, tenantId: ref.tenantId, statementId: ref.statementId, chargeId: ref.externalChargeId })).outcome);
      charges += 1;
    }
  }
  const invoices = await pollInvoicesByTenant(deps, await invoicePollTenants(deps, failures), "pending", staleCutoff, count, failures); // [POLL-NOTA-ORGS]
  if (deps.patioRecovery) {
    try {
      const tenants = await deps.listTenantIds();
      const recovery = await runPatioRecoveryTick({
        ...deps.patioRecovery,
        now: deps.now ?? (() => new Date()),
        reconcile: async input => {
          const outcome = await reconcileWebhookEvent(reconcile, input);
          count(outcome);
          events += 1;
          return outcome;
        },
      }, tenants, patioTenantCursor);
      patioTenantCursor = recovery.tenantCursor;
      for (const failure of recovery.failures) {
        failures.push({ tenantId: failure.tenantId, code: pollFailureCode(failure.error) });
      }
    } catch (error) {
      failures.push({ tenantId: null, code: pollFailureCode(error) });
    }
  }
  return { events, charges, invoices, outcomes, failures, ...(patioTenantCursor ? { patioTenantCursor } : {}) };
}

/** Estados de cobrança que ainda podem virar chargeback/estorno tardio (G9). */
const SETTLED_STATES = new Set(["confirmed", "partially_refunded", "chargeback_disputed"]);

/** `billing.poll-settled`: reconsulta o que foi confirmado nos últimos 120 dias; `charged_back`/`refunded` achado sem
 * evento recebe o mesmo tratamento do webhook (G9). Idempotente: a reversão só tira o que ainda falta. Também conclui a
 * nota `cancel_pending` cujo webhook de cancelamento não veio. */
export async function runBillingPollSettled(deps: ChannelDeps): Promise<PollResult> {
  const now = (deps.now ?? (() => new Date()))();
  const outcomes: Partial<Record<ReconcileOutcome, number>> = {};
  const count = (outcome: ReconcileOutcome) => (outcomes[outcome] = (outcomes[outcome] ?? 0) + 1);
  let charges = 0;
  for (const ref of await deps.refs.listWithCharge(new Date(now.getTime() - POLL_SETTLED_WINDOW_MS))) {
    const statement = await deps.statements.findStatement(ref.tenantId, ref.statementId);
    if (!statement) continue;
    if (ref.provider && ref.externalChargeId && deps.ports[ref.provider] && SETTLED_STATES.has(statement.chargeStatus)) {
      count((await applyReconsultedChargeState(reconcileDepsOf(deps), { provider: ref.provider, tenantId: ref.tenantId, statementId: ref.statementId, chargeId: ref.externalChargeId })).outcome);
      charges += 1;
    }
  }
  const failures: Array<{ readonly tenantId: string | null; readonly code: string }> = [];
  const invoices = await pollInvoicesByTenant(deps, await invoicePollTenants(deps, failures), "cancel_pending", undefined, count, failures); // [POLL-NOTA-CANCEL]
  return { events: 0, charges, invoices, outcomes, failures };
}
