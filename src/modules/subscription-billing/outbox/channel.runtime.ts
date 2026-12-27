// B-ASS-08b · (c) — a composição de PRODUÇÃO das dependências dos jobs do canal. Repositórios Prisma (tenant-scoped sob RLS,
// F11) no modo `prisma`, dublês no modo memória. As portas são SÓ as dos provedores LIGADOS (pagamento e nota), com o cofre
// disponível e o canal ligado por env — defesa em profundidade além do handler (R-OBX-4). Nunca grava `enabled = true`.

import { env } from "../../../config/env.js";
import { InMemoryChargeIntentRepository, type ChargeIntentRepository } from "../charges/charge-intent.repository.js";
import { profileCustomerResolver } from "../charges/charge-request.service.js";
import { InMemoryStatementChargeRepository, type StatementChargeRepository } from "../charges/charges.repository.js";
import { InMemoryProviderCustomerStore, persistingCustomerResolver, type ProviderCustomerStore } from "../charges/provider-customer.store.js";
import { InMemoryStatementInvoiceRepository, type StatementInvoiceRepository } from "../invoices/invoices.repository.js";
import { billingHttpClientFromEnv } from "../providers/http/billing-http.client.js";
import { createFocusNfeAdapter } from "../providers/invoice/focusnfe/index.js";
import type { InvoiceProviderPort } from "../providers/invoice/invoice-provider.port.js";
import { createStripeAdapter } from "../providers/payment/stripe/index.js";
import { createAsaasAdapter } from "../providers/payment/asaas/index.js";
import type { PaymentProviderPort } from "../providers/payment/payment-provider.port.js";
import { missingFiscalFields } from "../providers/provider-config.service.js";
import { getProviderCatalogEntry } from "../providers/provider.catalog.js";
import { createDefaultStatementRuntime, type StatementRuntime } from "../statements/statement.factory.js";
import { InMemoryStatementRepository, type StatementRepository } from "../statements/statement.repository.js";
import { StatementSettlementService } from "../statements/statement-settlement.service.js";
import { createDefaultVaultRuntime, type VaultRuntime } from "../vault/vault.factory.js";
import type { WebhookEventRepository } from "../webhooks/webhook-events.repository.js";
import { InMemoryStatementRefRepository, type StatementRefRepository } from "../webhooks/statement-refs.repository.js";
import { memoryWebhookEvents } from "../webhooks/webhook-runtime.js";
import type { ChannelDeps } from "./channel.jobs.js";
import { invoiceIntentsNow, invoiceProvidersOn, paymentProviderOn } from "./channel-state.js";
import { taxProfileFromSettings, type InvoiceIssueContextResolver } from "./invoice.dispatch.js";
import { InMemoryOutboxRepository, type OutboxRepository } from "./outbox.repository.js";
import { createPersistedDispatchAuditSink } from "./dispatch-audit.js";
import { PATIO_CHARGE_PROVIDER } from "../../impound-payments/patio-charge.dispatch.js";
import { createImpoundSettlementAdapter } from "../../impound-payments/impound-payment.provider-event.js";
import { runImpoundPaymentExpiry } from "../../impound-payments/impound-payment.expiry.js";
import { createPrismaImpoundPaymentRepository } from "../../impound-payments/impound-payment-prisma.repository.js";
import { applyOnlinePayment, bindingMatches, type OnlinePaymentInput } from "../../impound-payments/impound-payment.online-apply.js";
import type { ImpoundPaymentIntent, ResolvedImpoundPayment, TrustedImpoundPayment } from "../../impound-payments/impound-payment.types.js";
import type { SettlementUnitRunner } from "../../charging/charge.types.js";

/** As portas dos provedores de PAGAMENTO ligados. Canal desligado ou cofre indisponível → nenhuma. B-ASS-08c1b (P4): o
 * predicado "ligado" é o de `paymentProviderOn` (`channel-state.ts`), o MESMO que a rota `/charge` usa. */
export async function enabledPaymentPorts(vault: VaultRuntime): Promise<Record<string, PaymentProviderPort>> {
  const on = await paymentProviderOn(vault);
  if (!on) return {};
  // Portão 1 + 1: só o Asaas tem adaptador ligado neste pacote (Mercado Pago é do B-ASS-15).
  return { asaas: createAsaasAdapter(billingHttpClientFromEnv(on.provider, on.environment), vault.vault) };
}

