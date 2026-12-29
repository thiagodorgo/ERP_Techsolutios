import { randomUUID } from "node:crypto";

import type { ChargeLookup } from "../subscription-billing/providers/payment/payment-provider.port.js";
import type { PrismaClient } from "@prisma/client";

import { env } from "../../config/env.js";
import { assertRowsBelongToTenant } from "../../database/rls.js";
import { ChargeService, getMemoryChargeRepositoryForTests } from "../charging/charge.service.js";
import { canAccessRequiredYard, resolveEffectiveActorAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import { RlsUserAccessScopeRepository } from "../core-saas/repositories/user-access-scope.repository.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../financial-accounts/financial-account.service.js";
import { ImpoundService, getMemoryImpoundRepositoryForTests } from "../impound/impound.service.js";
import { createMemorySettlementUnitRunner } from "../charging/charge.repository.js";
import type { SettlementUnitRunner } from "../charging/charge.types.js";
import type { ImpoundExpiryPort } from "./impound-payment.expiry.js";
import { applyHeldPayment, readOnlineIntentFacts } from "./impound-payment.online-apply.js";
import { requeryUnavailable, type ImpoundPaymentRequery } from "./impound-payment.requery.js";
import { ImpoundError, type ImpoundActorContext } from "../impound/impound.types.js";
import { getMemoryReleaseRepositoryForTests } from "../release/release.service.js";
import type { TariffResolver } from "../tariffs/tariff-resolution.js";
import { SplitAmountMismatchError, SplitDestinationInvalidError } from "../subscription-billing/providers/payment/payment-errors.js";
import { ProviderTariffError } from "../subscription-billing/providers/provider-tariff.service.js";
import { YardPaymentConnectionPort } from "../provider-connections/yard-payment-connection.port.js";
import { getMemoryYardRepositoryForTests } from "../yard/yard.service.js";
import { ImpoundPaymentLedgerError, buildLedgerSnapshot, type ImpoundPaymentLedgerSnapshot } from "./impound-payment-ledger.service.js";
import {
  InMemoryImpoundPaymentRepository,
  type ImpoundPaymentRepository,
  type MemoryImpoundPaymentSources,
} from "./impound-payment.repository.js";
import {
  HELD_FUNDS_STATUSES,
  ImpoundPaymentError,
  LIVE_INTENT_STATUSES,
  LIVE_LINK_STATUSES,
  PAYMENT_METHODS,
  type ImpoundPaymentActorContext,
  type ImpoundLedgerInputsPort,
  type ImpoundPaymentIntent,
  type IntentAccount,
  type OnlinePaymentChannelGate,
  type PaymentConnectionPort,
  type PaymentMethod,
} from "./impound-payment.types.js";
import { assertIntentAccount, parseCreateIntentBody, parseHeldAction, parseHeldPagination, parseRequiredUuid } from "./impound-payment.validators.js";

// B-PATIO-REC-01 (plano v3 §5.2; emenda §3.1, §10.1) — a criação da intenção e as leituras. SEM REDE: a cobrança no
// provedor nasce no REC-02a, pelo despachante da fila; aqui só se grava a intenção, a referência e a linha da fila.

// L4/Q7 — validade de 24 h. A vigilância `open` reconsulta a cada 30 min (v3 §4.2).
export const ONLINE_PAYMENT_TTL_MS = 24 * 60 * 60 * 1000;
export const OPEN_WATCH_INTERVAL_MS = 30 * 60 * 1000;

const INTENTS_TABLE = "impound_payment_intents";
const STRIPE_INTENT_METHODS = ["pix", "credit_card"] as const satisfies readonly PaymentMethod[];

// Portas com PADRÃO FAIL-CLOSED (v3 §9.1): sem o REC-04, a organização não tem modo → 422 `payment_mode_unset`; sem o
// REC-02a, o canal está desligado → 422 `channel_disabled`. O padrão RECUSA; não é "noop".
export const REFUSING_PAYMENT_CONNECTION_PORT: PaymentConnectionPort = {
  async resolve() {
    return { ok: false, reason: "payment_mode_unset" };
  },
};

export const CLOSED_CHANNEL_GATE: OnlinePaymentChannelGate = {
  async isEnabled() {
    return false;
  },
};

// B-LEG-M03-05 (05b-1-R2, R2.4 item 1) — sem a regra de repasse do pátio e a margem do B-LEG-M05-01 F2, não há entradas do
// livro: a porta PADRÃO da composição de produção RECUSA com `ledger_inputs_unset`. Margem desconhecida nunca vira zero.
export const REFUSING_LEDGER_INPUTS_PORT: ImpoundLedgerInputsPort = {
  async resolve() {
    return { ok: false, reason: "ledger_inputs_unset" };
  },
};

// Lista FECHADA dos `reason` que o POST pode devolver ao montar o livro (API_CONTRACTS.md, cobrança on-line). Recusa da porta
// com um `reason` fora da lista vira `ledger_inputs_unset` (nunca eco de texto livre).
export const LEDGER_REFUSAL_REASONS = [
  "ledger_inputs_unset",
  "ledger_yard_unset",
  "provider_tariff_not_configured",
  "provider_tariff_invalid",
  "provider_tariff_overflow",
  "provider_tariff_dimensions_unresolved",
  "provider_not_found",
  "ledger_amount_mismatch",
  "recipient_resolution_failed",
  "platform_margin_invalid",
  "split_amount_mismatch",
  "split_destination_invalid",
] as const;

// B-SEG-RECORTE-PATIO F01 — o portão de pátio do processo. É o `ImpoundService.get` (leitor canônico
// `resolveActorAccessScope` + `canAccessScopedResource`), montado com o MESMO client e o MESMO leitor do serviço; nunca um
// leitor paralelo. Processo fora do recorte, de outra organização ou inexistente → o mesmo 404 da rota.
export type ImpoundProcessScopePort = {
  get(actor: ImpoundActorContext, processId: string): Promise<unknown>;
};

type ResolveReissueCancellation = (intent: ImpoundPaymentIntent) => Promise<ImpoundExpiryPort | undefined>;

// Reserva tempo para gravar dentro da transação interativa depois da confirmação do dublê.
const REISSUE_CONFIRMATION_TIMEOUT_MS = 2_000;

function chargeHasPaymentActivity(charge: ChargeLookup): boolean {
  return Boolean(charge.paidAt || (charge.paidCents !== undefined && charge.paidCents !== 0) ||
    charge.refundedCents || charge.refunds?.length || charge.disputed || charge.disputeWonPending ||
    charge.disputeId || charge.disputedCents || charge.disputeMovements?.length);
}

async function confirmedCancellation(resolvePort: ResolveReissueCancellation, intent: ImpoundPaymentIntent, id: string): Promise<boolean> {
  const signal = AbortSignal.timeout(REISSUE_CONFIRMATION_TIMEOUT_MS);
  const deadline = new Promise<boolean>(resolve => {
    signal.addEventListener("abort", () => resolve(false), { once: true });
  });
  const confirm = async () => {
    const port = await resolvePort(intent);
    signal.throwIfAborted();
    if (!port) return false;
    const before = await port.getCharge(id);
    signal.throwIfAborted();
    if (chargeHasPaymentActivity(before)) return false;
    if (before.status === "pending" || before.status === "overdue") {
      const result = await port.cancelCharge(id);
      signal.throwIfAborted();
      if (result.chargeId !== id || result.status !== "cancelled") return false;
    } else if (before.status !== "cancelled") {
      return false;
    }
    const after = await port.getCharge(id);
    return after.status === "cancelled" && !chargeHasPaymentActivity(after);
  };
  return Promise.race([deadline, confirm().catch(() => false)]);
}

export class ImpoundPaymentService {
  constructor(
    private readonly repository: ImpoundPaymentRepository,
    private readonly connections: PaymentConnectionPort = REFUSING_PAYMENT_CONNECTION_PORT,
    private readonly gate: OnlinePaymentChannelGate = CLOSED_CHANNEL_GATE,
    private readonly clock: () => Date = () => new Date(),
    // F01 — sem leitor (ou sem o portão de processo montado sobre ele) o serviço falha FECHADO: 503 antes de qualquer
    // leitura, idempotência, escrita ou auditoria, inclusive para ORGANIZATION. Nunca `organizationWide` por ausência.
    private readonly scopeReader?: UserAccessScopeReader,
    private readonly processes?: ImpoundProcessScopePort,
    // B-LEG-M03-05 (05b-1-R2) — as entradas do livro. Ausente = nenhum retrato montado (`ledgers: []`): o caminho durável
    // recusa como hoje (`channel_disabled`) e a memória guarda a linha como hoje. A composição Prisma liga a que RECUSA.
    private readonly ledgerInputs?: ImpoundLedgerInputsPort,
    private readonly settlementUnit?: SettlementUnitRunner,
    private readonly requeryPayment?: ImpoundPaymentRequery,
    private readonly resolveCancellation?: ResolveReissueCancellation,
  ) {}

  // POST /impound-processes/:id/online-payment — v3 §5.2, em ordem. (a) e (b) fora da trava; (c) a (g) sob a trava do
  // processo, no mesmo `tx`. A organização vem SÓ do ator autenticado (R-ISO).
  async create(actor: ImpoundPaymentActorContext, processId: string, body: unknown, reissue = false): Promise<ImpoundPaymentIntent> {
    const processes = this.requireScope();
    const tenantId = actor.tenantId;
    const normalizedId = parseRequiredUuid(processId, "processId");

    // (a) canal ligado. Vem ANTES de ler o corpo: com o canal desligado, a resposta é a mesma para qualquer corpo (nada do
    // pedido é avaliado nem ecoado) — e para qualquer processo, dentro ou fora do recorte (não vaza existência).
    if (!(await this.gate.isEnabled(tenantId))) {
      throw new ImpoundPaymentError(422, "ONLINE_PAYMENT_UNAVAILABLE", "channel_disabled", "Online payment is not enabled.");
    }

    // F01 — o portão de pátio do processo vem antes da conta, do corpo, da trava, do devido, das irmãs (idempotência) e de
    // toda escrita: processo fora do recorte nunca chega ao `tx`.
    const process = await this.assertProcessInScope(processes, actor, normalizedId); // segrecorte:F01:create predicate
    const initialYard = process && typeof process === "object" && "yardId" in process ? process.yardId : undefined;
    const resolvedYardId = typeof initialYard === "string" ? initialYard : undefined;

    // (b) resolução da conta (fail-closed). A conta tem de ser a da organização ou a do grupo dela; nunca a da plataforma.
    const resolution = await this.connections.resolve(tenantId, resolvedYardId);
    if (!resolution.ok) {
      throw new ImpoundPaymentError(422, "ONLINE_PAYMENT_UNAVAILABLE", resolution.reason, "Online payment is not available for this organization.");
    }
    const account = resolution.account;
    assertIntentAccount(account);

    // K1 (emenda §12; C2-2 da junta do #488) — a conta tem de ser DA organização do ator. Sem isso, uma porta que devolvesse a
    // conexão de outra organização faria a cobrança cair na conta errada (a FK que amarra só nasce no REC-04, M-REC-14).
    // Grupo: TODO de contrato do REC-04 — sem tabela de grupo no REC-01 não há pertença a conferir, então o escopo é recusado.
    if (account.scope === "group") {
      throw new ImpoundPaymentError(422, "ONLINE_PAYMENT_UNAVAILABLE", "group_scope_unavailable", "Shared group accounts are not available yet.");
    }
    if (account.ownerTenantId !== tenantId) {
      throw new ImpoundPaymentError(422, "ONLINE_PAYMENT_UNAVAILABLE", "payment_connection_not_owned", "The payment account does not belong to this organization.");
    }
    const intentAccount: IntentAccount = { scope: "organization", connectionId: account.connectionId };

    // O corpo (pagador e meios) só é lido com o canal ligado e a conta resolvida.
    const stripe = resolution.provider === "stripe";
    const requiredMethods = stripe ? STRIPE_INTENT_METHODS : PAYMENT_METHODS;
    let previousId: string | undefined;
    if (reissue) {
      const { intentId, ...fields } = (body ?? {}) as Record<string, unknown>;
      previousId = parseRequiredUuid(intentId, "intentId").toLowerCase();
      body = fields;
    }
    const input = parseCreateIntentBody(body, requiredMethods);
    if (reissue && !input.clientActionId) {
      throw new ImpoundPaymentError(422, "ONLINE_PAYMENT_INVALID", "client_action_id_invalid", "Reissue requires clientActionId.");
    }
    if (reissue && (input.methods.length !== 1 || !STRIPE_INTENT_METHODS.some(method => method === input.methods[0]))) {
      throw new ImpoundPaymentError(422, "ONLINE_PAYMENT_UNAVAILABLE", "payment_methods_insufficient", "Select Pix or credit for reissue.");
    }
    if (stripe && input.methods.includes("debit_card")) {
      throw new ImpoundPaymentError(422, "ONLINE_PAYMENT_UNAVAILABLE", "payment_methods_insufficient", "Debit is not available for Stripe online payments.");
    }
    const now = this.clock();
    const created = await this.repository.withProcessLock(tenantId, normalizedId, async (scope) => {
      // (c0) idempotência (tenant, ator, client_action_id) — fluxo 017. A MESMA chave no MESMO processo devolve a
      // intenção original (replay, sem nova fila/referência); a mesma chave em OUTRO processo é recusada (409). A
      // UNIQUE parcial `impound_payment_intents_actor_action_client_key` é o backstop sob corrida cross-process.
      if (input.clientActionId) {
        const existing = await scope.findByClientAction(tenantId, actor.userId, input.clientActionId);
        if (existing) {
          if (existing.processId === normalizedId && existing.id !== previousId) return existing;
          throw new ImpoundPaymentError(409, "ONLINE_PAYMENT_CONFLICT", "client_action_id_reused", "This client_action_id was already used for another payment request.");
        }
      }

      // (c) processo em liberação, com dossiê STANDARD ativo (L1/Q1: a cobrança on-line só nasce depois do Salto A).
      const state = await scope.loadReleaseState();
      if (!state || state.processStatus !== "RELEASE_IN_PROGRESS" || state.activeReleaseKind !== "STANDARD") {
        throw new ImpoundPaymentError(422, "ONLINE_PAYMENT_INVALID", "release_not_started", "The release of this process has not started.");
      }

      if (resolvedYardId !== undefined && state.yardId !== resolvedYardId) {
        throw new ImpoundPaymentError(409, "ONLINE_PAYMENT_CONFLICT", "yard_changed", "The process yard changed before creating the payment.");
      }

      if (resolution.source) {
        const resolveInTransaction = this.connections.resolveInTransaction?.bind(this.connections);
        const current = resolveInTransaction
          ? scope.providerTransaction && await resolveInTransaction(scope.providerTransaction, tenantId, state.yardId)
          : await this.connections.resolve(tenantId, state.yardId);
        if (!current?.ok || current.source !== resolution.source || current.provider !== resolution.provider ||
            current.account.scope !== "organization" || current.account.ownerTenantId !== tenantId ||
            current.account.connectionId !== intentAccount.connectionId) {
          throw new ImpoundPaymentError(409, "ONLINE_PAYMENT_CONFLICT", "provider_changed", "The payment provider changed before creating the payment.");
        }
      }

      // (d) devido CAPADO ao teto (§5.1). Diária acima do teto não reconciliada → um único valor público por débito (L16).
      const due = await scope.settleableDue();
      if (!due) {
        throw notFound();
      }
      if (due.overAccruedUnreconciled) {
        throw new ImpoundPaymentError(422, "ONLINE_PAYMENT_INVALID", "reconciliation_pending", "The stay charges must be reconciled before charging online.");
      }
      if (due.dueCents <= 0) {
        throw new ImpoundPaymentError(422, "ONLINE_PAYMENT_INVALID", "nothing_due", "There is nothing due for this process.");
      }

      // (e) nenhuma intenção viva no processo (§4.2, §4.8). Regra da APLICAÇÃO, sob a trava; a UNIQUE do banco cobre só o
      // link aberto.
      const siblings = await scope.listByProcess();
      assertRowsBelongToTenant(siblings, tenantId, INTENTS_TABLE);
      const live = siblings.filter((intent) => (LIVE_INTENT_STATUSES as readonly string[]).includes(intent.status));
      if (!reissue && live.some((intent) => (LIVE_LINK_STATUSES as readonly string[]).includes(intent.status))) {
        throw new ImpoundPaymentError(409, "ONLINE_PAYMENT_CONFLICT", "payment_already_pending", "There is already an open payment link for this process.");
      }
      if (live.some((intent) => (HELD_FUNDS_STATUSES as readonly string[]).includes(intent.status))) {
        throw new ImpoundPaymentError(409, "ONLINE_PAYMENT_CONFLICT", "held_funds_pending", "Resolve the held funds of this process before charging again.");
      }

      // (f) a conta resolvida tem os meios exigidos para o provedor.
      if (!requiredMethods.every((method) => resolution.methods.includes(method))) {
        throw new ImpoundPaymentError(422, "ONLINE_PAYMENT_UNAVAILABLE", "payment_methods_insufficient",
          stripe ? "The payment account does not offer Pix and credit." : "The payment account does not offer Pix, credit and debit.");
      }

      const yardAccount = await scope.findYardAccount();
      if (!yardAccount || !yardAccount.isActive || yardAccount.status !== "active" || yardAccount.currency !== "BRL") {
        throw new ImpoundPaymentError(422, "ONLINE_PAYMENT_UNAVAILABLE", "yard_account_missing", "A conta financeira do pátio precisa estar apta a receber pagamentos on-line.");
      }

      // (g) intenção `pending` + referência global + linha da fila, no mesmo `tx`. Corpo da fila: só ids e a referência
      // tipada; nada de segredo nem de `split` (R-KEEP-5).
      const ledgerMethods = input.methods.length === 1 ? input.methods : [];
      const buildIntentLedgers = (intentId: string) => this.buildLedgers(ledgerMethods, {
        tenantId,
        processId: normalizedId,
        yardId: state.yardId,
        serviceDueCents: due.dueCents,
        intentId,
        actorId: actor.userId,
        at: now,
      });
      let nextIntentId: string | undefined;
      let reissueLedgers: readonly ImpoundPaymentLedgerSnapshot[] | undefined;
      if (reissue) {
        const prior = live.find(intent => intent.id === previousId);
        const expiry = scope.expiry;
        const conflict = new ImpoundPaymentError(409, "ONLINE_PAYMENT_CONFLICT", "cancellation_unconfirmed", "Cancellation was not confirmed.");
        if (!prior || prior.status !== "pending" || prior.paidCents !== 0 || prior.heldCents !== 0 || prior.refundedCents !== 0 ||
            !prior.externalChargeId || prior.provider !== "stripe" || resolution.provider !== "stripe" ||
            prior.account.scope !== "organization" || prior.account.connectionId !== intentAccount.connectionId ||
            !expiry || live.length !== 1) throw conflict;
        if (!this.resolveCancellation) throw conflict;
        // A recusa do livro deve acontecer enquanto a cobrança anterior ainda está pagável no provedor.
        nextIntentId = randomUUID();
        reissueLedgers = await buildIntentLedgers(nextIntentId);
        if (!(await confirmedCancellation(this.resolveCancellation, prior, prior.externalChargeId))) throw conflict;
        const claimed = await expiry.requestCancellation({ ...prior, cancelReason: "cancel" }, now);
        await expiry.confirmCancellation(claimed, now);
        if ((await expiry.findIntent(prior.id))?.status !== "cancelled") throw conflict;
      }

      const intent = await scope.insertIntent({
        id: nextIntentId,
        tenantId,
        processId: normalizedId,
        amountCents: due.dueCents,
        currency: due.currency,
        methods: input.methods,
        payerName: input.payerName,
        payerDocument: input.payerDocument,
        provider: resolution.provider,
        providerSource: resolution.source,
        account: intentAccount,
        expiresAt: new Date(now.getTime() + ONLINE_PAYMENT_TTL_MS),
        actorId: actor.userId,
        clientActionId: input.clientActionId,
        occurredAt: now,
      });
      await scope.insertRef({
        intentId: intent.id,
        tenantId,
        provider: resolution.provider,
        providerSource: resolution.source,
        account: intentAccount,
        watch: "open",
        nextCheckAt: new Date(now.getTime() + OPEN_WATCH_INTERVAL_MS),
      });
      const ledgers = reissueLedgers ?? await buildIntentLedgers(intent.id);
      await scope.enqueue({ kind: "patio_charge_create", tenantId, intentId: intent.id, reference: `patio:${intent.id}`, ledgers });
      return intent;
    });
    if (!created) {
      throw notFound();
    }
    return created;
  }

  // GET /impound-processes/:id/online-payment — a intenção viva (ou nula).
  async getLive(actor: ImpoundPaymentActorContext, processId: string): Promise<ImpoundPaymentIntent | null> {
    const processes = this.requireScope();
    const normalizedId = parseRequiredUuid(processId, "processId");
    await this.assertProcessInScope(processes, actor, normalizedId); // segrecorte:F01:getLive predicate
    const intents = await this.readIntents(actor.tenantId, normalizedId);
    const live = intents.filter((intent) => (LIVE_INTENT_STATUSES as readonly string[]).includes(intent.status));
    return live.at(-1) ?? null;
  }

  async requery(actor: ImpoundPaymentActorContext, processId: string, body: unknown) {
    const id = parseRequiredUuid(processId, "processId").toLowerCase();
    const processes = this.requireScope();
    const revalidateScope = async () => {
      const process = await this.assertProcessInScope(processes, actor, id);
      const scope = await resolveEffectiveActorAccessScope(this.scopeReader!, actor);
      const assertYard = (yardId?: string | null) => {
        if (!canAccessRequiredYard(scope, yardId)) throw notFound();
      };
      const yardId = process && typeof process === "object" && "yardId" in process ? process.yardId : undefined;
      assertYard(typeof yardId === "string" ? yardId : undefined);
      return assertYard;
    };
    await revalidateScope();
    if (body !== undefined && (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length)) {
      throw new ImpoundPaymentError(400, "ONLINE_PAYMENT_INVALID", "invalid_body", "Payment requery requires an empty body.");
    }
    const intents = await this.readIntents(actor.tenantId, id);
    const intent = intents.filter(row => (LIVE_INTENT_STATUSES as readonly string[]).includes(row.status)).at(-1) ?? intents.at(-1);
    if (!intent || intent.processId !== id) throw notFound();
    if (!this.requeryPayment) throw requeryUnavailable();
    return this.requeryPayment(intent, revalidateScope);
  }

  // GET /impound-processes/:id/online-payments — o histórico. Coleção SUBORDINADA ao processo: processo fora do recorte, de
  // outra organização ou inexistente → 404 uniforme; processo visível → a lista, inclusive vazia.
  async list(actor: ImpoundPaymentActorContext, processId: string): Promise<readonly ImpoundPaymentIntent[]> {
    const processes = this.requireScope();
    const normalizedId = parseRequiredUuid(processId, "processId");
    await this.assertProcessInScope(processes, actor, normalizedId); // segrecorte:F01:list predicate
    return this.readIntents(actor.tenantId, normalizedId);
  }

  async listWithFacts(actor: ImpoundPaymentActorContext, processId: string) {
    const intents = await this.list(actor, processId);
    const items = intents.map(intent => ({ intent }));
    return this.settlementUnit ? this.attachFacts(this.settlementUnit, actor.tenantId, items) :
      items.map(item => ({ ...item, facts: [] }));
  }

  async listHeld(actor: ImpoundPaymentActorContext, query: Record<string, unknown>) {
    const processes = this.requireScope();
    if (!actor.userId) throw notFound();
    const runner = this.requireSettlementUnit();
    const { page, pageSize, offset } = parseHeldPagination(query);
    if (!this.repository.listHeldPage) throw new Error("Held payment storage is unavailable.");
    const scope = await resolveEffectiveActorAccessScope(this.scopeReader!, actor);
    const { items, total } = await this.repository.listHeldPage({
      tenantId: actor.tenantId, scope, offset, limit: pageSize,
      readProcess: async processId => {
        try {
          const process = await processes.get(actor, processId);
          const plate = process && typeof process === "object" && "vehiclePlate" in process && typeof process.vehiclePlate === "string"
            ? process.vehiclePlate : null;
          return { plate };
        } catch (error) {
          if (error instanceof ImpoundError && error.statusCode === 404) return undefined;
          throw error;
        }
      },
    });
    assertRowsBelongToTenant(items.map(item => item.intent), actor.tenantId, INTENTS_TABLE);
    return { items: await this.attachFacts(runner, actor.tenantId, items), page, pageSize, total };
  }

  async applyHeld(actor: ImpoundPaymentActorContext, processId: string, intentId: string, body: unknown) {
    const process = parseRequiredUuid(processId, "processId").toLowerCase();
    const id = parseRequiredUuid(intentId, "intentId").toLowerCase();
    await this.assertProcessInScope(this.requireScope(), actor, process);
    const intent = await this.repository.findById(actor.tenantId, id);
    if (!intent || intent.tenantId !== actor.tenantId || intent.processId !== process) throw notFound();
    return applyHeldPayment(this.requireSettlementUnit(), { actor, intent, ...parseHeldAction(body), confirmedAt: this.clock() });
  }

  private attachFacts<Row extends { intent: ImpoundPaymentIntent }>(runner: SettlementUnitRunner, tenantId: string, items: readonly Row[]) {
    if (!items.length) return Promise.resolve([]);
    return runner.run(tenantId, unit => Promise.all(items.map(async item => ({
      ...item, facts: await readOnlineIntentFacts(unit, item.intent),
    }))));
  }

  private requireSettlementUnit(): SettlementUnitRunner {
    if (!this.settlementUnit) {
      throw new ImpoundPaymentError(503, "ONLINE_PAYMENT_UNAVAILABLE", "settlement_unavailable", "Online settlement is unavailable.");
    }
    return this.settlementUnit;
  }

  private async readIntents(tenantId: string, processId: string): Promise<readonly ImpoundPaymentIntent[]> {
    if (!(await this.repository.processExists(tenantId, processId))) {
      throw notFound();
    }
    const intents = await this.repository.listByProcess(tenantId, processId);
    assertRowsBelongToTenant(intents, tenantId, INTENTS_TABLE);
    return intents;
  }

  // B-LEG-M03-05 (05b-1-R2, R2.4 item 2) — um retrato por meio de `ledgerMethods`, dentro da trava e do `tx` da intenção.
  // As entradas vêm da porta; organização, intenção, operação, autor, pátio e devido vêm do SERVIDOR e vencem o que a porta
  // devolver (a conta do livro confere `YARD + MANAGER = devido`). Toda recusa vira 422 com o `reason` da lista fechada.
  private async buildLedgers(
    methods: readonly PaymentMethod[],
    context: {
      readonly tenantId: string;
      readonly processId: string;
      readonly yardId?: string;
      readonly serviceDueCents: number;
      readonly intentId: string;
      readonly actorId: string;
      readonly at: Date;
    },
  ): Promise<readonly ImpoundPaymentLedgerSnapshot[]> {
    if (methods.length === 0 || !this.ledgerInputs) return [];
    const yardId = context.yardId;
    if (!yardId) {
      throw ledgerUnavailable("ledger_yard_unset");
    }
    const ledgers: ImpoundPaymentLedgerSnapshot[] = [];
    for (const method of methods) {
      const resolution = await this.ledgerInputs.resolve({
        tenantId: context.tenantId,
        yardId,
        processId: context.processId,
        serviceDueCents: context.serviceDueCents,
        method,
        at: context.at,
      });
      if (!resolution.ok) {
        throw ledgerUnavailable(resolution.reason);
      }
      try {
        ledgers.push(
          buildLedgerSnapshot({
            ...resolution.value,
            tenantId: context.tenantId,
            yardId,
            intentId: context.intentId,
            operation: `charge:${method}`,
            serviceDueCents: context.serviceDueCents,
            createdBy: context.actorId,
          }),
        );
      } catch (error) {
        throw ledgerBuildError(error);
      }
    }
    return ledgers;
  }

  // E3-b — o leitor é conferido ANTES de delegar: sem ele, nem o portão de processo nem o repositório são chamados.
  private requireScope(): ImpoundProcessScopePort {
    if (!this.scopeReader || !this.processes) {
      throw new ImpoundPaymentError(503, "ONLINE_PAYMENT_SCOPE_UNAVAILABLE", "scope_reader_unavailable", "Access scope is unavailable.");
    }
    return this.processes;
  }

  // O alcance vem do ATOR autenticado (organização e usuário). Sem usuário não há recorte a resolver: 404 (falha fechada).
  private async assertProcessInScope(processes: ImpoundProcessScopePort, actor: ImpoundPaymentActorContext, processId: string): Promise<unknown> {
    if (!actor.userId) {
      throw notFound();
    }
    try {
      return await processes.get(actor, processId); // segrecorte:F01 predicate
    } catch (error) {
      if (error instanceof ImpoundError && error.statusCode === 404) {
        throw notFound();
      }
      throw error;
    }
  }
}

function ledgerUnavailable(reason: string): ImpoundPaymentError {
  const closed = (LEDGER_REFUSAL_REASONS as readonly string[]).includes(reason) ? reason : "ledger_inputs_unset";
  return new ImpoundPaymentError(422, "ONLINE_PAYMENT_UNAVAILABLE", closed, "Online payment is not available for this process.");
}

// O que a montagem do livro lança (tarifa, conta do livro, validação das partes) vira 422 com o código de origem; o resto
// sobe como está (falha inesperada não vira recusa de negócio).
function ledgerBuildError(error: unknown): unknown {
  if (error instanceof ProviderTariffError || error instanceof ImpoundPaymentLedgerError) {
    return ledgerUnavailable(error.reason);
  }
  if (error instanceof SplitAmountMismatchError || error instanceof SplitDestinationInvalidError) {
    return ledgerUnavailable(error.code);
  }
  return error;
}

function notFound(): ImpoundPaymentError {
  return new ImpoundPaymentError(404, "ONLINE_PAYMENT_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
}

// ── runtime (env-gate memory × prisma), espelha charging/release ─────────────────────────────────────────────

// O devido nunca resolve tarifa (getSettleableDueCents só lê o ledger). Se algo resolvesse, este resolvedor falha fechado:
// sem tarifa, o motor não cria diária de valor 0 (charge.service.ts, F7). H5 da v3.
const NO_TARIFF: TariffResolver = async () => undefined;

export type ImpoundPaymentPorts = {
  readonly connections?: PaymentConnectionPort;
  readonly gate?: OnlinePaymentChannelGate;
  readonly clock?: () => Date;
  readonly ledgerInputs?: ImpoundLedgerInputsPort;
  readonly requery?: ImpoundPaymentRequery;
  readonly resolveCancellation?: ResolveReissueCancellation;
};

function memorySources(): MemoryImpoundPaymentSources {
  const charges = new ChargeService(getMemoryChargeRepositoryForTests(), NO_TARIFF);
  return {
    processState: async (tenantId, processId) => {
      const process = await getMemoryImpoundRepositoryForTests().findProcessById(tenantId, processId);
      if (!process) return undefined;
      const view = await getMemoryReleaseRepositoryForTests().getActiveReleaseView(tenantId, processId);
      return { processStatus: process.status, activeReleaseKind: view?.release.kind, yardId: process.yardId };
    },
    settleableDue: (tenantId, processId) => charges.getSettleableDueCents(tenantId, processId),
    findYardAccount: async (tenantId, yardId) => {
      const yard = await getMemoryYardRepositoryForTests().findYardById(tenantId, yardId);
      if (!yard?.financialAccountId) return undefined;
      return getMemoryFinancialAccountRepositoryForTests().findById(tenantId, yard.financialAccountId);
    },
  };
}

const memoryRepository = new InMemoryImpoundPaymentRepository(memorySources());
let defaultServicePromise: Promise<ImpoundPaymentService> | undefined;

// E3-e — em memória, o leitor é EXPLÍCITO e devolve ORGANIZATION ao ator autenticado (o runtime de memória não tem concessão
// persistida). Ausência de leitor nunca vira ORGANIZATION: o construtor sem leitor responde 503.
export const ORGANIZATION_SCOPE_READER: UserAccessScopeReader = {
  listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
};

export function createMemoryImpoundPaymentService(ports: ImpoundPaymentPorts = {}): ImpoundPaymentService {
  const scopeReader = ORGANIZATION_SCOPE_READER;
  const processes = new ImpoundService(getMemoryImpoundRepositoryForTests(), undefined, scopeReader);
  const charges = new ChargeService(getMemoryChargeRepositoryForTests(), NO_TARIFF);
  const runner = createMemorySettlementUnitRunner(
    getMemoryChargeRepositoryForTests(), getMemoryImpoundRepositoryForTests(),
    (tenantId, processId, now, actorId) => charges.accrueProcess(tenantId, processId, now, actorId),
    undefined, getMemoryYardRepositoryForTests(),
  );
  return new ImpoundPaymentService(memoryRepository, ports.connections, ports.gate, ports.clock, scopeReader, processes, ports.ledgerInputs, runner, ports.requery, ports.resolveCancellation);
}

export function getMemoryImpoundPaymentRepositoryForTests(): InMemoryImpoundPaymentRepository {
  return memoryRepository;
}

export function resetImpoundPaymentRuntimeForTests(): void {
  memoryRepository.reset();
  memoryRepository.setSourcesForTests(memorySources());
  defaultServicePromise = undefined;
}

// Sem o REC-04 e o REC-02a, as portas são as de PADRÃO FAIL-CLOSED: nenhuma cobrança nasce em produção.
export async function createDefaultImpoundPaymentService(): Promise<ImpoundPaymentService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryImpoundPaymentService();
  }
  defaultServicePromise ??= createPrismaImpoundPaymentService();
  return defaultServicePromise;
}

