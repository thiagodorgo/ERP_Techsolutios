// B-ASS-08b · (c) — a composição de PRODUÇÃO das dependências dos jobs do canal. Repositórios Prisma (tenant-scoped sob RLS,
// F11) no modo `prisma`, dublês no modo memória. As portas são SÓ as dos provedores LIGADOS (pagamento e nota), com o cofre
// disponível e o canal ligado por env — defesa em profundidade além do handler (R-OBX-4). Nunca grava `enabled = true`.

import type { PrismaClient } from "@prisma/client";
import { env } from "../../../config/env.js";
import { YardPaymentConnectionPort } from "../../provider-connections/yard-payment-connection.port.js";
import type { VaultKeyProvider } from "../vault/vault-keys.js";
import { withTenantRls } from "../../../database/rls.js";
import { InMemoryChargeIntentRepository, type ChargeIntentRepository } from "../charges/charge-intent.repository.js";
import { profileCustomerResolver } from "../charges/charge-request.service.js";
import { InMemoryStatementChargeRepository, type StatementChargeRepository } from "../charges/charges.repository.js";
import { InMemoryProviderCustomerStore, persistingCustomerResolver, type ProviderCustomerStore } from "../charges/provider-customer.store.js";
import { InMemoryStatementInvoiceRepository, type StatementInvoiceRepository } from "../invoices/invoices.repository.js";
import { ProviderNotConfiguredError } from "../providers/http/billing-errors.js";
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
import { holdVerifiedBillingNoticeFromRuntime, memoryWebhookEvents } from "../webhooks/webhook-runtime.js";
import { createPatioRecoveryIngress } from "../webhooks/patio-recovery-ingress.js";
import type { ChannelDeps } from "./channel.jobs.js";
import { invoiceIntentsNow, invoiceProvidersOn, paymentProviderOn } from "./channel-state.js";
import { taxProfileFromSettings, type InvoiceIssueContextResolver } from "./invoice.dispatch.js";
import { InMemoryOutboxRepository, type OutboxRepository } from "./outbox.repository.js";
import { createPersistedDispatchAuditSink } from "./dispatch-audit.js";
import { PATIO_CHARGE_PROVIDER } from "../../impound-payments/patio-charge.dispatch.js";
import { RlsPrismaPayoutReconciliationWriter } from "../../payouts/payout-reconciliation-prisma.repository.js";
import { createImpoundSettlementAdapter, type ImpoundPayoutConfirmation } from "../../impound-payments/impound-payment.provider-event.js";
import { createImpoundPaymentRequery, type ImpoundPaymentRequery } from "../../impound-payments/impound-payment.requery.js";
import { runImpoundPaymentExpiry } from "../../impound-payments/impound-payment.expiry.js";
import { RlsPrismaImpoundPaymentRepository } from "../../impound-payments/impound-payment-prisma.repository.js";
import { PrismaOnlinePaymentStore } from "../../impound-payments/impound-payment.online-store.prisma.js";
import { PrismaImpoundPaymentRecoveryRepository } from "../../impound-payments/impound-payment.recovery.prisma.js";
import { createPatioFeeRecovery, readPatioRecoveryFee } from "../../impound-payments/impound-payment.recovery-fee.js";
import { PrismaSettlementUnitRunner } from "../../charging/charge-prisma.repository.js";
import { projectConfirmedStripe05bFee } from "../providers/provider-reconciliation.service.js";
import { applyOnlinePayment, bindingMatches, findOnlineAct, type OnlinePaymentInput } from "../../impound-payments/impound-payment.online-apply.js";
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