/** O pátio usa a conta Stripe da plataforma, com a configuração da rodada. */
export async function enabledPatioPaymentPorts(vault: VaultRuntime): Promise<Record<string, PaymentProviderPort>> {
  if (!env.BILLING_PROVIDERS_ENABLED || vault.vault.status() !== "available") return {};
  const config = await vault.configs.get(PATIO_CHARGE_PROVIDER);
  if (!config?.enabled) return {};
  return { stripe: createStripeAdapter(billingHttpClientFromEnv(PATIO_CHARGE_PROVIDER, config.environment), vault.vault) };
}

/** B-ASS-08c1b (P4): o repositório do PEDIDO de cobrança, nos dois modos — a rota `/charge` chama só `requestChargeCreate`
 * sobre ele. No modo memória, compõe os MESMOS dublês dos jobs (o demonstrativo, as cobranças, a fila e o índice). */
export async function createChargeIntentRepository(): Promise<ChargeIntentRepository> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    const statements = (await createDefaultStatementRuntime()).repository;
    const repos = await repositories(statements);
    if (
      !(statements instanceof InMemoryStatementRepository) ||
      !(repos.charges instanceof InMemoryStatementChargeRepository) ||
      !(repos.outbox instanceof InMemoryOutboxRepository) ||
      !(repos.refs instanceof InMemoryStatementRefRepository)
    ) {
      throw new Error("charge_intent_memory_composition_mismatch");
    }
    return new InMemoryChargeIntentRepository({ statements, charges: repos.charges, outbox: repos.outbox, refs: repos.refs });
  }
  const [{ prisma }, { PrismaChargeIntentRepository }] = await Promise.all([import("../../../database/prisma.js"), import("../charges/charge-intent.prisma.js")]);
  return new PrismaChargeIntentRepository(prisma);
}

/** As portas dos provedores de NOTA ligados. Canal desligado ou cofre indisponível → nenhuma. B-ASS-08c2 (§4.1 item 1): o
 * predicado "ligado" é o de `invoiceProvidersOn` (`channel-state.ts`), o MESMO que a intenção de nota usa; aqui só se montam
 * os adaptadores. */
export async function enabledInvoicePorts(vault: VaultRuntime): Promise<Record<string, InvoiceProviderPort>> {
  const on = await invoiceProvidersOn(vault);
  if (on.length === 0) return {};
  const configs = await vault.configs.list();
  const ports: Record<string, InvoiceProviderPort> = {};
  for (const provider of on) {
    const config = configs.find((candidate) => candidate.provider === provider && candidate.enabled);
    if (!config) continue;
    // Portão 1 + 1: só o Focus NFe tem adaptador ligado neste pacote (NFE.io e PlugNotas são do B-ASS-15).
    if (provider === "focusnfe") ports.focusnfe = createFocusNfeAdapter(billingHttpClientFromEnv(provider, config.environment), vault.vault);
  }
  return ports;
}

type Repositories = {
  readonly outbox: OutboxRepository;
  readonly events: WebhookEventRepository;
  readonly refs: StatementRefRepository;
  readonly charges: StatementChargeRepository;
  readonly invoices: StatementInvoiceRepository;
  /** G12 — o cliente no provedor, guardado no perfil depois do `ensureCustomer`. */
  readonly customers: ProviderCustomerStore;
};

let memory: Omit<Repositories, "events"> | undefined;

/** Só para testes: zera os dublês do modo memória. */
export function resetChannelRuntimeForTests(): void {
  memory = undefined;
}