async function createPrismaImpoundPaymentService(): Promise<ImpoundPaymentService> {
  const { prisma } = await import("../../database/prisma.js");
  return buildPrismaImpoundPaymentService(prisma, {
    async requery(intent, revalidateScope) {
      const { createRuntimePatioRequery } = await import("../subscription-billing/outbox/channel.runtime.js");
      return createRuntimePatioRequery(prisma, intent, revalidateScope);
    },
    async resolveCancellation(intent) {
      const { createRecordedPatioPaymentPortResolver } = await import("../subscription-billing/outbox/channel.runtime.js");
      return createRecordedPatioPaymentPortResolver(prisma)(intent);
    },
  });
}

// B-SEG-RECORTE-PATIO F01 (R2.3, E3-a/E3-b) — a ÚNICA composição Prisma do serviço: o default de produção a chama com o
// Prisma global; o teste -db, com o client do papel sem bypass. Repositório, leitor canônico e o `ImpoundService` do portão
// usam o MESMO client; o portão usa o MESMO leitor.
export async function buildPrismaImpoundPaymentService(client: PrismaClient, ports: ImpoundPaymentPorts = {}): Promise<ImpoundPaymentService> {
  const [{ RlsPrismaImpoundPaymentRepository }, { RlsPrismaImpoundRepository }, { PrismaSettlementUnitRunner }] = await Promise.all([
    import("./impound-payment-prisma.repository.js"),
    import("../impound/impound-prisma.repository.js"),
    import("../charging/charge-prisma.repository.js"),
  ]);
  const scopeReader: UserAccessScopeReader | undefined = new RlsUserAccessScopeRepository(client); // segrecorte:F01 wire
  const processes = scopeReader ? new ImpoundService(new RlsPrismaImpoundRepository(client), undefined, scopeReader) : undefined;
  // B-LEG-M03-05 (05b-1-R2, R2.4 item 7) — sem porta de entradas injetada, a que RECUSA: nenhuma cobrança de um meio nasce
  // em produção até a fatia que liga a regra de repasse, a tarifa e a margem do M05-01 F2.
  return new ImpoundPaymentService(
    new RlsPrismaImpoundPaymentRepository(client),
    ports.connections ?? new YardPaymentConnectionPort(client),
    ports.gate,
    ports.clock,
    scopeReader,
    processes,
    ports.ledgerInputs ?? REFUSING_LEDGER_INPUTS_PORT,
    new PrismaSettlementUnitRunner(client),
    ports.requery,
    ports.resolveCancellation,
  );
}