/** Operações de uma cobrança usam a conexão gravada, inclusive depois de aposentada. */
export function createRecordedPatioPaymentPortResolver(client: PrismaClient, keys?: VaultKeyProvider) {
  const connections = new YardPaymentConnectionPort(client, keys);
  return async (intent: Pick<ImpoundPaymentIntent, "tenantId" | "provider" | "account">): Promise<PaymentProviderPort | undefined> => {
    if (!env.BILLING_PROVIDERS_ENABLED) return undefined;
    const recorded = await connections.readRecordedStripeConnection(intent);
    if (!recorded) return undefined;
    return createStripeAdapter(billingHttpClientFromEnv(PATIO_CHARGE_PROVIDER, recorded.environment), {
      readSecretForProvider: async (_provider, _environment, kind) => kind === "api_token" ? recorded.apiToken : null,
    });
  };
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

async function createPatioDispatch(
  prisma: PrismaClient,
  resolvePort: ChannelDeps["resolvePatioPort"],
): Promise<ChannelDeps["patioDispatch"]> {
  const { PrismaPatioChargeRepository } = await import("../../impound-payments/patio-charge.prisma.js");
  return { repo: new PrismaPatioChargeRepository(prisma), ports: {}, resolvePort };
}

/** Monta as dependências de UMA rodada de job (as portas refletem os provedores ligados AGORA). */
export type ConfirmedStripePatioSettlement = {
  readonly tenantId: string;
  readonly yardId: string;
  readonly intentId: string;
  readonly ledgerId: string;
  readonly settlementId: string;
  readonly publicPrincipalId?: string;
  readonly providerIntentId: string;
  readonly providerChargeId: string;
  readonly expectedProviderFeeCents?: number;
  readonly platformMarginCents?: number;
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

type ReadPayoutConfirmation = (notice: TrustedImpoundPayment) => Promise<ImpoundPayoutConfirmation | undefined>;

/**
 * Quem compõe a baixa declara para onde vai a tarifa e como a parte do pátio é paga. Sem isso nada é baixado, e o recibo segue
 * retomável. No repasse por fora a confirmação pelo provedor não se aplica. No repasse pelo provedor
 * a leitura oficial é obrigatória antes da baixa.
 */
type PatioPayout =
  | { readonly payoutAllocation: "outside_provider"; readonly readPayoutConfirmation?: never }
  | { readonly payoutAllocation: "provider_split"; readonly readPayoutConfirmation: ReadPayoutConfirmation };

type PatioSettlementDeps = {
  readonly runner: Pick<SettlementUnitRunner, "run">;
  readonly resolveReference: (reference: string) => Promise<ResolvedImpoundPayment | null>;
  readonly findIntent: (tenantId: string, intentId: string) => Promise<ImpoundPaymentIntent | undefined>;
  readonly now?: () => Date;
  readonly onApplied?: () => void;
} & (
  | { readonly persistStripeFee: true; readonly projectConfirmedStripe05bFee?: ProjectConfirmedStripe05bFee }
  | { readonly persistStripeFee?: boolean; readonly projectConfirmedStripe05bFee: ProjectConfirmedStripe05bFee }
) & PatioPayout;

export function composePatioSettlement(deps: PatioSettlementDeps) {
  async function boundInput(notice: TrustedImpoundPayment): Promise<OnlinePaymentInput | undefined> {
    const stripe = notice.stripeCharge;
    const paidAt = notice.providerPaidAt ?? (stripe?.adjustmentPending ? notice.receivedAt : undefined);
    if (notice.provider !== PATIO_CHARGE_PROVIDER || !stripe?.chargeId?.startsWith("ch_") ||
        !stripe.intentId.startsWith("pi_") || !stripe.method || notice.paidCents === undefined ||
        !paidAt || !Number.isFinite(paidAt.getTime())) return;
    const intent = await deps.findIntent(notice.tenantId, notice.intentId);
    if (!intent || intent.provider !== PATIO_CHARGE_PROVIDER) return;
    const methods = intent.methods.filter(method => method === stripe.method ||
      (stripe.method === "card" && (method === "credit_card" || method === "debit_card")));
    if (methods.length !== 1) return;
    const providerSessionId = notice.externalResourceId.startsWith("cs_") ? notice.externalResourceId : stripe.sessionId;
    return {
      tenantId: notice.tenantId, intentId: intent.id, provider: PATIO_CHARGE_PROVIDER, chargeId: stripe.chargeId,
      providerIntentId: stripe.intentId, reference: `patio:${intent.id}`,
      ...(providerSessionId ? { providerSessionId } : {}),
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
    if (!deps.projectConfirmedStripe05bFee && !deps.persistStripeFee) return;
    await deps.runner.run(input.tenantId, async unit => {
      let settlementId = committed?.settlementId;
      let ledgerId = committed?.ledgerId;
      if (!settlementId) {
        const read = await unit.onlinePayments.read(input, false);
        if (!read || !bindingMatches(read, input) || !read.ledger) return;
        const receipt = read.receipts.find(row => row.chargeId === input.chargeId && row.provider === input.provider);
        if (!receipt || receipt.isDuplicate || receipt.providerIntentId !== input.providerIntentId || receipt.nextActNumber < 2) return;
        const act = await findOnlineAct(unit, read.intent, receipt);
        if (!act) return;
        settlementId = act.id;
        ledgerId = read.ledger.id;
      }
      await projectConfirmedStripe05bFee({
        tenantId: input.tenantId, unit, notice, ledgerId, now: deps.now?.(), project: deps.projectConfirmedStripe05bFee,
      }, settlementId);
    });
  }

  return createImpoundSettlementAdapter({
    resolveReference: deps.resolveReference,
    applyAdjustment: async notice => {
      const input = await boundInput(notice);
      if (!input) return "pending_reconciliation";
      return (await applyOnlinePayment(deps.runner, { ...input, adjustment: notice })).outcome;
    },
    apply: async notice => {
      // Só cobrança paga baixa, e só com o destino da tarifa e o do rateio declarados pela composição.
      if (notice.chargeStatus !== undefined && notice.chargeStatus !== "paid") return "pending_reconciliation";
      if (!deps.projectConfirmedStripe05bFee && !deps.persistStripeFee) return "pending_reconciliation";
      if (deps.payoutAllocation === "outside_provider") {
        if (deps.readPayoutConfirmation !== undefined) return "pending_reconciliation";
      } else if (deps.payoutAllocation !== "provider_split" || typeof deps.readPayoutConfirmation !== "function" ||
                 notice.chargeStatus !== "paid") {
        return "pending_reconciliation";
      }
      const input = await boundInput(notice);
      if (!input) return "pending_reconciliation";
      let payout: Parameters<typeof applyOnlinePayment>[2];
      if (deps.payoutAllocation === "provider_split") {
        const facts = await deps.readPayoutConfirmation(notice);
        if (!facts) return "pending_reconciliation";
        payout = { notice, facts };
      }
      const result = await applyOnlinePayment(deps.runner, input, payout);
      if (result.outcome === "applied") {
        deps.onApplied?.();
        if (result.kind === "settled") {
          await reproject(input, notice, { settlementId: result.receipt.settlementId, ledgerId: result.ledgerId });
        }
        if (result.kind === "replay") await reproject(input, notice);
      }
      return result.outcome;
    },
    ...(deps.projectConfirmedStripe05bFee || deps.persistStripeFee ? {
      async reproject(notice) {
        const input = await boundInput(notice);
        if (input) await reproject(input, notice);
      },
    } : {}),
  });
}

type PatioRecoveryPort = Pick<PaymentProviderPort, "getCharge" | "listPatioEvents" | "readPatioEvent">;

export function composePatioRecovery(deps: {
  readonly db: PrismaClient;
  readonly events: Pick<WebhookEventRepository, "insertIfAbsent">;
  readonly resolveReference: (reference: string) => Promise<ResolvedImpoundPayment | null>;
  readonly now?: () => Date;
} & (
  | { readonly port: PatioRecoveryPort }
  | { readonly resolvePort: (payment: ResolvedImpoundPayment) => Promise<PatioRecoveryPort | undefined> }
)): ChannelDeps["patioRecovery"] {
  const repo = new PrismaImpoundPaymentRecoveryRepository(deps.db, deps.now);
  if ("port" in deps && (!deps.port.listPatioEvents || !deps.port.readPatioEvent)) return undefined;

  const recoveryMethods = (port: PatioRecoveryPort | undefined) => {
    if (!port?.listPatioEvents || !port.readPatioEvent) return undefined;
    return {
      listPatioEvents: port.listPatioEvents.bind(port),
      readPatioEvent: port.readPatioEvent.bind(port),
      getCharge: port.getCharge.bind(port),
    };
  };
  const portFor = async (payment: ResolvedImpoundPayment) =>
    recoveryMethods("port" in deps ? deps.port : await deps.resolvePort(payment));
  const portForReference = async (reference: string) => {
    if ("port" in deps) return recoveryMethods(deps.port);
    const payment = await deps.resolveReference(reference);
    return payment ? portFor(payment) : undefined;
  };

  const readBinding = (resolved: ResolvedImpoundPayment) => withTenantRls(deps.db, resolved.tenantId, async tx => {
    const intent = await tx.impoundPaymentIntent.findFirst({
      where: { tenant_id: resolved.tenantId, id: resolved.intentId },
      select: { methods: true },
    });
    if (!intent) return null;
    const store = new PrismaOnlinePaymentStore(tx, resolved.tenantId);
    // O despacho pode ter materializado o identificador apenas no livro do método escolhido.
    const bindings = await Promise.all(intent.methods.map(method => store.read({
      intentId: resolved.intentId, provider: PATIO_CHARGE_PROVIDER, method, receiptId: "00000000-0000-0000-0000-000000000000",
    }, false)));
    const reading = bindings.find(binding => binding !== undefined);
    if (!reading) return null;
    const ledgers = [...new Map(bindings.flatMap(binding => binding?.ledger ? [[binding.ledger.id, binding.ledger] as const] : [])).values()];
    return { ...reading, ledger: ledgers.length === 1 ? ledgers[0]! : null };
  });

  return {
    repo,
    async listEvents(input) {
      const port = await portForReference(input.externalReference);
      if (!port) throw new ProviderNotConfiguredError("The recorded patio payment connection is unavailable.");
      return port.listPatioEvents(input);
    },
    ingest: createPatioRecoveryIngress({
      ...deps,
      readBinding,
      port: {
        async readPatioEvent(target, eventId) {
          const port = await portForReference(target.externalReference);
          return port ? port.readPatioEvent(target, eventId) : null;
        },
      },
    }),
    async repairFee(claim, deadline) {
      const port = await portFor(claim);
      if (!port) return repo.finish(claim, { kind: "retry" });
      return createPatioFeeRecovery({
        repo, runner: new PrismaSettlementUnitRunner(deps.db), now: deps.now ?? (() => new Date()),
        port,
        readFee: (item, ledgerId) => readPatioRecoveryFee(deps.db, item, ledgerId),
      })(claim, deadline);
    },
    readIntent: claim => withTenantRls(deps.db, claim.tenantId, async tx => {
      const intent = await tx.impoundPaymentIntent.findFirst({
        where: { tenant_id: claim.tenantId, id: claim.intentId, provider: PATIO_CHARGE_PROVIDER, process: { yard_id: claim.yardId } },
        select: { status: true },
      });
      if (!intent) return null;
      const status = intent.status as ImpoundPaymentIntent["status"];
      if (status !== "settled") return { status, feeConfirmed: false };

      const act = await tx.impoundManualSettlement.findFirst({
        where: {
          tenant_id: claim.tenantId, payment_intent_id: claim.intentId, origin: "online", act_n: { not: null },
          online_receipt: { is_duplicate: false, provider: PATIO_CHARGE_PROVIDER },
          online_unlinks: { none: {} }, reversal: { is: null },
        },
        select: { id: true, payment_method: true, online_receipt: { select: { external_charge_id: true, provider_payment_intent_id: true } } },
      });
      const receipt = act?.online_receipt;
      if (!act || !receipt?.provider_payment_intent_id) return { status, feeConfirmed: false };
      const fee = await tx.billingProviderReconciliation.findFirst({
        where: {
          tenant_id: claim.tenantId, intent_id: claim.intentId, yard_id: claim.yardId, provider: PATIO_CHARGE_PROVIDER,
          actual_provider_fee_cents: { not: null },
          ledger: { operation: "charge:" + act.payment_method },
          AND: [
            { fee_basis: { path: ["settlementId"], equals: act.id } },
            { fee_basis: { path: ["providerChargeId"], equals: receipt.external_charge_id } },
            { fee_basis: { path: ["providerIntentId"], equals: receipt.provider_payment_intent_id } },
          ],
        },
        select: { id: true },
      });
      return { status, feeConfirmed: !!fee };
    }),
  };
}

/** A reemissão só opera sobre a sessão do Checkout emitida para a intenção persistida. */
export async function resolvePatioReissueCancellation(
  intent: Pick<ImpoundPaymentIntent, "id" | "provider" | "externalChargeId">,
  resolvePort?: () => Promise<PaymentProviderPort | undefined>,
) {
  const sessionId = intent.externalChargeId;
  if (intent.provider !== PATIO_CHARGE_PROVIDER || !sessionId?.startsWith("cs_")) return undefined;
  const stripe = resolvePort
    ? await resolvePort()
    : (await enabledPatioPaymentPorts(await createDefaultVaultRuntime()))[PATIO_CHARGE_PROVIDER];
  if (!stripe) return undefined;

  function assertSession(id: string) {
    if (id !== sessionId) throw new Error("patio_reissue_session_mismatch");
  }

  return {
    async getCharge(id: string) {
      assertSession(id);
      const charge = await stripe.getCharge(id);
      if (charge.raw.id !== sessionId || charge.raw.externalReference !== "patio:" + intent.id) {
        throw new Error("patio_reissue_reference_mismatch");
      }
      return charge;
    },
    async cancelCharge(id: string) {
      assertSession(id);
      return stripe.cancelCharge(id);
    },
  };
}

export function recordedPatioPayout(client: PrismaClient, payoutAllocation: PatioPayout["payoutAllocation"]): PatioPayout {
  if (payoutAllocation === "outside_provider") return { payoutAllocation };
  const writer = new RlsPrismaPayoutReconciliationWriter(client);
  return { payoutAllocation, readPayoutConfirmation: notice => writer.readPayoutConfirmation(notice) };
}

/** Mesmos vínculos Prisma para o job, a reconsulta e a repetição de uma baixa já gravada. */
export function recordedPatioSettlementDeps(
  client: PrismaClient,
  payout: PatioPayout,
  projectConfirmedStripe05bFee?: ProjectConfirmedStripe05bFee,
): PatioSettlementDeps {
  const repository = new RlsPrismaImpoundPaymentRepository(client);
  return {
    resolveReference: reference => repository.resolveImpoundPaymentReference(reference),
    findIntent: (tenantId, intentId) => repository.findById(tenantId, intentId),
    runner: new PrismaSettlementUnitRunner(client),
    persistStripeFee: true,
    projectConfirmedStripe05bFee,
    ...payout,
  };
}

export function composePatioRequery(
  deps: Omit<Parameters<typeof createImpoundPaymentRequery>[0], "composeSettlement"> & PatioSettlementDeps,
): ImpoundPaymentRequery {
  return createImpoundPaymentRequery({
    ...deps,
    composeSettlement: (runner, onApplied) => composePatioSettlement({ ...deps, runner, onApplied }),
  });
}

export async function createRuntimePatioRequery(
  client: PrismaClient,
  ...[intent, revalidateScope]: Parameters<ImpoundPaymentRequery>
) {
  const [statements, { PrismaWebhookEventRepository }, { PrismaStatementRefRepository }] = await Promise.all([
    createDefaultStatementRuntime(),
    import("../webhooks/webhook-events.prisma.js"),
    import("../webhooks/statement-refs.prisma.js"),
  ]);
  return composePatioRequery({
    events: new PrismaWebhookEventRepository(client),
    refs: new PrismaStatementRefRepository(client),
    settlement: new StatementSettlementService(statements.repository, statements.service),
    resolvePort: () => createRecordedPatioPaymentPortResolver(client)(intent),
    ...recordedPatioSettlementDeps(client, recordedPatioPayout(client, "outside_provider")),
  })(intent, revalidateScope);
}

export async function createChannelRuntime(options: {
  readonly projectConfirmedStripe05bFee?: ProjectConfirmedStripe05bFee;
} = {}): Promise<ChannelDeps> {
  const [vault, statements] = await Promise.all([createDefaultVaultRuntime(), createDefaultStatementRuntime()]);
  const repos = await repositories(statements.repository);
  const [ports, invoicePorts, invoiceIntents] = await Promise.all([enabledPaymentPorts(vault), enabledInvoicePorts(vault), invoiceIntentsNow(vault)]);
  const impoundClient = env.CORE_SAAS_PERSISTENCE === "prisma" ? (await import("../../../database/prisma.js")).prisma : undefined;
  const impoundRepository = impoundClient ? new RlsPrismaImpoundPaymentRepository(impoundClient) : undefined;
  const resolvePatioPort = impoundClient ? createRecordedPatioPaymentPortResolver(impoundClient) : undefined;
  const resolveImpoundPaymentReference = impoundRepository ? (ref: string) => impoundRepository.resolveImpoundPaymentReference(ref) : undefined;
  const impoundPayments = impoundClient
    ? composePatioSettlement(recordedPatioSettlementDeps(
        impoundClient, recordedPatioPayout(impoundClient, "outside_provider"), options.projectConfirmedStripe05bFee,
      ))
    : undefined;
  const resolveStoredPatioPort = impoundRepository && resolvePatioPort
    ? async ({ tenantId, intentId }: ResolvedImpoundPayment, provider: string = PATIO_CHARGE_PROVIDER) => {
        const intent = await impoundRepository.findById(tenantId, intentId);
        return intent?.provider === provider ? resolvePatioPort(intent) : undefined;
      }
    : undefined;
  const recordedPort = env.BILLING_PROVIDERS_ENABLED ? resolveStoredPatioPort : undefined;
  const patioDispatch = impoundClient ? await createPatioDispatch(impoundClient, recordedPort) : undefined;
  const patioRecovery = impoundClient && recordedPort && resolveImpoundPaymentReference
    ? composePatioRecovery({
        db: impoundClient,
        events: repos.events,
        resolvePort: recordedPort,
        resolveReference: resolveImpoundPaymentReference,
      })
    : undefined;
  // (D)/(B): a intenção de nota nasce na transação do settlement — SEMPRE configurada na composição de produção. B-ASS-08c2
  // (§4.1 item 1): o `issueTarget` (o ligado; senão o configurado mais recente; senão o Focus NFe) e os ligados, pelo MESMO
  // predicado das portas (`invoiceIntentsNow`, `channel-state.ts`).
  return {
    ...repos,
    ...(patioDispatch ? { patioDispatch } : {}),
    ...(recordedPort ? { resolvePatioPort: recordedPort } : {}),
    ...(patioRecovery ? { patioRecovery } : {}),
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
    holdVerifiedNotice: env.CORE_SAAS_PERSISTENCE === "prisma" ? holdVerifiedBillingNoticeFromRuntime : undefined,
    // B-LEG-M03-06a — perna do pátio (fail-closed, só no modo prisma).
    ...(impoundRepository && resolvePatioPort ? {
      impoundPayments,
      resolveImpoundPaymentReference,
      expireImpoundPayments: (tenantId, now) => runImpoundPaymentExpiry({
        repo: impoundRepository,
        resolvePort: (intent) => intent.cancelReason === "cancel"
          ? resolvePatioReissueCancellation(intent, () => resolvePatioPort(intent))
          : resolvePatioPort(intent),
      }, tenantId, now),
    } : {}),
  };
}