async function repositories(statements: StatementRepository): Promise<Repositories> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    if (!memory) {
      const charges = new InMemoryStatementChargeRepository();
      memory = {
        // R-OBX-5 (2º conserto do #522): o dublê nasce com o leitor do demonstrativo — o mesmo repositório da baixa — e com a
        // cobrança viva da própria tabela de cobranças; o `totalCents` é o V da adoção (E6′/E7′).
        outbox: new InMemoryOutboxRepository({
          readStatement: async (tenantId, statementId) => {
            const statement = await statements.findStatement(tenantId, statementId);
            if (!statement) return undefined;
            const live = await charges.findLive(tenantId, statementId);
            return { status: statement.status, reopenedAt: statement.reopenedAt, totalCents: statement.totalCents, paidCents: statement.paidCents, hasLiveCharge: live !== undefined, providerPayments: (await statements.listPayments(tenantId, statementId)).map((payment) => ({ source: payment.source, externalChargeId: payment.externalChargeId })) };
          },
        }),
        refs: new InMemoryStatementRefRepository(),
        charges,
        invoices: new InMemoryStatementInvoiceRepository(statements),
        customers: new InMemoryProviderCustomerStore(),
      };
    }
    // Conserto da J-530: o dublê do demonstrativo grava a intenção de nota "na transação" (buffer até o fim do trabalho).
    if (statements instanceof InMemoryStatementRepository) statements.attachChannelStores({ outbox: memory.outbox as InMemoryOutboxRepository, invoices: memory.invoices, charges: memory.charges as InMemoryStatementChargeRepository, refs: memory.refs as InMemoryStatementRefRepository });
    return { ...memory, events: memoryWebhookEvents() };
  }
  const [
    { prisma },
    { PrismaOutboxRepository },
    { PrismaWebhookEventRepository },
    { PrismaStatementRefRepository },
    { PrismaStatementChargeRepository },
    { PrismaStatementInvoiceRepository },
    { PrismaProviderCustomerStore },
  ] = await Promise.all([
    import("../../../database/prisma.js"),
    import("./outbox.prisma.js"),
    import("../webhooks/webhook-events.prisma.js"),
    import("../webhooks/statement-refs.prisma.js"),
    import("../charges/charges.prisma.js"),
    import("../invoices/invoices.prisma.js"),
    import("../charges/provider-customer.prisma.js"),
  ]);
  return {
    outbox: new PrismaOutboxRepository(prisma),
    events: new PrismaWebhookEventRepository(prisma),
    refs: new PrismaStatementRefRepository(prisma),
    charges: new PrismaStatementChargeRepository(prisma),
    invoices: new PrismaStatementInvoiceRepository(prisma),
    customers: new PrismaProviderCustomerStore(prisma),
  };
}

/** O contexto fiscal da emissão (plano §4.7/§4.8; decisão do orquestrador de 09/11): emissor = settings fiscais do provedor
 * de nota (`cnpj`, `razaoSocial`, `inscricaoMunicipal` + perfil fiscal); tomador = perfil de cobrança da organização;
 * descrição = plano + competência, sem dado pessoal. Falta → `{ reason }` (vira `NEEDS_REVIEW` visível). */
export function issueContextResolver(vault: VaultRuntime, statements: StatementRuntime): InvoiceIssueContextResolver {
  return async ({ tenantId, provider, statement }) => {
    const entry = getProviderCatalogEntry(provider);
    const config = await vault.configs.get(provider);
    if (!entry || !config) return { reason: "provider_not_configured" };
    if (missingFiscalFields(entry, config.settings).length > 0) return { reason: "fiscal_data_incomplete" };
    const profile = await statements.billingProfiles.find(tenantId);
    if (!profile?.document || !profile.legalName) return { reason: "billing_profile_missing" };
    const version = statement.planVersionId ? await statements.plans.getVersionById(statement.planVersionId) : null;
    const plan = version ? await statements.plans.getPlanById(version.planId) : null;
    const taxProfile = taxProfileFromSettings(config.settings);
    const legalName = config.settings.razaoSocial;
    const municipalRegistration = config.settings.inscricaoMunicipal;
    return {
      environment: config.environment,
      serie: taxProfile.serieDps ?? 1,
      emitter: {
        cnpj: String(config.settings.cnpj ?? ""),
        ...(typeof legalName === "string" && legalName ? { legalName } : {}),
        ...(typeof municipalRegistration === "string" && municipalRegistration ? { municipalRegistration } : {}),
      },
      borrower: {
        document: profile.document,
        name: profile.legalName,
        ...(profile.email ? { email: profile.email } : {}),
        ...(profile.address.cityIbge ? { municipalityCode: profile.address.cityIbge } : {}),
      },
      taxProfile,
      serviceDescription: plan ? `Assinatura ${plan.name} — competência ${statement.period}` : `Assinatura da plataforma — competência ${statement.period}`,
    };
  };
}

/** B-ASS-08c2 (plano §4.5, §4.6): as organizações da plataforma, sem a de sistema (o precedente do fechamento,
 * `subscription-billing.jobs.ts`). É leitura de PLATAFORMA da tabela de organizações (sem dado de organização); o que vem
 * depois roda sob a RLS de cada uma. No modo memória, as organizações que têm demonstrativo no dublê. */
async function listPlatformTenantIds(statements: StatementRepository): Promise<readonly string[]> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    if (!(statements instanceof InMemoryStatementRepository)) throw new Error("channel_memory_composition_mismatch");
    return statements.tenantIds();
  }
  const { prisma } = await import("../../../database/prisma.js");
  const tenants = await prisma.tenant.findMany({ select: { id: true, slug: true }, orderBy: { created_at: "asc" } });
  return tenants.filter((tenant) => (tenant.slug ?? "").toLowerCase() !== "platform").map((tenant) => tenant.id);
}

async function createPatioDispatch(vault: VaultRuntime): Promise<ChannelDeps["patioDispatch"]> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return undefined;
  const [{ prisma }, { PrismaPatioChargeRepository }, ports] = await Promise.all([
    import("../../../database/prisma.js"),
    import("../../impound-payments/patio-charge.prisma.js"),
    enabledPatioPaymentPorts(vault),
  ]);
  return { repo: new PrismaPatioChargeRepository(prisma), ports };
}

/** Monta as dependências de UMA rodada de job (as portas refletem os provedores ligados AGORA). */
export type ConfirmedStripePatioSettlement = {
  readonly tenantId: string;
  readonly yardId: string;
  readonly intentId: string;
  readonly ledgerId: string;
  readonly settlementId: string;
  readonly providerIntentId: string;
  readonly providerChargeId: string;
  readonly facts: readonly {
    readonly moneyEventId: string;
    readonly factKey: string;
    readonly grossCents: number;
    readonly occurredAt: Date;
    readonly allocatedCents: number;
    readonly fee?: { readonly movementId: string; readonly cents: number };
  }[];
};

type ProjectConfirmedStripe05bFee = (confirmed: ConfirmedStripePatioSettlement) => Promise<void>;

export function composePatioSettlement(deps: {
  readonly runner: Pick<SettlementUnitRunner, "run">;
  readonly resolveReference: (reference: string) => Promise<ResolvedImpoundPayment | null>;
  readonly findIntent: (tenantId: string, intentId: string) => Promise<ImpoundPaymentIntent | undefined>;
  readonly now?: () => Date;
  readonly projectConfirmedStripe05bFee?: ProjectConfirmedStripe05bFee;
}) {
  async function boundInput(notice: TrustedImpoundPayment): Promise<OnlinePaymentInput | undefined> {
    const stripe = notice.stripeCharge;
    const paidAt = notice.providerPaidAt;
    if (notice.provider !== PATIO_CHARGE_PROVIDER || !stripe?.chargeId?.startsWith("ch_") ||
        !stripe.intentId.startsWith("pi_") || !stripe.method || notice.paidCents === undefined ||
        !paidAt || !Number.isFinite(paidAt.getTime())) return;
    const intent = await deps.findIntent(notice.tenantId, notice.intentId);
    if (!intent || intent.provider !== PATIO_CHARGE_PROVIDER) return;
    const methods = intent.methods.filter(method => method === stripe.method ||
      (stripe.method === "card" && (method === "credit_card" || method === "debit_card")));
    if (methods.length !== 1) return;
    return {
      tenantId: notice.tenantId, intentId: intent.id, provider: PATIO_CHARGE_PROVIDER, chargeId: stripe.chargeId,
      providerIntentId: stripe.intentId, reference: `patio:${intent.id}`,
      ...(notice.externalResourceId.startsWith("cs_") ? { providerSessionId: notice.externalResourceId } : {}),
      ledgerReference: stripe.ledgerReference, method: methods[0], account: intent.account,
      grossCents: notice.paidCents, providerAdjustmentPending: stripe.adjustmentPending,
      registeredAt: deps.now?.(), retainOnIngressRetry: true,
      stripeCumulativeCapture: { previousCents: stripe.previousCapturedCents },
      captures: [{
        providerFactKey: stripe.chargeId, grossCents: notice.paidCents,
        occurredAt: paidAt,
      }],
    };
  }

  async function reproject(
    input: OnlinePaymentInput,
    notice: TrustedImpoundPayment,
    committed?: { readonly settlementId: string; readonly ledgerId: string },
  ) {
    if (!deps.projectConfirmedStripe05bFee || input.providerAdjustmentPending) return;
    const confirmed = await deps.runner.run(input.tenantId, async unit => {
      const candidate = await unit.onlinePayments.read(input, false);
      if (!candidate) return;
      const processId = candidate.intent.processId;
      const process = await unit.findProcessForUpdate(input.tenantId, processId);
      if (!process) return;
      await unit.lockProcessYard(process);
      const read = await unit.onlinePayments.read(input, true);
      if (!read || !bindingMatches(read, input) || read.intent.processId !== processId) return;
      const { intent, ledger } = read;
      const receipt = read.receipts.find(row => row.chargeId === input.chargeId && row.provider === input.provider);
      if (!ledger || (committed && ledger.id !== committed.ledgerId) || ledger.currency !== intent.currency || !intent.createdBy ||
          intent.status !== "settled" || !receipt || receipt.providerIntentId !== input.providerIntentId ||
          receipt.isDuplicate || receipt.pendingCode || receipt.providerAdjustmentPending || receipt.heldCents !== 0 ||
          receipt.refundedCents !== 0 || receipt.grossCents !== ledger.amountCents || receipt.grossCents !== input.grossCents ||
          receipt.appliedCents !== ledger.serviceDueCents || receipt.nextActNumber < 2) return;
      const actNumber = receipt.nextActNumber - 1;
      const act = await unit.settlements.findByAction(input.tenantId, intent.createdBy, `online:${receipt.id}:${actNumber}`);
      if (!act || act.onlineUnlinked || (committed && act.id !== committed.settlementId) || act.origin !== "online" ||
          act.paymentIntentId !== intent.id || act.receiptId !== receipt.id || act.processId !== processId ||
          act.actNumber !== actNumber || act.accountId !== receipt.originAccountId || !act.allocations?.length) return;
      if (await unit.reversals.findBySettlement(input.tenantId, act.id)) return;
      const allocations = new Map(act.allocations.map(row => [row.moneyEventId, row]));
      const captures = read.events.filter(event => event.kind === "capture" && event.state !== "observed")
        .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || a.providerFactKey.localeCompare(b.providerFactKey));
      if (captures.reduce((sum, fact) => sum + fact.grossCents, 0) !== ledger.amountCents) return;

      const facts: ConfirmedStripePatioSettlement["facts"][number][] = [];
      for (const fact of captures) {
        if (fact.accountId !== act.accountId) return;
        const allocation = allocations.get(fact.id);
        if (fact.state === "posted") {
          if (!allocation || allocation.entryId !== fact.entryId || allocation.postingDate !== fact.postingDate ||
              allocation.serviceCents !== fact.serviceCents) return;
          const entry = await unit.fin.entries.findById(input.tenantId, fact.entryId);
          if (!entry || entry.deletedAt || entry.yardId !== ledger.yardId || entry.accountId !== act.accountId ||
              entry.currency !== ledger.currency || entry.direction !== "in" ||
              Math.round(entry.amount * 100) !== fact.serviceCents) return;
        }
        if (allocation) allocations.delete(fact.id);
        const movementId = notice.stripeCharge?.feeMovementId;
        facts.push({
          moneyEventId: fact.id, factKey: fact.providerFactKey, grossCents: fact.grossCents,
          occurredAt: fact.occurredAt, allocatedCents: allocation?.serviceCents ?? 0,
          ...(movementId && notice.providerFeeCents !== undefined && fact.providerFactKey === input.chargeId &&
            fact.grossCents === input.grossCents ? { fee: { movementId, cents: notice.providerFeeCents } } : {}),
        });
      }
      if (allocations.size || facts.reduce((sum, fact) => sum + fact.allocatedCents, 0) !== ledger.serviceDueCents) return;
      return {
        tenantId: input.tenantId, intentId: intent.id, yardId: ledger.yardId, ledgerId: ledger.id, settlementId: act.id,
        providerIntentId: receipt.providerIntentId, providerChargeId: receipt.chargeId, facts,
      };
    });
    if (confirmed) await deps.projectConfirmedStripe05bFee(confirmed);
  }

  return createImpoundSettlementAdapter({
    resolveReference: deps.resolveReference,
    apply: async notice => {
      const input = await boundInput(notice);
      if (!input) return "pending_reconciliation";
      const result = await applyOnlinePayment(deps.runner, input);
      if (result.outcome === "applied") {
        if (result.kind === "settled" && result.integral) {
          await reproject(input, notice, { settlementId: result.receipt.settlementId, ledgerId: result.ledgerId });
        }
        if (result.kind === "replay") await reproject(input, notice);
      }
      return result.outcome;
    },
    ...(deps.projectConfirmedStripe05bFee ? {
      async reproject(notice) {
        const input = await boundInput(notice);
        if (input) await reproject(input, notice);
      },
    } : {}),
  });
}

export async function createChannelRuntime(options: {
  readonly projectConfirmedStripe05bFee?: ProjectConfirmedStripe05bFee;
} = {}): Promise<ChannelDeps> {
  const [vault, statements] = await Promise.all([createDefaultVaultRuntime(), createDefaultStatementRuntime()]);
  const repos = await repositories(statements.repository);
  const patioDispatch = await createPatioDispatch(vault);
  const [ports, invoicePorts, invoiceIntents] = await Promise.all([enabledPaymentPorts(vault), enabledInvoicePorts(vault), invoiceIntentsNow(vault)]);
  const impoundRepository = env.CORE_SAAS_PERSISTENCE === "prisma" ? await createPrismaImpoundPaymentRepository() : undefined;
  const resolveImpoundPaymentReference = impoundRepository ? (ref: string) => impoundRepository.resolveImpoundPaymentReference(ref) : undefined;
  const impoundPayments = impoundRepository && resolveImpoundPaymentReference
    ? composePatioSettlement({
        resolveReference: resolveImpoundPaymentReference,
        findIntent: (tenantId, intentId) => impoundRepository.findById(tenantId, intentId),
        runner: await (await import("../../charging/charge-prisma.repository.js")).createPrismaSettlementUnitRunner(),
        projectConfirmedStripe05bFee: options.projectConfirmedStripe05bFee,
      })
    : undefined;
  // (D)/(B): a intenção de nota nasce na transação do settlement — SEMPRE configurada na composição de produção. B-ASS-08c2
  // (§4.1 item 1): o `issueTarget` (o ligado; senão o configurado mais recente; senão o Focus NFe) e os ligados, pelo MESMO
  // predicado das portas (`invoiceIntentsNow`, `channel-state.ts`).
  return {
    ...repos,
    ...(patioDispatch ? { patioDispatch } : {}),
    ports,
    invoicePorts,
    // R-PRF-1 + G12 (§11 (a) do conserto-c2): o cliente vem do PERFIL (`ensureCustomer`, fora de transação) e o id fica
    // guardado no perfil — é ele que o R-WH-5 confere na reconsulta.
    resolveCustomer: persistingCustomerResolver(profileCustomerResolver((tenantId) => statements.billingProfiles.find(tenantId)), repos.customers),
    // [INTX-08r]
    settlement: new StatementSettlementService(statements.repository, statements.service, invoiceIntents),
    statements: statements.repository,
    resolveIssueContext: issueContextResolver(vault, statements),
    // R-WH-5: o cliente do provedor tem de ser o do perfil da organização dona do demonstrativo (o id guardado — G12).
    resolveExpectedCustomerId: (tenantId, provider) => repos.customers.get(tenantId, provider),
    // B-ASS-08c2 (plano §4.5): a varredura da nota no despacho e o poll da nota por organização.
    listTenantIds: () => listPlatformTenantIds(statements.repository),
    invoiceRecovery: statements.service,
    onAudit: env.CORE_SAAS_PERSISTENCE === "prisma"
      ? createPersistedDispatchAuditSink((await import("../../../database/prisma.js")).prisma)
      : async () => {},
    // B-LEG-M03-06a — perna do pátio (fail-closed, só no modo prisma).
    ...(impoundRepository ? {
      impoundPayments,
      resolveImpoundPaymentReference,
      expireImpoundPayments: (tenantId, now) => runImpoundPaymentExpiry({
        repo: impoundRepository,
        resolvePort: async (intent) => {
          if (intent.provider !== PATIO_CHARGE_PROVIDER || !env.BILLING_PROVIDERS_ENABLED || vault.vault.status() !== "available") return undefined;
          const config = await vault.configs.get(PATIO_CHARGE_PROVIDER);
          if (!config?.enabled) return undefined;
          const { createStripeAdapter } = await import("../providers/payment/stripe/index.js");
          return createStripeAdapter(billingHttpClientFromEnv(PATIO_CHARGE_PROVIDER, config.environment), vault.vault);
        },
      }, tenantId, now),
    } : {}),
  };
}
