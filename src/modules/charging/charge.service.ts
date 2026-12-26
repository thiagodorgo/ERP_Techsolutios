import { randomUUID } from "node:crypto";

import { createLogger } from "../../infra/logging/logger.js";

import { BUSINESS_TIMEZONE, deriveBusinessDate, deriveCompetencia } from "../../config/business-time.js";
import { env } from "../../config/env.js";
import {
  accountInactiveError,
  currencyMismatchError,
  invalidAccountReferenceError,
  type AccountReader,
  type FinancialAccountRef,
} from "../financial-entries/financial-entry.repository.js";
import { applyTitlePaymentInUnit, assertTitlePaymentPeriodInUnit } from "../financial-entries/financial-entry.service.js";
import { runLedgerWrite } from "../financial-entries/ledger-conflict-retry.js";
import { getMemoryImpoundRepositoryForTests } from "../impound/impound.service.js";
import { getMemoryYardRepositoryForTests } from "../yard/yard.service.js";
import type { ServiceCatalogRepository } from "../service-catalog/service-catalog.repository.js";
import { withChargeCatalogNames } from "./charge.names.js";
import { getMemoryServiceCatalogRepositoryForTests } from "../service-catalog/service-catalog.service.js";
import { getMemoryPriceTableRepositoryForTests } from "../price-tables/price-table.service.js";
import { resolvePublishedPriceTableIdsScoped } from "../price-tables/price-table-resolution.js";
import { createMemoryResolveTariff, type TariffResolver } from "../tariffs/tariff-resolution.js";
import { getMemoryTariffRepositoryForTests } from "../tariffs/tariff.service.js";
import type { EntryChargeOptionPorts } from "./charge.entry-options.js";
import { ChargeEntryItemError, canonicalEntryRequestHash, validateEntryComposition, type ResolvedEntryItem } from "./charge.entry.js";
import { buildAccrualParams, computeDuePeriods, localWallClock, summarizeAccrual, type DuePeriod } from "./charge.accrual.js";
import { assertSettlementBeforeAuctionList } from "./charge.settlement-cutoff.js";
import {
  replaySettlementReversal,
  reversalDuplicateActionError,
  runSettlementReversalInUnit,
  settlementAlreadyReversedError,
  settlementNotFoundError,
  settlementReversedError,
} from "./charge.settlement-reversal.js";
import {
  countsInDailyQueue,
  createMemorySettlementUnitRunner,
  dailyNetCents,
  dailyQueue,
  dailyUncoveredPeriodSeqs,
  ENTRY_CORRECTION_DAILY_REVERSAL_TEXT,
  getMemoryManualSettlementStoreForTests,
  getMemorySettlementReversalStoreForTests,
  InMemoryChargeRepository,
  clientActionConflictError,
  InMemoryRemovalUnitRunner,
  isFullyReversedDaily,
  isRemovalExitAdjustment,
  isSystemDailyReversalText,
  type ChargeRepository,
  type ReconcileRemovalExitInput,
  type ReconcileRemovalExitResult,
} from "./charge.repository.js";
import { createRemovalTariffResolver } from "./charge-removal-tariff.js";
import {
  assertChargeProcessInScope,
  chargeScopeTestHooks,
  defaultChargeProcessReader,
  type ChargeProcessReader,
} from "./charge.process-access.js";
import {
  ChargeError,
  ManualSettlementDuplicateActionError,
  RemovalDuplicateActionError,
  SettlementReversalDuplicateError,
  type AccrualContext,
  type AccrueProcessResult,
  type ChargeActorContext,
  type ChargeActorReadScope,
  type ChargeKind,
  type ChargeStatement,
  type ChargeStatementCap,
  type DailyPoster,
  type EstornoInstruction,
  type ManualSettlementReceipt,
  type ManualSettlementReceiptDetail,
  type ManualSettlementReceiptLineV2,
  type ManualSettlementReceiptPayer,
  type ManualSettlementReceiptV2,
  type ManualSettlementResult,
  type SettlementReversalResult,
  type SettlementProcessRef,
  type SettlementReceiptListItem,
  type SettlementReceiptSources,
  type ProcessCharge,
  type CreateChargeWithItemInput,
  type EntryCompositionReceipt,
  type ManualChargeKey,
  type SubmitManualChargeResult,
  type RegisterEntryCompositionResult,
  type RemovalUnitRunner,
  type ReleaseChargeState,
  type ServiceCatalogMetaResolver,
  type SettlementUnitContext,
  type SettlementUnitResolver,
  type SettlementUnitRunner,
} from "./charge.types.js";
import {
  buildSettlementFingerprint,
  buildSettlementReversalFingerprint,
  assertEntryChargeDecimal12_2,
  manualRequestHash,
  moneyToCents,
  multiplyMoney,
  optionalString,
  parseCurrency,
  parseInformedQuantity,
  parseManualChargeKind,
  parseManualValueChargeKind,
  parseMoney,
  parseOptionalDateOnly,
  parseOptionalUuid,
  parseRequiredUuid,
  parseSettlementBody,
  parseSettlementReversalBody,
  toMoneyString,
  type SettlementBody,
} from "./charge.validators.js";

type RawRecord = Record<string, unknown>;

// B-GRV-VARREDURA-DIARIA-500 — a volta percorre TODOS os processos por cursor, em páginas, e grava onde parou a cada
// CHECKPOINT_PROCESSES processos ou CHECKPOINT_MS. A reserva vence sozinha se o servidor cair no meio.
const CANDIDATE_PAGE = 200;
const CHECKPOINT_PROCESSES = 25;
const CHECKPOINT_MS = 30_000;
const RUN_LEASE_MS = 600_000;
// Linhas de aviso por volta; acima disso só o resumo por motivo, no fim (milhares de veículos sem tarifa a cada hora).
const LAP_LOG_LINES = 20;
// C4 — observabilidade do fail-closed POR PROCESSO (sem PII: só tenantId/processId/reason). O error_count no
// DailyAccrualRun conta; o log warn torna a diária bloqueada RASTREÁVEL na operação.
const logger = createLogger();

export type TenantAccrualScanResult = {
  readonly runId: string;
  readonly processed: number;
  readonly accrued: number;
  readonly errors: number;
};

export type TenantAccrualSliceOptions = {
  // Milissegundos; lido de novo a cada processo (a passada é longa e a diária leva a hora em que foi lançada).
  readonly clock: () => number;
  readonly maxProcesses: number;
  readonly maxMs: number;
  readonly minIntervalMs: number;
};

// Uma fatia da volta. As contagens são SÓ desta fatia; as da volta inteira ficam no DailyAccrualRun.
//   completed  todos os processos visitados        partial  acabou a fatia; `remaining` diz quantos faltam
//   busy       outra passada está com a volta      not_due  a última volta completa é recente demais
//   lost       a reserva venceu e outra passada tomou a volta: esta parou sem gravar mais nada
export type TenantAccrualSliceResult = {
  readonly outcome: "completed" | "partial" | "busy" | "not_due" | "lost";
  readonly runId?: string;
  readonly processed: number;
  readonly accrued: number;
  readonly errors: number;
  readonly remaining?: number;
};

type AccrualWarn = (fields: Record<string, unknown> & { readonly reason: string }, message: string) => void;
const warnAccrual: AccrualWarn = (fields, message) => logger.warn(fields, message);

// Avisos de UMA volta, em memória: quantas linhas já saíram e quantos avisos por motivo.
class LapLog {
  private lines = 0;
  readonly reasons = new Map<string, number>();
  constructor(readonly runId: string) {}

  // Conta o motivo e diz se a linha ainda cabe no limite da volta.
  admit(reason: string): boolean {
    this.reasons.set(reason, (this.reasons.get(reason) ?? 0) + 1);
    this.lines += 1;
    return this.lines <= LAP_LOG_LINES;
  }
}

// entryBranchId ausente conserva os dublês anteriores; null significa entrada sem filial.
function entryBranchForAccrual(ctx: AccrualContext): string | undefined {
  return ctx.entryBranchId === undefined ? ctx.branchId : ctx.entryBranchId ?? undefined;
}

export class ChargeService {
  private readonly lapLogs = new Map<string, LapLog>();

  constructor(
    private readonly repository: ChargeRepository,
    private readonly resolveTariff: TariffResolver,
    // B-LEG-M03-03b: termos do catálogo (franquia e teto) por porta de LEITURA do service-catalog. Sem composição,
    // falha FECHADO (o lançamento com item responde no_current_tariff; nunca aplica "sem franquia/sem teto" em silêncio).
    private readonly resolveCatalogMeta: ServiceCatalogMetaResolver = NO_CATALOG_TERMS,
    private readonly catalogForNames?: Pick<ServiceCatalogRepository, "findById">,
    // B-LEG-M03-04a — unidade do ato de quitação (UMA transação por ato) e leitor de contas do fast-fail de
    // pool; injetáveis para teste, default pelo env-gate memory×prisma (createDefaultSettlement* abaixo).
    // Ficam DEPOIS de catalogForNames (posição vinda da main) para não deslocar nenhum chamador posicional.
    private readonly resolveSettlementUnit: SettlementUnitResolver = createDefaultSettlementUnitRunner,
    private readonly resolveAccountReader: () => Promise<AccountReader> = createDefaultSettlementAccountReader,
    private readonly resolveRemovalUnit: () => Promise<RemovalUnitRunner> = createDefaultRemovalUnitRunner,
    // B-LEG-M03-03r — o leitor do portão de pátio (o `ImpoundService.get`, que aplica o predicado canônico). Fica no
    // FIM para não deslocar nenhum chamador posicional; injetável para teste.
    private readonly getProcess: ChargeProcessReader = defaultChargeProcessReader,
    // B-LEG-M03-04b (F2b) — leitor do binário do logo congelado no recibo (anexo da filial, por PK). Fica no FIM
    // para não deslocar nenhum chamador posicional; injetável para teste.
    private readonly resolveReceiptLogoReader: () => Promise<ReceiptLogoReader> = defaultReceiptLogoReader,
  ) {}

  // B-LEG-M03-08a — o motor da varredura deste serviço, entregue à unidade do ato.
  private readonly postDailies: DailyPoster = (tenantId, processId, now, actorId) => this.accrueProcess(tenantId, processId, now, actorId);

  // B-LEG-M03-03r — portão de pátio de TODO método de ator da cobrança (rejeição antecipada, antes de replay, trava,
  // unidade ou leitura de dinheiro): fora do recorte = processo de id desconhecido (404 uniforme).
  private async assertProcessInScope(actor: ChargeActorContext, processId: string, notFound: () => ChargeError = processNotFoundError): Promise<void> {
    await assertChargeProcessInScope(actor, processId, this.getProcess, notFound);
  }

  // B-LEG-M03-03r — unidade de leitura de dinheiro de um ator. No Postgres, uma transação RLS com o processo FOR
  // SHARE e a guarda de pátio disponível ao trabalho; sem unidade (memória), o próprio repositório e guarda vazia
  // (a memória é da organização inteira e não tem concorrência).
  private withActorReadUnit<T>(
    actor: ChargeActorContext,
    processId: string,
    notFound: () => ChargeError,
    work: (scope: ChargeActorReadScope) => Promise<T>,
  ): Promise<T> {
    const unit = this.repository.actorReadUnit;
    if (unit) return unit.run(actor, processId, notFound, work);
    return work({ charges: this.repository, assertActorInScope: async () => undefined });
  }

  async createRemoval(actor: ChargeActorContext, processId: string, body: RawRecord): Promise<ProcessCharge> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    await this.assertProcessInScope(actor, normalizedId); // recorte-patio-03r removal
    const allowed = new Set(["client_action_id"]);
    const unexpected = Object.keys(body).find((key) => !allowed.has(key));
    if (unexpected) {
      throw new ChargeError(400, "CHARGE_INVALID", "unexpected_field", `O campo ${unexpected} não é aceito neste acionamento.`);
    }
    const clientActionId = parseRequiredUuid(body.client_action_id, "client_action_id");
    const unit = await this.resolveRemovalUnit();
    const execute = () =>
      unit.run(actor.tenantId, async (context) => {
        // B-LEG-M03-03r — processo FOR UPDATE → pátio e ator FOR SHARE → concessões relidas NESTA tx, ANTES do
        // replay por chave e de qualquer escrita: revogado ou movido depois do portão = 404, nada gravado.
        await context.lockProcessAndAssertScope?.(actor, normalizedId); // recorte-patio-03r tx-removal
        const byAction = await context.charges.findRemovalByClientAction(actor.tenantId, clientActionId);
        if (byAction) {
          if (byAction.processId === normalizedId) return byAction;
          throw new ChargeError(409, "CHARGE_CONFLICT", "client_action_id_reused", "A chave de ação já foi usada em outro processo.");
        }
        const accrual = await context.charges.loadAccrualContext(actor.tenantId, normalizedId);
        if (!accrual) {
          throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
        }
        const serviceCatalogId = await context.resolveCatalog(actor.tenantId);
        if (!serviceCatalogId) {
          throw new ChargeError(
            422,
            "CHARGE_INVALID",
            "removal_service_catalog_unresolved",
            "Não foi possível resolver um único serviço de remoção ativo.",
          );
        }
        const resolveRemovalTariff = createRemovalTariffResolver(
          context.tariffRepo,
          context.scopedResolver,
          (trace) => context.recordTieBreak(trace, actor.userId),
        );
        const tariff = await resolveRemovalTariff({
          tenantId: actor.tenantId,
          serviceCatalogId,
          scope: accrual.scope,
          branchId: entryBranchForAccrual(accrual),
          vehicleCategory: accrual.vehicleCategory,
          date: accrual.enteredAt ?? new Date(),
        });
        if (!tariff) {
          throw new ChargeError(
            422,
            "CHARGE_INVALID",
            "tariff_not_found_for_service",
            "Não há tarifa publicada e vigente para o serviço de remoção.",
          );
        }
        return context.charges.createRemovalCharge({
          tenantId: actor.tenantId,
          processId: normalizedId,
          clientActionId,
          serviceCatalogId,
          tariffId: tariff.id,
          unitAmount: toMoneyString(tariff.unitPrice),
          currency: tariff.currency,
          actorId: actor.userId,
          occurredAt: new Date(),
        });
      });
    try {
      return await execute();
    } catch (error) {
      if (!(error instanceof RemovalDuplicateActionError)) throw error;
      // B-LEG-M03-03r — o perdedor do P2002 só devolve o recibo do vencedor se o ator AINDA alcança o processo.
      await chargeScopeTestHooks().beforeDuplicateReplay?.("removal", actor, normalizedId);
      await assertChargeProcessInScope(actor, normalizedId, this.getProcess); // recorte-patio-03r replay-removal
      const winner = await unit.peekRemoval(actor.tenantId, clientActionId);
      if (winner?.processId === normalizedId) return winner;
      throw new ChargeError(409, "CHARGE_CONFLICT", "client_action_id_reused", "A chave de ação já foi usada em outro processo.");
    }
  }

  async reconcileRemovalToExit(input: ReconcileRemovalExitInput): Promise<ReconcileRemovalExitResult> {
    return this.repository.reconcileRemovalExit(input, async (removal, context) => {
      if (!removal.serviceCatalogId) return undefined;
      const tariff = await this.resolveTariff({
        tenantId: input.tenantId,
        serviceCatalogId: removal.serviceCatalogId,
        scope: context.scope,
        branchId: entryBranchForAccrual(context),
        vehicleCategory: context.vehicleCategory,
        date: input.occurredAt,
      });
      if (!tariff) return undefined;
      return { amount: toMoneyString(tariff.unitPrice), tariffId: tariff.id, currency: tariff.currency };
    });
  }

  async getEntryTariffWarning(
    tenantId: string,
    processId: string,
    at: Date = new Date(),
  ): Promise<{ readonly code: "NO_CURRENT_TARIFF"; readonly message: string } | undefined> {
    const ctx = await this.repository.loadAccrualContext(tenantId, processId);
    if (!ctx?.dailyServiceCatalogId) {
      return { code: "NO_CURRENT_TARIFF", message: "Não há tarifa vigente para a filial e a categoria do veículo." };
    }
    const tariff = await this.resolveTariff({
      tenantId,
      serviceCatalogId: ctx.dailyServiceCatalogId,
      scope: ctx.scope,
      branchId: entryBranchForAccrual(ctx),
      vehicleCategory: ctx.vehicleCategory,
      date: ctx.enteredAt ?? at,
    });
    return tariff
      ? undefined
      : { code: "NO_CURRENT_TARIFF", message: "Não há tarifa vigente para a filial e a categoria do veículo." };
  }

  // GET /impound-processes/:id/charges — o ledger (charging:read).
  async list(actor: ChargeActorContext, processId: string): Promise<readonly ProcessCharge[]> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    await this.assertProcessInScope(actor, normalizedId); // recorte-patio-03r list
    const charges = await this.withActorReadUnit(actor, normalizedId, processNotFoundError, async (scope) => {
      await scope.assertActorInScope(); // recorte-patio-03r read-ledger
      return scope.charges.listCharges({ tenantId: actor.tenantId, processId: normalizedId });
    });
    return this.catalogForNames ? withChargeCatalogNames(actor.tenantId, charges, this.catalogForNames) : charges;
  }

  // B-GRV-COBRANCA-MANUAL-REENVIO — a porta HTTP do lançamento à mão, com ou sem item. Com chave, o mesmo pedido devolve
  // a cobrança já gravada (nenhuma linha, evento ou auditoria nova) e a chave com outro pedido é recusada. A chave é
  // relida depois de QUALQUER recusa, com a transação já desfeita: o primeiro envio pode ter confirmado no meio. Sem
  // chave, a via de hoje.
  async submitManual(actor: ChargeActorContext, processId: string, body: RawRecord, hasItem: boolean): Promise<SubmitManualChargeResult> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    await this.assertProcessInScope(actor, normalizedId); // recorte-patio-03r submit
    const manualActionId = parseOptionalUuid(body.client_action_id ?? body.clientActionId, "clientActionId")?.toLowerCase();
    const key = manualActionId === undefined ? undefined : { manualActionId, manualRequestHash: manualRequestHash(normalizedId, body, hasItem) };
    const attempt = () => (hasItem ? this.createWithItem(actor, normalizedId, body, key) : this.createManual(actor, normalizedId, body, key));
    if (key === undefined) return { charge: await attempt(), replayed: false };
    const known = await this.findManualReplay(actor, normalizedId, key);
    if (known !== undefined) return { charge: known, replayed: true };
    try {
      return { charge: await attempt().catch(rethrowKeyCollision), replayed: false };
    } catch (error) {
      const late = await this.findManualReplay(actor, normalizedId, key);
      if (late === undefined) throw error;
      return { charge: late, replayed: true };
    }
  }

  // A cobrança já gravada com a chave, lida no recorte de pátio do ator (fora dele, 404). Outro pedido, outra pessoa ou
  // outro processo com a mesma chave: 409 sem detalhes.
  private async findManualReplay(actor: ChargeActorContext, processId: string, key: ManualChargeKey): Promise<ProcessCharge | undefined> {
    const found = await this.withActorReadUnit(actor, processId, processNotFoundError, async (scope) => {
      await scope.assertActorInScope();
      return scope.charges.findManualChargeByAction(actor.tenantId, key.manualActionId);
    });
    if (found === undefined) return undefined;
    // O processo faz parte da impressão digital: a chave usada em outro processo também cai aqui.
    if (found.createdBy !== actor.userId || found.manualRequestHash !== key.manualRequestHash) throw clientActionConflictError();
    return found.charge;
  }

  // POST /impound-processes/:id/charges — REMOVAL/ADDITIONAL/ADJUSTMENT manual (charging:create). DAILY é privativa
  // do motor. ADJUSTMENT (RN-DIA-05) exige o encargo corrigido + carrega delta COM SINAL (append-only, nunca UPDATE).
  async createManual(actor: ChargeActorContext, processId: string, body: RawRecord, key?: ManualChargeKey): Promise<ProcessCharge> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    await this.assertProcessInScope(actor, normalizedId); // recorte-patio-03r manual
    const kind = parseManualValueChargeKind(body.kind);
    // Contrato do ledger (CHECK do banco): unit_amount/quantity SEMPRE >= 0 (magnitude); só total_amount carrega o
    // SINAL, e apenas para ADJUSTMENT (delta com sinal — D-Ω5P-CHG-04). Um ajuste de redução = total_amount negativo.
    const signed = kind === "ADJUSTMENT";
    const quantity = parseMoney(body.quantity ?? "1", "quantity");
    const unitAmount = parseMoney(body.unit_amount ?? body.unitAmount, "unitAmount");
    const rawTotal = body.total_amount ?? body.totalAmount;
    const totalAmount =
      rawTotal === undefined || rawTotal === null || rawTotal === ""
        ? multiplyMoney(quantity, unitAmount)
        : parseMoney(rawTotal, "totalAmount", signed);
    const adjustmentOfChargeId = parseOptionalUuid(body.adjustment_of_charge_id ?? body.adjustmentOfChargeId, "adjustmentOfChargeId");
    if (signed && !adjustmentOfChargeId) {
      throw new ChargeError(422, "CHARGE_INVALID", "adjustment_target_required", "An ADJUSTMENT must reference the corrected charge (adjustmentOfChargeId).");
    }
    // C5 — valida o ALVO do ADJUSTMENT: tem de existir e ser do MESMO process_id/tenant (a trilha da correção
    // aponta um encargo REAL do próprio processo). Inócuo p/ dinheiro (o total vem do body), mas fecha a integridade
    // da trilha append-only. Reusa listCharges (escopado por tenant+process) — sem FK dura (linkage soft da casa).
    if (signed && adjustmentOfChargeId) {
      const ledger = await this.repository.listCharges({ tenantId: actor.tenantId, processId: normalizedId });
      const target = ledger.find((charge) => charge.id === adjustmentOfChargeId);
      if (!target) {
        throw new ChargeError(422, "CHARGE_INVALID", "adjustment_target_not_found", "The referenced charge does not exist for this process/tenant.");
      }
      if (target.kind === "ADJUSTMENT") {
        throw new ChargeError(422, "CHARGE_INVALID", "adjustment_of_adjustment", "An ADJUSTMENT cannot target another ADJUSTMENT.");
      }
    }
    const description = optionalString(body.description);
    if (isSystemDailyReversalText(description)) throw reservedDescriptionError(); // RESERVED_REVERSAL_TEXT
    return this.repository.createManualCharge({
      tenantId: actor.tenantId,
      processId: normalizedId,
      kind,
      description,
      quantity,
      unitAmount,
      totalAmount,
      currency: parseCurrency(body.currency),
      refDate: parseOptionalDateOnly(body.ref_date ?? body.refDate, "refDate"),
      adjustmentOfChargeId,
      actorId: actor.userId,
      occurredAt: new Date(),
      scopeActor: actor,
      ...key,
    });
  }

  // B-LEG-M03-03b — POST …/charges COM serviceCatalogId: o servidor resolve a tarifa vigente na ENTRADA do processo
  // (R-3), a modalidade e os termos do catálogo (franquia e teto); o repositório lê a base do teto SOB a trava e
  // aplica R-1 a R-3 (applyItemTerms). Nunca cobra zero em silêncio: sem tarifa → 422 no_current_tariff; tarifa sem
  // modalidade → 422 billing_mode_unset. A diária é privativa do motor (422 daily_is_engine_only). O unitário só vem
  // do corpo na modalidade AMOUNT (Por Valor, quantidade 1); fora dela → 422 unit_amount_not_allowed.
  async createWithItem(actor: ChargeActorContext, processId: string, body: RawRecord, key?: ManualChargeKey): Promise<ProcessCharge> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    await this.assertProcessInScope(actor, normalizedId); // recorte-patio-03r item
    const serviceCatalogId = parseRequiredUuid(body.serviceCatalogId ?? body.service_catalog_id, "serviceCatalogId");
    const kind = parseManualChargeKind(body.kind);
    if (kind === "ADJUSTMENT") {
      // O ajuste com sinal continua sendo o lançamento manual sem item (A-18): item do catálogo é REMOVAL ou ADDITIONAL.
      throw new ChargeError(400, "CHARGE_INVALID", "invalid_kind", "A charge with a catalog item must be REMOVAL or ADDITIONAL.");
    }
    const ctx = await this.repository.loadAccrualContext(actor.tenantId, normalizedId);
    if (!ctx) {
      throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    // Serviço inexistente (ou de outra organização) não tem tarifa vigente: mesma recusa, nunca um zero silencioso.
    const catalogTerms = await this.resolveCatalogMeta({ tenantId: actor.tenantId, serviceCatalogId });
    if (!catalogTerms) {
      throw new ChargeError(422, "CHARGE_INVALID", "no_current_tariff", "There is no current tariff for this service.");
    }
    const tariff = await this.resolveTariff({
      tenantId: actor.tenantId,
      serviceCatalogId,
      scope: ctx.scope,
      branchId: kind === "REMOVAL" ? entryBranchForAccrual(ctx) : ctx.branchId,
      vehicleCategory: ctx.vehicleCategory,
      // Regra do dono já aplicada no motor: o processo conserva a tarifa vigente na entrada (sem entrada, agora).
      date: ctx.enteredAt ?? new Date(),
    });
    if (!tariff) {
      throw new ChargeError(422, "CHARGE_INVALID", "no_current_tariff", "There is no current tariff for this service.");
    }
    const billingMode = tariff.billingMode;
    if (!billingMode) {
      throw new ChargeError(422, "CHARGE_INVALID", "billing_mode_unset", "The tariff of this service has no billing mode.");
    }
    if (billingMode === "DAILY") {
      throw new ChargeError(422, "CHARGE_INVALID", "daily_is_engine_only", "Daily charges are produced by the accrual engine only.");
    }
    const bodyUnitAmount = body.unitAmount ?? body.unit_amount;
    const hasBodyUnitAmount = bodyUnitAmount !== undefined && bodyUnitAmount !== null && bodyUnitAmount !== "";
    if (hasBodyUnitAmount && billingMode !== "AMOUNT") {
      throw new ChargeError(422, "CHARGE_INVALID", "unit_amount_not_allowed", "unitAmount is only accepted for the AMOUNT billing mode.");
    }
    const rawInformed = body.informedQuantity ?? body.informed_quantity;
    let informedQuantity: string;
    let unitAmount: string;
    if (billingMode === "AMOUNT") {
      informedQuantity = "1.00"; // Por Valor: 1 × o valor digitado (legado F2/regras.md 3.11)
      unitAmount = parseMoney(bodyUnitAmount, "unitAmount");
    } else {
      informedQuantity =
        billingMode === "UNIT" && (rawInformed === undefined || rawInformed === null || rawInformed === "")
          ? "1.00"
          : parseInformedQuantity(rawInformed, "informedQuantity");
      unitAmount = toMoneyString(tariff.unitPrice);
    }
    return this.repository.createChargeWithItem({
      tenantId: actor.tenantId,
      processId: normalizedId,
      kind,
      serviceCatalogId,
      tariffId: tariff.id,
      billingMode,
      informedQuantity,
      franchise: catalogTerms.freeAllowance,
      itemCap: catalogTerms.quantityCap,
      unitAmount,
      currency: tariff.currency ?? "BRL",
      description: optionalString(body.description),
      refDate: parseOptionalDateOnly(body.ref_date ?? body.refDate, "refDate"),
      actorId: actor.userId,
      occurredAt: new Date(),
      scopeActor: actor,
      ...key,
    });
  }

  async getEntryComposition(actor: ChargeActorContext, processId: string) {
    const normalizedId = parseRequiredUuid(processId, "processId");
    await this.assertProcessInScope(actor, normalizedId); // recorte-patio-03r entry-get
    // B-LEG-M03-03r — o recibo da entrada é lido na unidade de leitura, com o recorte decidido nela.
    const receipt = await this.withActorReadUnit(actor, normalizedId, processNotFoundError, async (scope) => {
      await scope.assertActorInScope();
      if (!await scope.charges.loadAccrualContext(actor.tenantId, normalizedId)) {
        throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
      }
      return scope.charges.getEntryComposition(actor.tenantId, normalizedId);
    });
    return receipt
      ? { registered: true, exempt: receipt.exempt, exemptionReason: receipt.exemptionReason ?? null, itemCount: receipt.chargeIds.length, createdAt: receipt.createdAt }
      : { registered: false, exempt: false, exemptionReason: null, itemCount: 0, createdAt: null };
  }

  // B-LEG-M03-03r (EMENDA-C9-03R, Opção A) — leitura de SISTEMA do recibo da entrada, para a guarda da transição
  // RECEPTION→ACTIVE_CUSTODY (R-7). Quem chama é o leitor padrão do impound, que só chega aqui DEPOIS do portão
  // humano da transição (`transition` → `this.get(actor, …)`). Sem ator e sem autorização própria; nenhuma rota a
  // chama: valida o id e lê só o repositório (sem `loadAccrualContext`). Recibo ou undefined.
  async getEntryCompositionReceipt(tenantId: string, processId: string): Promise<EntryCompositionReceipt | undefined> {
    return this.repository.getEntryComposition(tenantId, parseRequiredUuid(processId, "processId"));
  }

  async registerEntryComposition(actor: ChargeActorContext, processId: string, body: RawRecord): Promise<RegisterEntryCompositionResult> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    await this.assertProcessInScope(actor, normalizedId); // recorte-patio-03r entry-post
    const clientActionId = parseRequiredUuid(body.clientActionId ?? body.client_action_id, "clientActionId");
    const exemptionReason = optionalString(body.exemptionReason ?? body.exemption_reason, 500);
    const rawItems = body.items;
    if (rawItems !== undefined && !Array.isArray(rawItems)) throw new ChargeError(400, "CHARGE_INVALID", "invalid_items", "items must be an array.");
    const itemBodies: RawRecord[] = [];
    const requested: Array<Record<string, unknown>> = [];
    for (const raw of (rawItems ?? []) as unknown[]) {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new ChargeError(400, "CHARGE_INVALID", "invalid_items", "Each item must be an object.");
      const item = raw as RawRecord;
      itemBodies.push(item);
      const serviceCatalogId = parseRequiredUuid(item.serviceCatalogId ?? item.service_catalog_id, "serviceCatalogId");
      const kind = item.kind === undefined ? "ADDITIONAL" : parseManualChargeKind(item.kind);
      if (kind === "ADJUSTMENT") throw new ChargeError(400, "CHARGE_INVALID", "invalid_kind", "Entry items must be REMOVAL or ADDITIONAL.");
      requested.push({
        serviceCatalogId,
        kind,
        informedQuantity: canonicalClientValue(item.informedQuantity ?? item.informed_quantity),
        unitAmount: canonicalClientValue(item.unitAmount ?? item.unit_amount),
      });
    }
    validateRequestedEntryShape(requested.length, exemptionReason);
    if (exemptionReason && !actor.permissions.includes("charging:create")) {
      throw new ChargeError(403, "CHARGE_FORBIDDEN", "entry_exemption_forbidden", "A isenção da entrada exige permissão específica.");
    }
    const requestHash = canonicalEntryRequestHash({ clientActionId, items: requested, exemptionReason: exemptionReason ?? null });
    // B-LEG-M03-03r (E-5) — sem replay fora da unidade: o recibo só é lido DENTRO de registerEntryComposition do
    // repositório, depois da trava do processo e da guarda de pátio (tx-entry).

    const drafts: CreateChargeWithItemInput[] = [];
    const resolved: ResolvedEntryItem[] = [];
    for (const [itemIndex, item] of itemBodies.entries()) {
      let draft: CreateChargeWithItemInput;
      try {
        draft = await this.resolveEntryChargeDraft(actor, normalizedId, item);
      } catch (error) {
        if (error instanceof ChargeError && !(error instanceof ChargeEntryItemError) && error.statusCode === 422) {
          const serviceCatalogId = requested[itemIndex]?.serviceCatalogId;
          throw new ChargeEntryItemError(
            error.statusCode,
            error.reason,
            error.message,
            itemIndex,
            typeof serviceCatalogId === "string" ? serviceCatalogId : undefined,
          ); // M03-03e-b resolve item
        }
        throw error;
      }
      drafts.push(draft);
      resolved.push({
        serviceCatalogId: draft.serviceCatalogId, kind: draft.kind, billingMode: draft.billingMode,
        informedQuantity: draft.informedQuantity, unitAmount: draft.unitAmount,
        freeAllowance: draft.franchise === null ? null : String(draft.franchise),
        quantityCap: draft.itemCap === null ? null : String(draft.itemCap),
      });
    }
    const validated = validateEntryComposition({ items: resolved, exemptionReason });
    return this.repository.registerEntryComposition({
      tenantId: actor.tenantId, actorUserId: actor.userId, clientActionId, processId: normalizedId,
      requestHash, exemptionReason: validated.exemptionReason, charges: drafts, scopeActor: actor,
    });
  }

  private async resolveEntryChargeDraft(actor: ChargeActorContext, processId: string, body: RawRecord): Promise<CreateChargeWithItemInput> {
    const serviceCatalogId = parseRequiredUuid(body.serviceCatalogId ?? body.service_catalog_id, "serviceCatalogId");
    const parsedKind = body.kind === undefined ? "ADDITIONAL" : parseManualChargeKind(body.kind);
    if (parsedKind === "ADJUSTMENT") throw new ChargeError(400, "CHARGE_INVALID", "invalid_kind", "Entry items must be REMOVAL or ADDITIONAL.");
    const ctx = await this.repository.loadAccrualContext(actor.tenantId, processId);
    if (!ctx) throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    const catalogTerms = await this.resolveCatalogMeta({ tenantId: actor.tenantId, serviceCatalogId });
    if (!catalogTerms) throw new ChargeError(422, "CHARGE_INVALID", "no_current_tariff", "There is no current tariff for this service.");
    const tariff = await this.resolveTariff({ tenantId: actor.tenantId, serviceCatalogId, scope: ctx.scope, branchId: parsedKind === "REMOVAL" ? entryBranchForAccrual(ctx) : ctx.branchId, vehicleCategory: ctx.vehicleCategory, date: ctx.enteredAt ?? new Date() });
    if (!tariff) throw new ChargeError(422, "CHARGE_INVALID", "no_current_tariff", "There is no current tariff for this service.");
    if (!tariff.billingMode) throw new ChargeError(422, "CHARGE_INVALID", "billing_mode_unset", "The tariff of this service has no billing mode.");
    const billingMode = tariff.billingMode;
    const rawQuantity = body.informedQuantity ?? body.informed_quantity;
    const rawUnitAmount = body.unitAmount ?? body.unit_amount;
    const quantityCandidate = billingMode === "AMOUNT" || billingMode === "DAILY"
      ? "1.00"
      : billingMode === "UNIT" && (rawQuantity === undefined || rawQuantity === "")
        ? "1.00"
        : rawQuantity;
    // B-J5-PERM-OPERADOR: valor digitado é de quem lança cobrança. Quem só tem os itens da entrada usa o preço da tarifa.
    const typesAmount = billingMode === "AMOUNT" && actor.permissions.includes("charging:create");
    if (billingMode === "AMOUNT" && !typesAmount && rawUnitAmount !== undefined && rawUnitAmount !== null && rawUnitAmount !== ""
      && parseMoney(rawUnitAmount, "unitAmount") !== toMoneyString(tariff.unitPrice)) {
      throw new ChargeError(403, "CHARGE_FORBIDDEN", "entry_amount_forbidden", "Informar valor diferente da tarifa exige permissão específica.");
    }
    const unitAmountCandidate = typesAmount ? rawUnitAmount : String(tariff.unitPrice);
    assertEntryChargeDecimal12_2(quantityCandidate, unitAmountCandidate);
    const unitAmount = typesAmount ? parseMoney(rawUnitAmount, "unitAmount") : toMoneyString(tariff.unitPrice);
    const informedQuantity = billingMode === "AMOUNT" || billingMode === "DAILY"
      ? "1.00"
      : billingMode === "UNIT" && (rawQuantity === undefined || rawQuantity === "")
        ? "1.00"
        : parseInformedQuantity(rawQuantity, "informedQuantity");
    assertEntryChargeDecimal12_2(informedQuantity, unitAmount);
    return {
      tenantId: actor.tenantId, processId, kind: parsedKind, serviceCatalogId, tariffId: tariff.id,
      billingMode: billingMode as Exclude<typeof billingMode, "DAILY">, informedQuantity,
      franchise: catalogTerms.freeAllowance, itemCap: catalogTerms.quantityCap, unitAmount,
      currency: tariff.currency ?? "BRL", actorId: actor.userId, occurredAt: new Date(),
    };
  }

  // GET /impound-processes/:id/charges/statement — a MEMÓRIA DE CÁLCULO (RN-DIA-06): linhas discriminadas +
  // subtotais por kind + status do teto + projeção até asOf. A guia PDF (client-side) é PR-08; aqui só a base fiel.
  // B-LEG-M03-03b: R-8 (pago e saldo do servidor) sempre; R-9 (simulação) só com asOfDate ("YYYY-MM-DD", já
  // validado no formato pelo controller): recusa data anterior a hoje NA DATA LOCAL DO PÁTIO; o instante simulado é
  // a data pedida na HORA LOCAL atual; processo congelado usa min(pedido, frozen_at). A simulação não grava nada.
  async getStatement(actor: ChargeActorContext, processId: string, now: Date = new Date(), asOfDate?: string): Promise<ChargeStatement> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    await this.assertProcessInScope(actor, normalizedId); // recorte-patio-03r statement
    // B-LEG-M03-03r — contexto e ledger lidos numa unidade com processo, pátio e ator travados e o recorte decidido
    // nela: revogado ou movido entre o portão e a consulta = 404, sem dinheiro na resposta.
    const { ctx, lines } = await this.withActorReadUnit(actor, normalizedId, processNotFoundError, async (scope) => {
      await scope.assertActorInScope(); // recorte-patio-03r read-statement
      const accrual = await scope.charges.loadAccrualContext(actor.tenantId, normalizedId);
      if (!accrual) {
        throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
      }
      return { ctx: accrual, lines: await scope.charges.listCharges({ tenantId: actor.tenantId, processId: normalizedId }) };
    });
    // R-9 — instante simulado: a data pedida na hora local atual do pátio. Data anterior a hoje (local) → 422.
    let requested: Date | undefined;
    if (asOfDate !== undefined) {
      if (!isValidDateOnly(asOfDate)) {
        throw new ChargeError(400, "CHARGE_INVALID", "invalid_date", "asOf must be a valid date (YYYY-MM-DD).");
      }
      const wall = localWallClock(now, ctx.timezone);
      const today = `${String(wall.year).padStart(4, "0")}-${String(wall.month).padStart(2, "0")}-${String(wall.day).padStart(2, "0")}`;
      if (asOfDate < today) {
        throw new ChargeError(422, "CHARGE_INVALID", "as_of_in_past", "The simulation date cannot be before today.");
      }
      requested = asOfDate === today ? now : zonedDateAtWallTime(asOfDate, wall, ctx.timezone);
    }
    const currency = lines[0]?.currency ?? "BRL";

    // R-8 — pago e saldo no servidor. O ADJUSTMENT dobra no líquido da linha que aponta (dailyNetCents); a linha
    // de subtotal do tipo ADJUSTMENT traz paid/balance zero para o ajuste não contar duas vezes.
    const subtotals = (["REMOVAL", "DAILY", "ADDITIONAL", "ADJUSTMENT"] as const)
      .filter((kind) => lines.some((line) => line.kind === kind))
      .map((kind) => {
        const ofKind = lines.filter((line) => line.kind === kind);
        const exigible = kind === "ADJUSTMENT" ? ofKind.filter(isRemovalExitAdjustment) : ofKind;
        const paidCents = exigible.filter((line) => line.settledAt).reduce((acc, line) => acc + dailyNetCents(line.id, lines), 0);
        const balanceCents = exigible.filter((line) => !line.settledAt).reduce((acc, line) => acc + dailyNetCents(line.id, lines), 0);
        return { kind, total: sumMoney(ofKind.map((line) => line.totalAmount)), paid: centsToMoneyString(paidCents), balance: centsToMoneyString(balanceCents) };
      });
    const total = sumMoney(lines.map((line) => line.totalAmount));
    const paidCents = lines
      .filter((line) => (line.kind !== "ADJUSTMENT" || isRemovalExitAdjustment(line)) && line.settledAt)
      .reduce((acc, line) => acc + dailyNetCents(line.id, lines), 0);
    const balanceCents = publicDueCents(lines);

    let cap: ChargeStatementCap | undefined;
    const reference = requested ?? now;
    const frozenWins = ctx.frozenAt !== undefined && ctx.frozenAt.getTime() < reference.getTime();
    const asOfSource: ChargeStatement["asOfSource"] = frozenWins ? "frozen" : requested ? "requested" : "now";
    let asOf = reference;
    let overAccruedDailies = 0;
    let projection: ChargeStatement["projection"];
    if (ctx.enteredAt) {
      asOf = frozenWins && ctx.frozenAt ? ctx.frozenAt : reference;
      const params = buildAccrualParams(ctx, asOf);
      const summary = summarizeAccrual(params);
      cap = { model: ctx.model, cap: ctx.cap, capCount: summary.capCount, nDue: summary.nDue, nCharged: summary.nCharged, nAccrue: summary.nAccrue, capReached: summary.capReached, dailyFreeAllowance: params.dailyFreeAllowance ?? null, dailyItemCap: params.dailyItemCap ?? null };
      // C3 — pendência de reconciliação: mais DAILY persistidas do que o motor projeta AGORA (congelamento
      // retroativo / queda de teto). O ledger é append-only → NÃO estorna aqui; só sinaliza (reconciliação = PR-10).
      const dueDates = dueRefDates(ctx, asOf);
      const persistedDailies = lines.filter((line) => countsInDailyQueue(line, lines, dueDates)).length; // REVERSED_NOT_COUNTED_GUIDE
      overAccruedDailies = Math.max(0, persistedDailies - summary.nAccrue);
      if (requested) {
        projection = await this.projectDailies(actor.tenantId, ctx, lines, params, balanceCents);
      }
    } else if (requested) {
      // Processo que ainda não entrou no pátio não acumula diária: a simulação é vazia (nada bloqueado).
      projection = ctx.legacyHold
        ? { lines: [], total: "0.00", balance: centsToMoneyString(balanceCents), blocked: "no_current_tariff", blockedBy: "legacy_billed_period_unconfirmed" }
        : { lines: [], total: "0.00", balance: centsToMoneyString(balanceCents) };
    }
    return {
      ...(ctx.legacyHold ? { underReview: true as const } : {}), // LEGACY_HOLD_STATEMENT
      processId: normalizedId,
      currency,
      lines: this.catalogForNames ? await withChargeCatalogNames(actor.tenantId, lines, this.catalogForNames) : lines,
      subtotals,
      total,
      paidTotal: centsToMoneyString(paidCents),
      balance: centsToMoneyString(balanceCents),
      asOfSource,
      projection,
      cap,
      asOf: asOf.toISOString(),
      reconciliationPending: overAccruedDailies > 0,
      overAccruedDailies,
    };
  }

  // R-9 — diárias ainda NÃO lançadas até o instante simulado: o mesmo horizonte e a mesma cobertura que o motor usa
  // (computeDuePeriods + dailyUncoveredPeriodSeqs), com o unitário da tarifa vigente na ENTRADA. Sem serviço-diária
  // ou sem tarifa: projeção bloqueada, nenhuma linha simulada (nunca cobra zero em silêncio). LEITURA pura.
  private async projectDailies(
    tenantId: string,
    ctx: AccrualContext,
    lines: readonly ProcessCharge[],
    params: ReturnType<typeof buildAccrualParams>,
    balanceCents: number,
  ): Promise<NonNullable<ChargeStatement["projection"]>> {
    const blocked = { lines: [], total: "0.00", balance: centsToMoneyString(balanceCents), blocked: "no_current_tariff" as const };
    // Em conferência não há o que simular: quantas diárias são do ERP só se sabe depois dela.
    if (ctx.legacyHold) return { ...blocked, blockedBy: "legacy_billed_period_unconfirmed" };
    const periods = computeDuePeriods(params);
    const uncovered = dailyUncoveredPeriodSeqs(lines, periods);
    const pending = periods.filter((period) => uncovered.has(period.periodSeq));
    if (pending.length === 0) {
      return { lines: [], total: "0.00", balance: centsToMoneyString(balanceCents) };
    }
    if (!ctx.dailyServiceCatalogId || !ctx.enteredAt) return blocked;
    const tariff = await this.resolveTariff({
      tenantId,
      serviceCatalogId: ctx.dailyServiceCatalogId,
      scope: ctx.scope,
      branchId: entryBranchForAccrual(ctx),
      vehicleCategory: ctx.vehicleCategory,
      date: ctx.enteredAt,
    });
    if (!tariff) return blocked;
    const unitAmount = toMoneyString(tariff.unitPrice);
    const projected = pending.map((period) => ({
      kind: "DAILY" as const,
      periodSeq: period.periodSeq,
      refDate: period.refDate,
      quantity: "1.00",
      unitAmount,
      totalAmount: multiplyMoney("1.00", unitAmount),
      currency: tariff.currency ?? "BRL",
      projected: true as const,
    }));
    const projectedCents = projected.reduce((acc, line) => acc + moneyToCents(line.totalAmount), 0);
    return {
      lines: projected,
      total: centsToMoneyString(projectedCents),
      balance: centsToMoneyString(balanceCents + projectedCents),
    };
  }

  // POST /impound-processes/:id/charges/settle — QUITAÇÃO manual no balcão (charging:settle; fluxo 015,
  // B-LEG-M03-04a). ATO DE DINHEIRO numa ÚNICA transação RLS: período (advisory SHARED) → FOR UPDATE do
  // processo → recálculo/congelamento do M03-03 → UM título/UM recebimento (miolo compartilhado com o
  // payTitle) → carimbo só nas linhas realmente pagas + estorno das sobre-acumuladas + SETTLEMENT → ato
  // append-only com snapshot do recibo. Valor/saldo/linhas são do SERVIDOR: `amount` é apenas confirmação
  // (divergência → 409, sem escrita). Idempotência (tenant, ator, client_action_id) + fingerprint do pedido:
  // replay com o mesmo corpo devolve o recibo original; corpo diverso com a mesma chave → 409.
  // DEVIDO ZERO (`amount` "0.00") ⇒ ATO DE RECONCILIAÇÃO: nenhum dinheiro muda de mão (sem conta, sem
  // título, sem recebimento, sem recibo gravado) — só o estorno residual + o carimbo `settled_*` + o evento
  // SETTLEMENT que o legado fazia. É o que destrava o gate de liberação do processo cuja única pendência é
  // DAILY sobre-acumulada (paridade `D-MIG-PARIDADE-MINIMA`: mesmo gatilho, mesmo resultado).
  async settle(actor: ChargeActorContext, processId: string, body: RawRecord, now: Date = new Date()): Promise<ManualSettlementResult> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    await this.assertProcessInScope(actor, normalizedId); // recorte-patio-03r settle
    const parsed = parseSettlementBody(body, now);
    // Só o ATO DE DINHEIRO tem conta/meio/seleção de linhas; o de reconciliação não move dinheiro.
    const money = parsed.kind === "settlement" ? parsed : undefined;
    const fingerprint = buildSettlementFingerprint({
      processId: normalizedId,
      accountId: money?.accountId,
      paymentMethod: money?.paymentMethod,
      amountCents: parsed.amountCents,
      chargeIds: money?.chargeIds,
      occurredAtRaw: parsed.occurredAtRaw,
      note: parsed.note,
    });
    // 404 ANTES do pool: processo inexistente ou de OUTRO tenant é indistinguível — a validade da conta
    // nunca vaza para quem não é dono do processo (T-04). A verificação authoritative repete sob lock.
    const accrualCtx = await this.repository.loadAccrualContext(actor.tenantId, normalizedId);
    if (!accrualCtx) {
      throw processNotFoundError();
    }
    // FAST-FAIL de pool (mesma precedência do payTitle): conta existente e ATIVA — nenhuma transação abre
    // antes disso (400 invalid_account_reference / 422 account_inactive). No ato de RECONCILIAÇÃO não há
    // conta a validar: nenhuma escrituração financeira acontece.
    let account: FinancialAccountRef | undefined;
    if (money) {
      const accountReader = await this.resolveAccountReader();
      const found = await accountReader.findAccount(actor.tenantId, money.accountId);
      if (!found) {
        throw invalidAccountReferenceError();
      }
      if (!found.isActive) {
        throw accountInactiveError();
      }
      account = found;
    }
    const competencia = deriveCompetencia(parsed.occurredAt);
    const runner = await this.resolveSettlementUnit(this.postDailies);
    try {
      return await runLedgerWrite(() => runner.run(actor.tenantId, (unit) =>
        runManualSettlementInUnit(unit, {
          today: deriveBusinessDate(now),
          actor,
          tenantId: actor.tenantId,
          actorUserId: actor.userId,
          processId: normalizedId,
          parsed,
          fingerprint,
          account,
          accountId: money?.accountId,
          competencia,
          registeredAt: now,
        }),
      ));
    } catch (error) {
      if (error instanceof ManualSettlementDuplicateActionError) {
        // P2002 abortou a transação (NADA foi gravado): relê o vencedor FORA da tx — mesmo fingerprint ⇒
        // replay do recibo original (200); sem vencedor ou corpo diverso ⇒ 409 duplicate_action.
        // B-LEG-M03-03r — o recibo do vencedor só volta se o ator AINDA alcança o processo.
        await chargeScopeTestHooks().beforeDuplicateReplay?.("settle", actor, normalizedId);
        await assertChargeProcessInScope(actor, normalizedId, this.getProcess); // recorte-patio-03r replay-settle
        const winner = await runner.peekSettlement(actor.tenantId, actor.userId, parsed.clientActionId);
        if (winner && winner.requestFingerprint === fingerprint) {
          if (winner.reversed) throw settlementReversedError();
          return { kind: "settlement", replayed: true, receipt: winner.receipt };
        }
        throw duplicateSettlementActionError();
      }
      throw error;
    }
  }

  // B-FECHA-BALCAO-QUITACAO-TELA — PRÉVIA da quitação: o valor que o ato aceita AGORA, lido na mesma unidade, sob a mesma
  // trava e pela mesma conta do ato (computeSettleable). Não grava nada. O `balance` da guia não serve: ele soma as diárias
  // além do congelamento, que o ato não cobra.
  async getSettlementPreview(actor: ChargeActorContext, processId: string, now: Date = new Date()): Promise<SettlementPreview> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    await this.assertProcessInScope(actor, normalizedId); // recorte-patio-03r settlement-preview
    const runner = await this.resolveSettlementUnit(this.postDailies);
    const read = await runner.run(actor.tenantId, (unit) => readSettlementPreviewInUnit(unit, actor, normalizedId, now));
    const { state, ledger } = read;
    const settleable = computeSettleable(state, ledger);
    const dueCents = settleable.totalDueCents; // PREVIEW_DUE
    const accountReader = await this.resolveAccountReader();
    const registered = read.yardFinancialAccountId === null
      ? undefined
      : await accountReader.findAccount(actor.tenantId, read.yardFinancialAccountId);
    const accountProblem = settlementAccountProblem(registered, settleable.currency);
    const today = deriveBusinessDate(now);
    return {
      kind: dueCents > 0 ? "payment" : settleable.open.length > 0 ? "reconciliation" : "nothing_due",
      amount: centsToMoneyString(dueCents),
      currency: settleable.currency,
      chargeCount: settleable.payable.length,
      reversedDailyCount: state.overAccruedDailyIds.filter((id) => dailyNetCents(id, ledger) !== 0).length,
      account: registered && accountProblem === null ? { id: registered.id, name: registered.name } : null,
      accountProblem,
      today,
      earliestPaidOn: read.frozenAt ? deriveBusinessDate(read.frozenAt) : today,
      cashSessionOpen: accountProblem === null ? read.cashSessionOpen : null,
    };
  }

  // POST /impound-processes/:processId/settlement-receipt/:id/reverse — ESTORNO da quitação lançada errada, com o
  // veículo no pátio (fluxo 023, charging:reverse_settlement + screen:impound_settlement; B-LEG-M03-08a). Sempre do ato
  // inteiro; o corpo não tem valor. Regra e ordem: charge.settlement-reversal.ts.
  async reverseSettlement(
    actor: ChargeActorContext,
    processId: string,
    settlementId: string,
    body: unknown,
  ): Promise<SettlementReversalResult> {
    const normalizedProcessId = parseRequiredUuid(processId, "processId");
    const normalizedSettlementId = parseRequiredUuid(settlementId, "settlementId");
    await this.assertProcessInScope(actor, normalizedProcessId, settlementNotFoundError); // recorte-patio-03r reverse
    const parsed = parseSettlementReversalBody(body);
    const fingerprint = buildSettlementReversalFingerprint({
      processId: normalizedProcessId,
      settlementId: normalizedSettlementId,
      reason: parsed.reason,
      vehicleLocation: parsed.vehicleLocation,
      spotId: parsed.spotId,
    });
    const runner = await this.resolveSettlementUnit(this.postDailies);
    // Fora da unidade: o ato (só para saber o mês do recebimento) e a repetição do MESMO pedido, que devolve o gravado
    // sem exigir mês aberto. O recorte é decidido sob a trava desta leitura.
    const seen = await this.withActorReadUnit(actor, normalizedProcessId, settlementNotFoundError, async (scope) => {
      await scope.assertActorInScope(); // recorte-patio-03r read-reverse
      return {
        settlement: await runner.findSettlementById(actor.tenantId, normalizedSettlementId),
        byAction: await runner.peekReversal(actor.tenantId, actor.userId, parsed.clientActionId),
      };
    });
    const settlement = seen.settlement;
    if (!settlement || settlement.processId !== normalizedProcessId) throw settlementNotFoundError();
    if (seen.byAction) return replaySettlementReversal(seen.byAction, fingerprint, settlement);
    try {
      return await runLedgerWrite(() => runner.run(actor.tenantId, (unit) =>
        runSettlementReversalInUnit(unit, {
          actor,
          processId: normalizedProcessId,
          settlementId: normalizedSettlementId,
          parsed,
          fingerprint,
          paidAt: settlement.paidAt,
          now: new Date(),
          duePeriods: (accrual, now) => computeDuePeriods(buildAccrualParams(accrual, accrual.frozenAt && accrual.frozenAt < now ? accrual.frozenAt : now)),
        }),
      ));
    } catch (error) {
      if (!(error instanceof SettlementReversalDuplicateError)) throw error;
      // A unicidade derrubou a transação (NADA foi gravado): relê o vencedor fora dela, com o recorte conferido de novo.
      await assertChargeProcessInScope(actor, normalizedProcessId, this.getProcess, settlementNotFoundError); // recorte-patio-03r replay-reverse
      const winner = await runner.peekReversal(actor.tenantId, actor.userId, parsed.clientActionId);
      if (winner) return replaySettlementReversal(winner, fingerprint, settlement);
      if (await runner.findReversalBySettlement(actor.tenantId, settlement.id)) throw settlementAlreadyReversedError();
      throw reversalDuplicateActionError();
    }
  }

  // GET /impound-processes/:processId/settlement-receipt/:id — leitura pura do snapshot imutável.
  // O filtro explícito de tenant é repetido no repositório mesmo com RLS; processo divergente e outro tenant
  // devolvem o mesmo 404 para não revelar a existência do ato.
  async getSettlementReceipt(
    actor: ChargeActorContext,
    processId: string,
    settlementId: string,
  ): Promise<ManualSettlementReceipt> {
    const normalizedProcessId = parseRequiredUuid(processId, "processId");
    const normalizedSettlementId = parseRequiredUuid(settlementId, "settlementId");
    await this.assertProcessInScope(actor, normalizedProcessId, settlementNotFoundError); // recorte-patio-03r receipt
    return (await this.readSettlementReceiptInScope(actor, normalizedProcessId, normalizedSettlementId)).receipt;
  }

  // B-LEG-M03-08a — o mesmo recibo (retrato gravado, sem mudança) mais o estorno, lidos na MESMA unidade.
  async getSettlementReceiptDetail(
    actor: ChargeActorContext,
    processId: string,
    settlementId: string,
  ): Promise<ManualSettlementReceiptDetail> {
    const normalizedProcessId = parseRequiredUuid(processId, "processId");
    const normalizedSettlementId = parseRequiredUuid(settlementId, "settlementId");
    await this.assertProcessInScope(actor, normalizedProcessId, settlementNotFoundError); // recorte-patio-03r receipt-detail
    return this.readSettlementReceiptInScope(actor, normalizedProcessId, normalizedSettlementId);
  }

  // B-LEG-M03-04d — GET /impound-processes/:processId/settlement-receipts: os atos de quitação do processo, do mais
  // novo para o mais antigo. Mesmo portão e mesma unidade de leitura do recibo por id; processo inexistente, de
  // outra organização ou de pátio fora do recorte dá o mesmo 404. Processo sem ato devolve lista vazia.
  async listSettlementReceipts(actor: ChargeActorContext, processId: string): Promise<readonly SettlementReceiptListItem[]> {
    const normalizedProcessId = parseRequiredUuid(processId, "processId");
    await this.assertProcessInScope(actor, normalizedProcessId); // recorte-patio-03r receipt-list
    const runner = await this.resolveSettlementUnit(this.postDailies);
    return this.withActorReadUnit(actor, normalizedProcessId, processNotFoundError, async (scope) => {
      await scope.assertActorInScope();
      return runner.listSettlementsByProcess(actor.tenantId, normalizedProcessId);
    });
  }

  // Leitura do recibo DEPOIS do portão (cada método de ator chama o portão uma vez; este helper não é de ator).
  private async readSettlementReceiptInScope(
    actor: ChargeActorContext,
    normalizedProcessId: string,
    normalizedSettlementId: string,
  ): Promise<ManualSettlementReceiptDetail> {
    const runner = await this.resolveSettlementUnit(this.postDailies);
    // B-LEG-M03-03r — o recibo é lido enquanto a unidade segura processo, pátio e ator com o recorte decidido.
    const stored = await this.withActorReadUnit(actor, normalizedProcessId, settlementNotFoundError, async (scope) => {
      await scope.assertActorInScope();
      const settlement = await runner.findSettlementById(actor.tenantId, normalizedSettlementId);
      if (!settlement || settlement.processId !== normalizedProcessId) return undefined;
      const reversal = await runner.findReversalBySettlement(actor.tenantId, settlement.id);
      return { receipt: settlement.receipt, reversal: reversal ?? null };
    });
    if (!stored) {
      throw settlementNotFoundError();
    }
    return stored;
  }

  // GET /impound-processes/:processId/settlement-receipt/:id/logo — binário do logo CONGELADO no recibo v2. Os
  // mesmos guards, o mesmo recorte e o mesmo 404 uniforme da leitura do recibo (outra organização/pátio,
  // processo divergente ou recibo inexistente). A referência vem só do snapshot: nunca da filial viva.
  async getSettlementReceiptLogo(actor: ChargeActorContext, processId: string, settlementId: string): Promise<ReceiptLogoFile> {
    const normalizedProcessId = parseRequiredUuid(processId, "processId");
    const normalizedSettlementId = parseRequiredUuid(settlementId, "settlementId");
    await this.assertProcessInScope(actor, normalizedProcessId, settlementNotFoundError); // recorte-patio-03r receipt-logo
    const { receipt } = await this.readSettlementReceiptInScope(actor, normalizedProcessId, normalizedSettlementId);
    if (receipt.version !== 2 || !receipt.letterhead.branchId || !receipt.letterhead.logoAttachmentId) {
      throw settlementLogoNotFoundError();
    }
    const reader = await this.resolveReceiptLogoReader();
    try {
      return await reader.getBranchLogoDownload(actor.tenantId, receipt.letterhead.branchId, receipt.letterhead.logoAttachmentId);
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode === 404 || (error as { statusCode?: number }).statusCode === 409) {
        throw settlementLogoNotFoundError();
      }
      throw error;
    }
  }

  // Estado do ledger para o GATE DE LIBERAÇÃO (I5) — consumido pelo release.service. Computa débitos quitados,
  // reconciliação (estorno das sobre-acumuladas), total quitado, e os sinais do freeze-retroactive (salto A).
  async getReleaseChargeState(tenantId: string, processId: string, now: Date = new Date()): Promise<ReleaseChargeState | undefined> {
    const ctx = await this.repository.loadAccrualContext(tenantId, processId);
    if (!ctx) return undefined;
    // Do sistema antigo e em conferência, com ou sem data de entrada: o estado não é apurável. É este leitor que o leilão,
    // a reciclagem e a liquidação chamam SOB a trava do processo; todos recusam com 409 quando não há estado.
    if (ctx.legacyHold) return undefined; // LEGACY_HOLD_STATE
    const lines = await this.repository.listCharges({ tenantId, processId });
    return computeReleaseChargeState(ctx, lines, now);
  }

  // Ω5P PR-16 — READ-PORT do owner-portal (BFF público). RESUMO MINIMIZADO §2.8: só o TOTAL DEVIDO (memória
  // resumida), NUNCA linhas itemizadas/tarifa/placa (débitos itemizados = PR-17). Total devido = Σ do LÍQUIDO das
  // linhas EXIGÍVEIS (REMOVAL/DAILY/ADDITIONAL) AINDA NÃO quitadas (settled_at NULL), cada uma somada aos seus
  // ADJUSTMENTs (dailyNetCents é genérico p/ qualquer encargo). Tudo quitado → 0,00. Centavo EXATO (sem float).
  // Veículo do sistema antigo em conferência traz `underReview`: o portal troca o valor por "Em conferência".
  async getPublicSummary(tenantId: string, processId: string): Promise<{ totalDueCents: number; currency: string; underReview?: true }> {
    const ctx = await this.repository.loadAccrualContext(tenantId, processId);
    const lines = await this.repository.listCharges({ tenantId, processId });
    const currency = lines.find((line) => line.kind !== "ADJUSTMENT")?.currency ?? lines[0]?.currency ?? "BRL";
    return { totalDueCents: publicDueCents(lines), currency, ...(ctx?.legacyHold ? { underReview: true as const } : {}) };
  }

  // Ω5P PR-17 — READ-PORT do owner-portal (dossiê, débitos ITEMIZADOS §2.8 / RN-POR-02). A "memória de cálculo
  // resumida": agrupa o ledger EXIGÍVEL por kind (REMOVAL/DAILY/ADDITIONAL — ADJUSTMENT é dobrado no líquido da
  // linha que aponta, nunca uma linha própria), somando o LÍQUIDO das linhas AINDA NÃO quitadas (settled_at NULL).
  // O `totalDueCents` é BYTE-IDÊNTICO ao da CONSULTA (getPublicSummary, clamp GLOBAL) — REUSA getPublicSummary p/ o
  // total; JAMAIS soma os subtotais clampados por-kind (MÉDIA-1/R-omega5p-pr17: divergiria com um kind de líquido
  // negativo). Um único valor monetário público p/ o mesmo débito (dinheiro em superfície pública = tolerância zero).
  // Centavo EXATO (sem float). JAMAIS expõe tariffId/unitAmount/periodSeq/id de linha/settled_* — só {kind,
  // subtotalCents, count} + capReached + totalDueCents; os LABELS PT-BR ficam no DTO. capReached vem do motor
  // (summarizeAccrual sobre o contexto do processo, asOf=min(now,frozen_at)) — "teto de diárias atingido" é honesto.
  async getPublicItemizedSummary(
    tenantId: string,
    processId: string,
    now: Date = new Date(),
  ): Promise<{
    readonly currency: string;
    readonly items: ReadonlyArray<{ readonly kind: Exclude<ChargeKind, "ADJUSTMENT">; readonly subtotalCents: number; readonly count: number }>;
    readonly capReached: boolean;
    readonly totalDueCents: number;
    readonly underReview?: true;
  }> {
    const lines = await this.repository.listCharges({ tenantId, processId });
    const currency = lines.find((line) => line.kind !== "ADJUSTMENT")?.currency ?? lines[0]?.currency ?? "BRL";
    const kinds: ReadonlyArray<Exclude<ChargeKind, "ADJUSTMENT">> = ["REMOVAL", "DAILY", "ADDITIONAL"];
    const items: Array<{ kind: Exclude<ChargeKind, "ADJUSTMENT">; subtotalCents: number; count: number }> = [];
    for (const kind of kinds) {
      const dueLines = lines.filter((line) => line.kind === kind && !line.settledAt);
      const removalExitAdjustments = kind === "REMOVAL"
        ? lines.filter((line) => isRemovalExitAdjustment(line) && !line.settledAt)
        : [];
      if (dueLines.length === 0 && removalExitAdjustments.length === 0) continue;
      // Subtotal = LÍQUIDO REAL do kind (net COM sinal — cada linha somada aos ADJUSTMENTs que a apontam). NÃO
      // clampamos por-kind: o total é a autoridade; deixar o líquido negativo de um over-crédito insider VISÍVEL como
      // crédito é honesto e faz Σ subtotais == total (quando o global ≥ 0), sem mentir na tela do cidadão.
      const subtotalCents = dueLines.reduce((acc, line) => acc + dailyNetCents(line.id, lines), 0)
        + removalExitAdjustments.reduce((acc, line) => acc + moneyToCents(line.totalAmount), 0);
      const count = kind === "REMOVAL" ? lines.filter((line) => line.kind === "REMOVAL").length : dueLines.length;
      items.push({ kind, subtotalCents, count });
    }
    // TOTAL DEVIDO byte-idêntico ao da CONSULTA (getPublicSummary): MESMO clamp GLOBAL — max(0, Σ líquido de TODAS as
    // exigíveis). REUSA getPublicSummary; NUNCA soma subtotais clampados por-kind (com um kind de líquido negativo daria
    // REMOVAL +150,00 · ADDITIONAL −0,20 → 150,00 no dossiê × 149,80 na consulta — MÉDIA-1/R-omega5p-pr17).
    const { totalDueCents, underReview } = await this.getPublicSummary(tenantId, processId);
    // capReached: reusa o motor de acumulação (mesma projeção do getStatement) — asOf congelado quando frozen.
    let capReached = false;
    const ctx = await this.repository.loadAccrualContext(tenantId, processId);
    if (ctx?.enteredAt) {
      const asOf = ctx.frozenAt ? new Date(Math.min(now.getTime(), ctx.frozenAt.getTime())) : now;
      capReached = summarizeAccrual(buildAccrualParams(ctx, asOf)).capReached;
    }
    return { currency, items, capReached, totalDueCents, ...(underReview ? { underReview } : {}) };
  }

  // B-LEG-IMPRESSOS-F2c-srv — o livro do processo e o teto do item diária para a tabela de itens do termo de liberação
  // (charge.term-items.ts). Só leitura, sem ator: quem chama já passou pelos portões do termo. Fica AQUI porque o elenco de
  // arquivos que montam os parâmetros do motor é fechado (tests/charging-accrual-params-guard.test.ts). O teto é o do
  // retrato do processo (parte inteira), lido como getPublicItemizedSummary lê: asOf congelado quando frozen.
  // undefined = o processo não existe nesta organização.
  async getTermLedger(tenantId: string, processId: string, now: Date): Promise<{ readonly lines: readonly ProcessCharge[]; readonly dailyItemCap: number } | undefined> {
    const ctx = await this.repository.loadAccrualContext(tenantId, processId);
    if (!ctx) return undefined;
    const lines = await this.repository.listCharges({ tenantId, processId });
    let dailyItemCap = 0;
    if (ctx.enteredAt) {
      const asOf = ctx.frozenAt ? new Date(Math.min(now.getTime(), ctx.frozenAt.getTime())) : now;
      dailyItemCap = buildAccrualParams(ctx, asOf).dailyItemCap ?? 0;
    }
    return { lines, dailyItemCap };
  }

  // Ω5P PR-14a — CLAIM item I (REMOVAL_STORAGE) da liquidação em cascata §6º, CAPADO ao teto I4/CTB §10. READ-ONLY:
  // NÃO escreve no ledger, NÃO carimba settled_at, NÃO posta ADJUSTMENT — só LÊ. O capping mora AQUI (o charging é o
  // dono do teto de estada): o claim considera o líquido do ledger e desconta o líquido das DAILYs SOBRE-ACUMULADAS (as que
  // excedem o teto AT frozen_at). As diárias sobre-acumuladas NÃO inflam o claim contra o ex-dono na cascata (o saldo
  // ao ex-dono, art. 328 §12, não é comido por uma cobrança acima do teto CTB §10, imutável na cadeia). Centavo EXATO.
  async getCascadeExpenseClaim(tenantId: string, processId: string, now: Date = new Date()): Promise<{ claimCents: number; currency: string } | undefined> {
    const state = await this.getReleaseChargeState(tenantId, processId, now);
    if (!state) return undefined;
    const lines = await this.repository.listCharges({ tenantId, processId });
    // Moeda do claim = a das linhas EXIGÍVEIS (REMOVAL/DAILY/ADDITIONAL); fallback à 1ª linha ou BRL (ledger vazio).
    const currency = lines.find((line) => line.kind !== "ADJUSTMENT")?.currency ?? lines[0]?.currency ?? "BRL";
    const cascadeOverAccrued = new Set(state.overAccruedDailyIds);
    const cascadeOpenLines = lines.filter((line) => (line.kind !== "ADJUSTMENT" || isRemovalExitAdjustment(line)) && !line.settledAt && !cascadeOverAccrued.has(line.id));
    const cascadeOpenCents = cascadeOpenLines.reduce((acc, line) => acc + dailyNetCents(line.id, lines), 0);
    return { claimCents: Math.max(0, cascadeOpenCents), currency };
  }

  // B-PATIO-REC-01 (plano v3 §5.1; achado N8) — o DEVIDO CAPADO ao teto, para a cobrança on-line da taxa de pátio. READ-ONLY:
  // não escreve no ledger. Mesmo raciocínio de getCascadeExpenseClaim, mas sobre as linhas AINDA NÃO quitadas: soma o líquido
  // das exigíveis (cada uma com os ADJUSTMENTs que a apontam) FORA das DAILYs sobre-acumuladas (as que passam do teto AT
  // min(now, frozen_at)). `overAccruedUnreconciled` = alguma sobre-acumulada ainda tem líquido ≠ 0: a criação da cobrança
  // recusa (L16, um único valor público por débito) e a baixa manual reconcilia como hoje. getPublicSummary não muda.
  async getSettleableDueCents(
    tenantId: string,
    processId: string,
    now: Date = new Date(),
  ): Promise<{ dueCents: number; overAccruedUnreconciled: boolean; currency: string } | undefined> {
    const ctx = await this.repository.loadAccrualContext(tenantId, processId);
    if (!ctx) return undefined;
    const lines = await this.repository.listCharges({ tenantId, processId });
    const state = computeReleaseChargeState(ctx, lines, now);
    const currency = lines.find((line) => line.kind !== "ADJUSTMENT")?.currency ?? lines[0]?.currency ?? "BRL";
    const overAccrued = new Set(state.overAccruedDailyIds);
    let dueCents = 0;
    for (const line of lines) {
      if (line.kind === "ADJUSTMENT" && !isRemovalExitAdjustment(line)) continue;
      if (line.settledAt) continue;
      if (overAccrued.has(line.id)) continue;
      dueCents += dailyNetCents(line.id, lines);
    }
    const hasUnreconciledOverAccrual = state.overAccruedDailyIds.some((id) => dailyNetCents(id, lines) !== 0);
    // Veículo do sistema antigo em conferência: o valor ainda não está fechado, então a cobrança on-line recusa.
    const legacyHold = ctx.legacyHold === true;
    const overAccruedUnreconciled = legacyHold ? true : hasUnreconciledOverAccrual;
    return { dueCents: Math.max(0, dueCents), overAccruedUnreconciled, currency };
  }

  // B-LEG-M01-03 (conserto SEG-7-12-01 + A-01) — reconciliação das diárias quando a data de entrada é corrigida.
  // - Entrada para MAIS TARDE: estorna (append-only, ADJUSTMENT negativo) as DAILYs cujo ref_date cai ANTES da
  //   nova data de entrada (idempotente por valor: dailyNetCents == 0 ⇒ skip).
  // - Entrada para MAIS CEDO: acumula as diárias faltantes do novo início do horizonte pela COBERTURA líquida por
  //   refDate. Nenhum period_seq persistido é renumerado: a cadeia de custódia antiga não é reescrita.
  // - LIBERAÇÃO ABERTA, em qualquer sentido (outro dia ou só a hora): lança tudo o que ficou devido até o congelamento.
  //   Processo que já saiu também guarda o congelamento, mas fica fora: nele a correção não ganha lançamento novo.
  async reconcileDailyAccrual(tenantId: string, processId: string, actorId?: string, now: Date = new Date(), previousEnteredAt?: Date): Promise<number> {
    const ctx = await this.repository.loadAccrualContext(tenantId, processId);
    if (!ctx || !ctx.enteredAt) return 0;
    const lines = await this.repository.listCharges({ tenantId, processId });
    const pad = (n: number): string => String(n).padStart(2, "0");
    const entryDateOf = (instant: Date): string => {
      const wall = localWallClock(instant, ctx.timezone);
      return `${wall.year}-${pad(wall.month)}-${pad(wall.day)}`;
    };
    const entryDate = entryDateOf(ctx.enteredAt);
    const overAccrued = lines.filter((line) => line.kind === "DAILY" && line.refDate !== undefined && line.refDate < entryDate);
    let reconciled = 0;
    if (overAccrued.length > 0) {
      reconciled += await this.repository.reverseDailyCharges({
        tenantId,
        processId,
        estornos: overAccrued.map((line) => ({ dailyChargeId: line.id, currency: line.currency })),
        description: ENTRY_CORRECTION_DAILY_REVERSAL_TEXT,
        actorId,
        occurredAt: now,
      });
    }
    if (previousEnteredAt !== undefined && previousEnteredAt.getTime() > ctx.enteredAt.getTime()) {
      reconciled += await this.accrueEarlierDailies(tenantId, processId, ctx, previousEnteredAt, actorId, now);
    }
    // Com a liberação aberta ninguém mais varre o processo: o dia que a correção tornou devido, no começo ou no fim, é
    // lançado aqui; senão a prévia cobraria a menos e o consumo recusaria a saída. Se a correção estornou diária JÁ PAGA,
    // não lança (o acerto é estornar a quitação).
    const reversesPaidDaily = overAccrued.some((line) => line.settledAt !== undefined && dailyNetCents(line.id, lines) !== 0); // PAID_REVERSAL_DOES_NOT_REPOST
    const releaseOpen = ctx.frozenAt !== undefined && ctx.processStatus === "RELEASE_IN_PROGRESS"; // OPEN_RELEASE_ONLY
    if (releaseOpen && !reversesPaidDaily) { // OPEN_RELEASE_CORRECTION_POSTS_ALL_DUE
      const posted = await this.accrueProcess(tenantId, processId, now, actorId);
      // Dia devido que não pôde ser lançado (sem tarifa vigente, por exemplo) prenderia o veículo em silêncio: a correção
      // inteira é recusada e desfeita. Em conferência do sistema antigo nada é lançado, e isso não é falha da correção.
      if (posted.errors > 0 && !ctx.legacyHold) throw entryCorrectionDailyUnpostableError(); // UNPOSTABLE_REFUSES_CORRECTION
      reconciled += posted.accrued;
    }
    return reconciled;
  }

  // A-01 — correção da entrada para MAIS CEDO. As diárias do novo início são acumuladas com a MESMA tarifa do motor
  // normal: filial e categoria do processo e a vigência da entrada vigente (corrigida) — decisão do dono M12, a
  // vigência nova não reprecifica o veículo no pátio (SEG-7-515-01). Nunca a data de cada diária nem a entrada
  // antiga. A idempotência é a COBERTURA líquida por refDate (não o period_seq histórico).
  private async accrueEarlierDailies(
    tenantId: string,
    processId: string,
    ctx: AccrualContext,
    previousEnteredAt: Date,
    actorId: string | undefined,
    now: Date,
  ): Promise<number> {
    if (ctx.legacyHold) return 0; // em conferência: a correção da entrada não falha nem lança; a diária sai depois
    const asOf = ctx.frozenAt ? new Date(Math.min(now.getTime(), ctx.frozenAt.getTime())) : now;
    const params = buildAccrualParams(ctx, asOf);
    const newPeriods = computeDuePeriods(params);
    const pad = (n: number): string => String(n).padStart(2, "0");
    const previousWall = localWallClock(previousEnteredAt, ctx.timezone);
    const previousEntryDate = `${previousWall.year}-${pad(previousWall.month)}-${pad(previousWall.day)}`;
    const headPeriods = withRefDateOccurrence(newPeriods).filter(({ period }) => period.refDate < previousEntryDate);
    if (headPeriods.length === 0) return 0;
    const headLines = await this.repository.listCharges({ tenantId, processId });
    const uncoveredPeriodSeqs = dailyUncoveredPeriodSeqs(headLines, newPeriods);
    let accrued = 0;
    for (const { period, occurrence } of headPeriods) {
      if (!uncoveredPeriodSeqs.has(period.periodSeq)) continue;
      if (!ctx.dailyServiceCatalogId) {
        logger.warn({ tenantId, processId, periodSeq: period.periodSeq, reason: "no_daily_service_catalog" }, "charging.reconcile-earlier-daily: fail-closed (sem serviço-diária)");
        break;
      }
      const tariff = await this.resolveTariff({
        tenantId,
        serviceCatalogId: ctx.dailyServiceCatalogId,
        scope: ctx.scope,
        branchId: entryBranchForAccrual(ctx),
        vehicleCategory: ctx.vehicleCategory,
        // Vigência da entrada vigente (params.t0 = ctx.enteredAt), como no motor normal.
        date: params.t0,
      });
      if (!tariff) {
        logger.warn({ tenantId, processId, periodSeq: period.periodSeq, refDate: period.refDate, reason: "no_tariff_for_ref_date" }, "charging.reconcile-earlier-daily: fail-closed (sem tarifa vigente na data)");
        break;
      }
      const result = await this.repository.accrueDailyCharge({
        tenantId,
        processId,
        duePeriodSeq: period.periodSeq,
        refDateOccurrence: occurrence,
        refDate: period.refDate,
        unitAmount: toMoneyString(tariff.unitPrice),
        tariffId: tariff.id,
        serviceCatalogId: ctx.dailyServiceCatalogId, // A-15: a diária nova grava o item (e a modalidade DAILY)
        currency: tariff.currency ?? "BRL",
        actorId,
        occurredAt: now,
      });
      if (result.created) accrued += 1;
    }
    return accrued;
  }

  // ── Motor de diárias (I4) — acumulação de UM processo. Usado pelo SWEEP e (futuro PR-10/14) pelo congelamento
  // com asOf=frozen_at. Idempotente/DST-safe/fail-closed. Recalculabilidade (RN-DIA-05): só CRIA faltantes.
  async accrueProcess(tenantId: string, processId: string, now: Date, actorId?: string, warn: AccrualWarn = warnAccrual): Promise<AccrueProcessResult> {
    const ctx = await this.repository.loadAccrualContext(tenantId, processId);
    if (!ctx) return { examined: false, accrued: 0, errors: 0 };
    // Do sistema antigo e ainda não "conferido": nada é lançado. É ERRO, e não "nada a fazer", porque é o erro que faz a
    // liberação e o leilão recusarem. Nenhum dia se perde: a diária é lançada depois, por data que falta.
    if (ctx.legacyHold) return { examined: true, accrued: 0, errors: 1 }; // LEGACY_HOLD_ACCRUAL
    // DEPOIS da conferência: sem data de entrada não há diária, mas o veículo em conferência também não sai.
    if (!ctx.enteredAt) return { examined: false, accrued: 0, errors: 0 };

    const asOf = ctx.frozenAt ? new Date(Math.min(now.getTime(), ctx.frozenAt.getTime())) : now; // congelamento RN-DIA-04
    const params = buildAccrualParams(ctx, asOf);
    const periods = computeDuePeriods(params);
    const maxExisting = await this.repository.maxDailyPeriodSeq(tenantId, processId);
    // A-01 — a cobertura é o LÍQUIDO POSITIVO por refDate do horizonte vigente, não o maior period_seq histórico:
    // uma DAILY estornada (líquido zero) deixa o período devido outra vez. Sem DAILY persistida (max=0) não há
    // cobertura e a leitura do ledger é dispensável. A autoridade da idempotência segue no repo, sob a trava.
    const ledgerLines = maxExisting === 0 ? [] : await this.repository.listCharges({ tenantId, processId });
    const uncoveredPeriodSeqs = dailyUncoveredPeriodSeqs(ledgerLines, periods);

    let accrued = 0;
    let errors = 0;
    for (const { period, occurrence } of withRefDateOccurrence(periods)) {
      if (!uncoveredPeriodSeqs.has(period.periodSeq)) continue;
      // FAIL-CLOSED (F7): sem serviço-diária configurado ⇒ NÃO cria diária de valor 0 em silêncio; PARA (mantém a
      // contiguidade do period_seq) e sinaliza. O próximo run tenta de novo quando a config existir.
      if (!ctx.dailyServiceCatalogId) {
        errors += 1;
        warn({ tenantId, processId, periodSeq: period.periodSeq, reason: "no_daily_service_catalog" }, "charging.accrue-daily: fail-closed (sem serviço-diária); diária NÃO acumulada");
        break;
      }
      const tariff = await this.resolveTariff({
        tenantId,
        serviceCatalogId: ctx.dailyServiceCatalogId,
        scope: ctx.scope,
        branchId: entryBranchForAccrual(ctx),
        vehicleCategory: ctx.vehicleCategory,
        // Decisão do dono: o processo conserva a tarifa vigente na entrada; mudança futura não reprecifica
        // automaticamente o veículo que já está no pátio.
        date: ctx.enteredAt,
      });
      // FAIL-CLOSED: sem tarifa vigente na refDate ⇒ NÃO cobra 0; PARA e sinaliza (catch-up quando publicada).
      if (!tariff) {
        errors += 1;
        warn({ tenantId, processId, periodSeq: period.periodSeq, refDate: period.refDate, reason: "no_tariff_for_ref_date" }, "charging.accrue-daily: fail-closed (sem tarifa vigente na data); diária NÃO acumulada");
        break;
      }
      try {
        const result = await this.repository.accrueDailyCharge({
          tenantId,
          processId,
          duePeriodSeq: period.periodSeq,
          refDateOccurrence: occurrence,
          refDate: period.refDate,
          unitAmount: toMoneyString(tariff.unitPrice),
          tariffId: tariff.id,
          serviceCatalogId: ctx.dailyServiceCatalogId,
          currency: tariff.currency ?? "BRL",
          actorId,
          occurredAt: now,
        });
        if (result.created) accrued += 1;
      } catch (error) {
        if (error instanceof ChargeError && (error.reason === "daily_not_due_under_lock" || error.reason === "legacy_billed_period_unconfirmed")) {
          errors += 1;
          warn({ tenantId, processId, periodSeq: period.periodSeq, reason: error.reason }, "charging.accrue-daily: recusada sob a trava (período de leilão aberto ou conferência do sistema antigo); para o laço");
          break;
        }
        throw error;
      }
    }
    return { examined: true, accrued, errors };
  }

  // B-LEG-M03-CONFERENCIA-PERIODO — fecha as diárias de um veículo do sistema ANTIGO antes da saída para outro destino.
  // Processo comum ou só promovido: não faz nada (hold false, errors 0), como antes deste bloco.
  async closeLegacyDailiesForExit(tenantId: string, processId: string, exitAt: Date, actorId?: string): Promise<{ readonly hold: boolean; readonly errors: number }> {
    const ctx = await this.repository.loadAccrualContext(tenantId, processId);
    if (ctx?.legacyHold === undefined) return { hold: false, errors: 0 };
    if (ctx.legacyHold) return { hold: true, errors: 0 };
    return { hold: false, errors: (await this.accrueProcess(tenantId, processId, exitAt, actorId)).errors };
  }

  // Volta inteira de UMA organização, sem limite de fatia nem intervalo mínimo, com a hora fixa em `now`. Se ficou uma
  // volta aberta, continua dela. A tarefa de hora em hora usa accrueTenantSlice.
  async accrueTenantScan(tenantId: string, now: Date = new Date()): Promise<TenantAccrualScanResult> {
    const slice = await this.accrueTenantSlice(tenantId, {
      clock: () => now.getTime(),
      maxProcesses: Number.POSITIVE_INFINITY,
      maxMs: Number.POSITIVE_INFINITY,
      minIntervalMs: 0,
    });
    if (slice.outcome !== "completed" || !slice.runId) {
      throw new ChargeError(409, "CHARGE_CONFLICT", "accrual_run_busy", "Another pass is accruing dailies for this organization.");
    }
    return { runId: slice.runId, processed: slice.processed, accrued: slice.accrued, errors: slice.errors };
  }

  // Uma FATIA da volta: toma a reserva, visita processos a partir do ponto gravado e para em `completed` ou `partial`.
  // Uma transação por diária (accrueDailyCharge trava só aquele processo e confere a cobertura do dia sob a trava):
  // refazer um trecho depois de uma queda não repete dia. try/catch POR processo isola o raio de dano (F-4).
  async accrueTenantSlice(tenantId: string, options: TenantAccrualSliceOptions): Promise<TenantAccrualSliceResult> {
    const { clock, maxProcesses, maxMs, minIntervalMs } = options;
    const startedAt = clock();
    const token = randomUUID();
    const claim = await this.repository.claimRun({
      tenantId,
      runDate: new Date(startedAt).toISOString().slice(0, 10),
      token,
      leaseMs: RUN_LEASE_MS,
      minIntervalMs,
    });
    if (claim.kind !== "claimed") return { outcome: claim.kind, processed: 0, accrued: 0, errors: 0 };

    const lapLog = this.lapLogFor(tenantId, claim.runId);
    const warn: AccrualWarn = (fields, message) => {
      if (lapLog.admit(fields.reason)) logger.warn(fields, message);
    };
    const pageSize = CANDIDATE_PAGE;
    let cursor = claim.cursorProcessId;
    let visited = 0;
    let processed = 0;
    let accrued = 0;
    let errors = 0;
    const progress = () => ({
      tenantId,
      runId: claim.runId,
      token,
      leaseMs: RUN_LEASE_MS,
      cursorProcessId: cursor,
      processedCount: claim.processedCount + processed,
      accruedCount: claim.accruedCount + accrued,
      errorCount: claim.errorCount + errors,
    });
    const lostLease = (runId: string): TenantAccrualSliceResult => {
      this.lapLogs.delete(tenantId);
      logger.warn({ tenantId, runId }, "charging.accrue-daily: outra passada tomou a volta; esta parou");
      return { outcome: "lost", runId, processed, accrued, errors };
    };
    const sliceSpent = () => visited > 0 && (visited >= maxProcesses || clock() - startedAt >= maxMs);
    const checkpointDue = (since: number, last: number) => since >= CHECKPOINT_PROCESSES || clock() - last >= CHECKPOINT_MS;

    let saved = progress();
    let sinceCheckpoint = 0;
    let lastCheckpointAt = startedAt;
    try {
      let lapDone = false;
      let spent = false;
      while (!lapDone) {
        const page = await this.repository.listAccrualCandidates(tenantId, pageSize, cursor);
        for (const processId of page) {
          spent = sliceSpent();
          if (spent) break;
          try {
            const result = await this.accrueProcess(tenantId, processId, new Date(clock()), undefined, warn);
            if (result.examined) processed += 1;
            accrued += result.accrued;
            errors += result.errors;
          } catch (error) {
            errors += 1; // isola o processo que lança; ele é tentado de novo na volta seguinte
            if (lapLog.admit(scanErrorReason(error))) {
              logger.warn({ tenantId, processId, err: scanErrorReason(error) }, "charging.accrue-daily: processo falhou; a volta segue");
            }
          }
          visited += 1;
          sinceCheckpoint += 1;
          cursor = processId;
          if (checkpointDue(sinceCheckpoint, lastCheckpointAt)) {
            const point = progress();
            const kept = await this.repository.checkpointRun({ ...point, status: "running" });
            if (!kept) return lostLease(claim.runId);
            saved = point;
            sinceCheckpoint = 0;
            lastCheckpointAt = clock();
          }
        }
        if (spent) break; // parou no meio da página: quem não foi visitado conta como falta, mesmo na última página
        if (page.length < pageSize) lapDone = true;
      }

      // Fim da fatia: a reserva é solta nos dois casos, para a fatia seguinte da mesma organização não achá-la ocupada.
      const remaining = lapDone ? 0 : await this.repository.countAccrualCandidatesAfter(tenantId, cursor);
      const outcome = remaining === 0 ? "completed" : "partial";
      const closed = await this.repository.checkpointRun({ ...progress(), status: outcome, remainingCount: remaining });
      if (!closed) return lostLease(claim.runId);
      if (outcome === "completed") this.closeLapLog(tenantId, lapLog);
      return { outcome, runId: claim.runId, processed, accrued, errors, remaining };
    } catch (error) {
      // Falha fora de um processo (ex.: banco fora do ar): solta a reserva no ÚLTIMO PONTO GRAVADO, para o trecho incerto
      // ser revisitado. Se nem isto gravar, a reserva vence sozinha. A volta nunca se declara completa aqui.
      await this.repository.checkpointRun({ ...saved, status: "partial" }).catch(() => undefined);
      throw error;
    }
  }

  // Ordem de justiça da passada: quem está há mais tempo sem avançar vai primeiro.
  lastAccrualProgressAt(tenantId: string): Promise<Date | undefined> {
    return this.repository.lastAccrualProgressAt(tenantId);
  }

  private lapLogFor(tenantId: string, runId: string): LapLog {
    const current = this.lapLogs.get(tenantId);
    if (current?.runId === runId) return current;
    const created = new LapLog(runId);
    this.lapLogs.set(tenantId, created);
    return created;
  }

  private closeLapLog(tenantId: string, lapLog: LapLog): void {
    this.lapLogs.delete(tenantId);
    if (lapLog.reasons.size === 0) return;
    logger.warn(
      { tenantId, runId: lapLog.runId, reasons: Object.fromEntries(lapLog.reasons) },
      "charging.accrue-daily: volta completa com processos sem diária; resumo por motivo",
    );
  }
}

// Motivo SEM PII para o log: o `reason` do erro de domínio ou o nome da classe, nunca a mensagem.
function scanErrorReason(error: unknown): string {
  if (error instanceof ChargeError) return error.reason;
  return error instanceof Error ? error.name : "error";
}

// TOTAL DEVIDO público (getPublicSummary) e o `balance` da memória (R-8): o MESMO cálculo, um só valor de débito.
// Σ do líquido das exigíveis ainda não quitadas (cada uma com os ADJUSTMENTs que a apontam), clamp global em 0.
export function publicDueCents(lines: readonly ProcessCharge[]): number {
  let cents = 0;
  for (const line of lines) {
    if (line.kind === "ADJUSTMENT" && !isRemovalExitAdjustment(line)) continue; // ajustes comuns entram via o alvo; reajuste de saída é independente
    if (line.settledAt) continue; // já quitada → não é devida
    cents += dailyNetCents(line.id, lines);
  }
  return Math.max(0, cents);
}

// As datas das diárias devidas em `asOf`: é o que diz se a diária dispensada por pessoa ocupa vaga na fila. Sem data de
// entrada não há diária devida.
function dueRefDates(ctx: AccrualContext, asOf: Date): ReadonlySet<string> {
  if (!ctx.enteredAt) return new Set();
  return new Set(computeDuePeriods(buildAccrualParams(ctx, asOf)).map((period) => period.refDate));
}

function centsToMoneyString(cents: number): string {
  return toMoneyString(cents / 100);
}

function isValidDateOnly(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

// Instante da data local `dateOnly` na hora de parede `wall` do fuso (R-9). Converte por duas passadas de offset
// (DST-safe): parede-como-UTC − offset do fuso naquele instante.
function zonedDateAtWallTime(dateOnly: string, wall: { readonly hour: number; readonly minute: number; readonly second: number }, timeZone: string): Date {
  const [year, month, day] = dateOnly.split("-").map(Number) as [number, number, number];
  const wallAsUtc = Date.UTC(year, month - 1, day, wall.hour, wall.minute, wall.second);
  let guess = wallAsUtc;
  for (let pass = 0; pass < 2; pass += 1) {
    const seen = localWallClock(new Date(guess), timeZone);
    const seenAsUtc = Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute, seen.second);
    guess = wallAsUtc - (seenAsUtc - guess);
  }
  return new Date(guess);
}

// Σ money (centavos, evita float). ADJUSTMENT pode ser negativo ⇒ soma assinada.
function sumMoney(values: readonly string[]): string {
  const cents = values.reduce((acc, value) => acc + Math.round(Number(value) * 100), 0);
  return toMoneyString(cents / 100);
}

// A-01 — identidade lógica do período devido = (refDate, ocorrência daquela refDate no horizonte). O ordinal
// físico do ledger (period_seq) é alocado pelo repositório sob a trava; aqui só se nomeia o período devido.
function withRefDateOccurrence(periods: readonly DuePeriod[]): Array<{ period: DuePeriod; occurrence: number }> {
  const seen = new Map<string, number>();
  return periods.map((period) => {
    const occurrence = (seen.get(period.refDate) ?? 0) + 1;
    seen.set(period.refDate, occurrence);
    return { period, occurrence };
  });
}

// ── B-LEG-M03-04a — estado de liberação (extração PURA, sem mudança de comportamento) ────────────────────────
// O ato de quitação recalcula o M03-03 SOB o lock do processo usando o ledger ligado ao tx: o MESMO contrato
// do gate de liberação, agora como função pura (o getReleaseChargeState apenas carrega ctx/linhas e delega).
export function computeReleaseChargeState(ctx: AccrualContext, lines: readonly ProcessCharge[], now: Date): ReleaseChargeState {
  const exigible = lines.filter((line) => line.kind !== "ADJUSTMENT" || isRemovalExitAdjustment(line));
  const debtsSettled = exigible.every((line) => line.settledAt !== undefined);
  const exigibleCount = exigible.length;
  // over-accrual (reconciliação): DAILYs além do teto AT asOf=min(now, frozen_at). frozen ⇒ estável.
  const freezeAsOf = ctx.frozenAt ? new Date(Math.min(now.getTime(), ctx.frozenAt.getTime())) : now;
  const dueDates = dueRefDates(ctx, freezeAsOf);
  // Diária que o sistema estornou não conta, em veículo nenhum: contada, empurraria diária boa para "a mais".
  // A fila é pelo DIA, não pela ordem de lançamento: o que passa do teto é o fim dela.
  const dailies = dailyQueue(lines, dueDates); // QUEUE_BY_DAY
  const persistedDailyCount = dailies.length;
  let overAccruedDailyIds: string[] = [];
  let nDueNow = 0;
  let nAccrueAtFreezeValue = 0;
  if (ctx.enteredAt) {
    // freeze-retroactive (salto A): nDue (uncapped, time-based) AT now. Se < persistedDailyCount, congelar em now
    // estranharia DAILYs já acumuladas (period termina depois de now) — MODEL-CORRECT p/ ROLLING e CALENDAR.
    // Os dias que o sistema antigo já cobrou saem da conta: o livro do ERP só tem os dele.
    // B-PAGOU-PARA-DIARIA — sem a parada do pagamento: esta conta só recusa abrir a liberação com data para trás.
    const summaryNow = summarizeAccrual(buildAccrualParams({ ...ctx, dailyPaidStopAt: undefined, legacyPaidStopAt: undefined }, now)); // FREEZE_GUARD_IGNORES_PAID_STOP
    nDueNow = summaryNow.nDue - summaryNow.legacyCoveredCount;
    const freezeSummary = summarizeAccrual(buildAccrualParams(ctx, freezeAsOf));
    const nAccrueAtFreeze = freezeSummary.nAccrue;
    const overAccruedUnpaid = dailies.slice(nAccrueAtFreeze).filter((daily) => daily.settledAt === undefined);
    overAccruedDailyIds = overAccruedUnpaid.map((daily) => daily.id);
    nAccrueAtFreezeValue = nAccrueAtFreeze;
  }
  const nAccrueAtFreeze = nAccrueAtFreezeValue;
  const dailyShortfall = Math.max(0, nAccrueAtFreeze - persistedDailyCount);
  // M1 (invariante financeiro) — consistente ⟺ o LÍQUIDO de TODA DAILY sobre-acumulada é 0 (centavo EXATO):
  // total_da_DAILY + Σ(ADJUSTMENTs que a apontam) == 0. Um ADJUSTMENT PARCIAL pré-existente (ex. −0,01 postado por
  // um insider com charging:create) deixa líquido≠0 → NÃO consistente → 409 na consumação. Fecha o furo do gate
  // por-existência (que liberaria o cidadão cobrado acima do teto CTB §10, imutável na cadeia).
  const reconciliationConsistent = overAccruedDailyIds.every((id) => dailyNetCents(id, lines) === 0);
  const settledTotal = sumMoney(lines.map((line) => line.totalAmount));
  return {
    debtsSettled,
    reconciliationConsistent,
    settledTotal,
    overAccruedDailyIds,
    persistedDailyCount,
    nDueNow,
    nAccrueAtFreeze,
    dailyShortfall,
    exigibleCount,
    enteredAt: ctx.enteredAt,
    frozenAt: ctx.frozenAt,
  };
}

// ── B-LEG-M03-04a — ATO de quitação manual no balcão (dinheiro; plano B-LEG-M03-04 §3) ──────────────────────
// UMA transação RLS por ato. Ordem global de locks: advisory de período (SHARED) → FOR UPDATE do processo →
// FOR UPDATE do título (dentro do miolo financeiro). Falhou qualquer passo ⇒ rollback TOTAL (nada de linha
// quitada, título, recebimento, evento ou recibo). O valor é SEMPRE do servidor: o `amount` do corpo é só
// confirmação comparada em centavos (A-05: valor forjado não altera total).

const IMPOUND_SETTLEMENT_SOURCE_TYPE = "impound_process";
const UNIDENTIFIED_PAYER = "Responsável não identificado";

type ManualSettlementUnitInput = {
  /** Dia do Financeiro (São Paulo) em que o pedido chegou, AAAA-MM-DD. */
  readonly today: string;
  // B-LEG-M03-03r — o ator do ato: o recorte de pátio é decidido sob a trava do processo, nesta unidade.
  readonly actor: ChargeActorContext;
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly processId: string;
  readonly parsed: SettlementBody;
  readonly fingerprint: string;
  // Conta do ATO DE DINHEIRO. `undefined` no ato de RECONCILIAÇÃO (devido zero): nenhum dinheiro entra,
  // nenhuma conta é usada. Validada no fast-fail de pool ANTES de abrir a unidade; dentro da unidade o ato
  // de dinheiro re-exige a conta (fail-closed) antes de qualquer escrita financeira.
  readonly account: FinancialAccountRef | undefined;
  // B-GRV-PATIO-INTEGRACOES — a conta pedida no corpo (`account_id`); `undefined` na reconciliação.
  readonly accountId: string | undefined;
  readonly competencia: string;
  /** B-PAGOU-PARA-DIARIA — quando a quitação foi registrada (`occurredAt` é a data informada do pagamento). */
  readonly registeredAt: Date;
};

// `coversAll`: o ato cobre tudo o que está em aberto. Só então ele carimba e estorna as sobre-acumuladas.
type SettlementSelection =
  | {
      readonly kind: "settlement";
      readonly coversAll: boolean;
      readonly currency: string;
      readonly totalDueCents: number;
      readonly lines: readonly { readonly charge: ProcessCharge; readonly amountCents: number }[];
      // B-LEG-M03-04a — carimbo da quitação TOTAL: além das linhas pagáveis, as DAILYs sobre-acumuladas que o
      // estorno zera. O gate de liberação exige settledAt em TODA linha exigível (debtsSettled) — mesmo efeito
      // do ato legado. Na parcial explícita o carimbo é só a seleção.
      readonly stampChargeIds: readonly string[];
    }
  | {
      // ATO DE RECONCILIAÇÃO — devido ZERO com exigível ainda NÃO quitada (DAILY sobre-acumulada com líquido
      // ≠ 0, ou linha cujo líquido foi zerado por ADJUSTMENT). Nenhuma linha de pagamento: o carimbo cobre
      // toda exigível pendente e o estorno residual zera as sobre-acumuladas, como fazia o ato legado.
      readonly kind: "reconciliation";
      readonly coversAll: true;
      readonly stampChargeIds: readonly string[];
    };

// O que o ato pode cobrar agora. A seleção do ato e a prévia usam a MESMA conta.
export type Settleable = {
  readonly currency: string;
  /** Exigíveis ainda não quitadas, inclusive as que o ato só carimba (sobre-acumuladas e estornadas). */
  readonly open: readonly ProcessCharge[];
  /** As linhas que entram no valor e no recibo. */
  readonly payable: readonly ProcessCharge[];
  readonly netCentsById: ReadonlyMap<string, number>;
  readonly totalDueCents: number;
};

export type SettlementAccountProblem = "yard_account_missing" | "yard_account_inactive" | "account_currency_mismatch";

export type SettlementPreview = {
  readonly kind: "payment" | "reconciliation" | "nothing_due";
  readonly amount: string;
  readonly currency: string;
  readonly chargeCount: number;
  /** Diárias além do devido que o ato vai estornar. */
  readonly reversedDailyCount: number;
  readonly account: { readonly id: string; readonly name: string } | null;
  readonly accountProblem: SettlementAccountProblem | null;
  /** Dia do Financeiro (São Paulo), AAAA-MM-DD. */
  readonly today: string;
  /** Primeiro dia aceito para o pagamento: o do congelamento; sem congelamento, hoje. */
  readonly earliestPaidOn: string;
  /** Há caixa aberto do pátio nesta conta? `null` quando não há conta para receber. */
  readonly cashSessionOpen: boolean | null;
};

type SettlementPreviewReading = {
  readonly state: ReleaseChargeState;
  readonly ledger: readonly ProcessCharge[];
  readonly yardFinancialAccountId: string | null;
  readonly frozenAt: Date | undefined;
  readonly cashSessionOpen: boolean | null;
};

function processNotFoundError(): ChargeError {
  return new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
}

function legacyHoldSettlementError(): ChargeError {
  return new ChargeError(409, "CHARGE_CONFLICT", "legacy_billed_period_unconfirmed", "The legacy billed period must be confirmed before settling charges.");
}

function entryCorrectionDailyUnpostableError(): ChargeError {
  return new ChargeError(
    422,
    "CHARGE_INVALID",
    "entry_correction_daily_unpostable",
    "A correção não foi salva: falta diária a lançar e não há serviço de diária ou tarifa vigente na nova data de entrada. Cadastre a tarifa e corrija de novo.",
  );
}

function settlementBeforeFreezeError(): ChargeError {
  return new ChargeError(422, "CHARGE_INVALID", "settlement_date_before_freeze", "The payment date cannot be before the day the amount was frozen.");
}

function settlementCashDateError(): ChargeError {
  return new ChargeError(422, "CHARGE_INVALID", "settlement_cash_date_not_today", "Cash can only be received with today's date.");
}

function reservedDescriptionError(): ChargeError {
  return new ChargeError(422, "CHARGE_INVALID", "reserved_description", "This description is reserved for automatic reversals.");
}

function settlementLogoNotFoundError(): ChargeError {
  return new ChargeError(404, "CHARGE_SETTLEMENT_NOT_FOUND", "logo_not_found", "Settlement receipt has no logo.");
}

/** F2b — arquivo do logo congelado (stream verificado; sem storage key, path ou URL no payload). */
export type ReceiptLogoFile = {
  readonly body: Buffer | import("node:stream").Readable;
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes?: number;
};

export type ReceiptLogoReader = {
  getBranchLogoDownload(tenantId: string, branchId: string, attachmentId: string): Promise<ReceiptLogoFile>;
};

async function defaultReceiptLogoReader(): Promise<ReceiptLogoReader> {
  const { createDefaultAttachmentService } = await import("../attachments/attachment.service.js");
  return createDefaultAttachmentService();
}

function noPendingChargesError(): ChargeError {
  return new ChargeError(409, "CHARGE_CONFLICT", "no_pending_charges", "There are no pending charges to settle for this process.");
}

function amountMismatchError(serverAmountCents: number): ChargeError {
  return new ChargeError(
    409,
    "CHARGE_CONFLICT",
    "amount_mismatch",
    `The informed amount does not match the amount due computed by the server (${centsToMoneyString(serverAmountCents)}).`,
  );
}

function invalidChargeSelectionError(): ChargeError {
  return new ChargeError(
    409,
    "CHARGE_CONFLICT",
    "invalid_charge_selection",
    "charge_ids must reference unsettled charge lines of this process.",
  );
}

function duplicateSettlementActionError(): ChargeError {
  return new ChargeError(
    409,
    "CHARGE_CONFLICT",
    "duplicate_action",
    "A settlement with this client_action_id already exists for a different request.",
  );
}

function settlementAccountProblem(account: FinancialAccountRef | undefined, currency: string): SettlementAccountProblem | null {
  if (!account) return "yard_account_missing";
  if (!account.isActive) return "yard_account_inactive";
  return account.currency === currency ? null : "account_currency_mismatch";
}

export function computeSettleable(state: ReleaseChargeState, lines: readonly ProcessCharge[]): Settleable {
  const currency = lines.find((line) => line.kind !== "ADJUSTMENT")?.currency ?? lines[0]?.currency ?? "BRL";
  const overAccrued = new Set(state.overAccruedDailyIds);
  const open = lines.filter((line) => (line.kind !== "ADJUSTMENT" || isRemovalExitAdjustment(line)) && line.settledAt === undefined);
  const settleable = open.filter((line) => !overAccrued.has(line.id));
  // Diária zerada (estornada ou dispensada) não é cobrança: fora do recibo; o ato que cobre tudo só a carimba.
  const payable = settleable.filter((line) => !isFullyReversedDaily(line, lines)); // REVERSED_NOT_BILLED
  const netCentsById = new Map(payable.map((line) => [line.id, dailyNetCents(line.id, lines)]));
  const totalDueCents = Math.max(0, payable.reduce((acc, line) => acc + (netCentsById.get(line.id) ?? 0), 0));
  return { currency, open, payable, netCentsById, totalDueCents };
}

// Congelado, a conta é a do congelamento: no próprio dia, um horário anterior a ele não tira diária do devido.
function settlementStateAsOf(accrual: AccrualContext, instant: Date): Date {
  return accrual.frozenAt && accrual.frozenAt.getTime() > instant.getTime() ? accrual.frozenAt : instant;
}

// Seleção PURA das linhas do ato: o universo pagável são as exigíveis pendentes FORA das sobre-acumuladas
// (essas o estorno reconcilia). Parcial é SUBSET explícito desse universo; total é o conjunto inteiro. Nos
// dois casos o `amount` confirmado tem de bater com o líquido do servidor em centavos — divergência é 409
// ANTES de qualquer escrita. due == 0 SEM exigível pendente ⇒ no_pending_charges (código já catalogado no
// contrato 015); due == 0 COM exigível pendente ⇒ ato de RECONCILIAÇÃO (só quando `amount` é "0.00";
// `amount` > 0 diverge do devido do servidor ⇒ 409 amount_mismatch, sem escrita).
function selectSettlementLines(
  state: ReleaseChargeState,
  lines: readonly ProcessCharge[],
  requestedIds: readonly string[] | undefined,
  amountCents: number,
): SettlementSelection {
  const { currency, open, payable, netCentsById, totalDueCents } = computeSettleable(state, lines);
  if (totalDueCents === 0) {
    if (open.length === 0) {
      throw noPendingChargesError();
    }
    if (amountCents !== 0) {
      throw amountMismatchError(0);
    }
    return { kind: "reconciliation", coversAll: true, stampChargeIds: open.map((line) => line.id) };
  }
  const payableById = new Map(payable.map((line) => [line.id, line]));
  const selected =
    requestedIds === undefined
      ? payable
      : requestedIds.map((id) => {
          const charge = payableById.get(id);
          if (!charge) {
            throw invalidChargeSelectionError();
          }
          return charge;
        });
  const selectedCents = selected.reduce((acc, line) => acc + (netCentsById.get(line.id) ?? 0), 0);
  const serverCents = requestedIds === undefined ? totalDueCents : selectedCents;
  if (serverCents <= 0 || amountCents !== serverCents) {
    throw amountMismatchError(Math.max(0, serverCents));
  }
  // Parcial explícita que COBRE TODAS as linhas pagáveis equivale à quitação total: carimba também as
  // sobre-acumuladas (que o estorno deste ato zera) — sem isso o gate debtsSettled (settledAt em toda
  // exigível) ficaria inalcançável quando o ato com due==0 é recusado (409 no_pending_charges).
  const coversAll = requestedIds === undefined || selected.length === payable.length;
  return {
    kind: "settlement",
    coversAll,
    currency,
    totalDueCents,
    lines: selected.map((charge) => ({ charge, amountCents: netCentsById.get(charge.id) ?? 0 })),
    stampChargeIds: (coversAll ? open : selected).map((charge) => charge.id),
  };
}

// B-PAGOU-PARA-DIARIA — onde a diária para quando o ato cobre tudo; undefined = a conta segue correndo.
// ÚNICO lugar da data da parada. Com a liberação aberta é a do congelamento; sem ela, a do REGISTRO. Pagamento informado com
// data para trás que deixa dia devido até o registro não quitou tudo: esses dias seguem devidos e a conta corre. Se o dono
// decidir que vale o dia do pagamento (pagou no sábado, registrou na segunda), é aqui que muda: devolver `parsed.occurredAt`.
// Veículo que ainda não entrou no pátio não tem diária a parar: pagar o reboque antes não isenta a estadia.
// B-LEI-RETIRADA-QUITADO — em período sem diária que este ato encerra, a conta já parou no início dele: parar no registro
// faria o dia da volta, cobrado por dia civil, nascer depois de tudo quitado.
function paidInFullStopAt(accrual: AccrualContext, ledger: readonly ProcessCharge[], state: ReleaseChargeState, registeredAt: Date, suspendedFrom: Date | undefined): Date | undefined {
  if (accrual.frozenAt) return accrual.frozenAt; // PAID_STOP_AT_FREEZE
  if (!accrual.enteredAt) return undefined; // PAID_STOP_NEEDS_ENTRY
  const dueAtRegistration = computeReleaseChargeState(accrual, ledger, registeredAt).nAccrueAtFreeze;
  if (dueAtRegistration > state.nAccrueAtFreeze) return undefined; // PAID_STOP_COVERS_REGISTRATION
  return suspendedFrom && suspendedFrom > accrual.enteredAt && suspendedFrom < registeredAt ? suspendedFrom : registeredAt; // PAID_STOP_AT_SUSPENSION
}

// B-LEI-RETIRADA-QUITADO — início do período sem diária que a retirada do leilão encerra; undefined = nada a encerrar.
function auctionSuspensionStart(accrual: AccrualContext, processStatus: string): Date | undefined {
  if (processStatus !== "AUCTION_ELIGIBLE" && processStatus !== "AUCTION_PREP") return undefined;
  return accrual.suspensions.find((suspension) => suspension.to === undefined)?.from;
}

// B-LEI-RETIRADA-QUITADO — quitou tudo: o veículo sai do lote, na MESMA transação. Chamada depois do carimbo e dos estornos.
// A conta é refeita com o livro que o ato deixou e com o período sem diária já encerrado: se algo for devido até o REGISTRO
// (data informada para trás, diária estornada que volta, diária por lançar), o veículo fica no leilão.
// A retirada vale no registro, não na data informada do pagamento, e nunca antes do início do período que ela encerra.
async function withdrawFromAuctionIfNothingDue(
  unit: SettlementUnitContext,
  input: { readonly tenantId: string; readonly processId: string; readonly actorId: string },
  accrual: AccrualContext,
  suspendedFrom: Date | undefined,
  stoppedAt: Date | undefined,
  registeredAt: Date,
): Promise<void> {
  // 1 ms depois: o banco guarda microssegundos, que se perdem na leitura.
  const withdrawnAt = suspendedFrom && suspendedFrom >= registeredAt ? new Date(suspendedFrom.getTime() + 1) : registeredAt; // AUCTION_WITHDRAW_NOT_BEFORE_SUSPENSION
  const after: AccrualContext = {
    ...accrual,
    dailyPaidStopAt: accrual.dailyPaidStopAt ?? stoppedAt,
    suspensions: accrual.suspensions.map((suspension) =>
      suspendedFrom && suspension.to === undefined ? { ...suspension, to: withdrawnAt } : suspension),
  };
  const ledger = await unit.charges.listCharges({ tenantId: input.tenantId, processId: input.processId });
  const state = computeReleaseChargeState(after, ledger, registeredAt);
  if (!state.debtsSettled || state.dailyShortfall > 0) return; // AUCTION_WITHDRAW_NOTHING_DUE_AFTER_ACT
  await unit.withdrawFromAuctionAfterFullSettlement({ ...input, occurredAt: withdrawnAt });
}

// Instruções PURAS de estorno das DAILYs sobre-acumuladas. O resíduo de cada uma é calculado pelo repositório
// SOB o lock do processo (idempotente por valor: líquido já zero ⇒ não posta). Os DOIS atos — quitação e
// reconciliação — estornam exatamente o mesmo conjunto, com a mesma semântica do settle legado.
function buildEstornoInstructions(
  state: ReleaseChargeState,
  ledger: readonly ProcessCharge[],
): EstornoInstruction[] {
  const ledgerById = new Map(ledger.map((line) => [line.id, line]));
  return state.overAccruedDailyIds
    .map((id) => ledgerById.get(id))
    .filter((charge): charge is ProcessCharge => charge !== undefined)
    .map((charge) => ({ dailyChargeId: charge.id, currency: charge.currency }));
}

// Leitura da prévia: a ordem do ato (processo → pátio/ator → corte de leilão → conferência → livro), sem nenhuma escrita.
async function readSettlementPreviewInUnit(
  unit: SettlementUnitContext,
  actor: ChargeActorContext,
  processId: string,
  now: Date,
): Promise<SettlementPreviewReading> {
  const { tenantId } = actor;
  const process = await unit.findProcessForUpdate(tenantId, processId);
  if (!process) throw processNotFoundError();
  const scope = await unit.assertActorScopeAfterProcessLock(actor, process); // recorte-patio-03r preview-tx
  assertSettlementBeforeAuctionList(process.status);
  const accrual = await unit.charges.loadAccrualContext(tenantId, processId);
  if (!accrual) throw processNotFoundError();
  if (accrual.legacyHold) throw legacyHoldSettlementError(); // LEGACY_HOLD_PREVIEW
  const ledger = await unit.charges.listCharges({ tenantId, processId });
  return {
    state: computeReleaseChargeState(accrual, ledger, settlementStateAsOf(accrual, now)),
    ledger,
    yardFinancialAccountId: scope.yardFinancialAccountId,
    frozenAt: accrual.frozenAt,
    cashSessionOpen:
      process.yardId && scope.yardFinancialAccountId !== null
        ? await unit.hasOpenCashSession(tenantId, process.yardId, scope.yardFinancialAccountId)
        : null,
  };
}

async function runManualSettlementInUnit(unit: SettlementUnitContext, input: ManualSettlementUnitInput): Promise<ManualSettlementResult> {
  const { tenantId, actorUserId, processId, parsed, fingerprint, account, competencia } = input;
  // (1) Período PRIMEIRO: advisory SHARED antes de qualquer row lock (regra do lar único, DIN-008). O settle
  // não tem fast-fail próprio de período — a autoridade é o guard compartilhado com o payTitle.
  await assertTitlePaymentPeriodInUnit(unit.fin, competencia);
  // (2) FOR UPDATE do processo: serializa quitação × reajuste × leilão no mesmo processo; cross-tenant ⇒ 404.
  const process = await unit.findProcessForUpdate(tenantId, processId);
  if (!process) {
    throw processNotFoundError();
  }
  // (2b) B-LEG-M03-03r — pátio e ator FOR SHARE e concessões relidas nesta tx, ANTES do replay e da escrita.
  const scope = await unit.assertActorScopeAfterProcessLock(input.actor, process); // recorte-patio-03r tx-settle
  // (3) Idempotência SOB o lock: ato commitado com o mesmo triplo — fingerprint igual ⇒ replay do recibo
  // original (nada é escrito de novo); corpo diverso ⇒ 409 (a chave do cliente não pode ser reaproveitada).
  const existing = await unit.settlements.findByAction(tenantId, actorUserId, parsed.clientActionId);
  if (existing) {
    if (existing.requestFingerprint === fingerprint) {
      if (await unit.reversals.findBySettlement(tenantId, existing.id)) throw settlementReversedError(); // SETTLE_REPLAY_REVERSED
      return { kind: "settlement", replayed: true, receipt: existing.receipt };
    }
    throw duplicateSettlementActionError();
  }
  // (3b) Corte de leilão ANTES de qualquer escrita financeira (defesa em profundidade: no banco o rollback
  // da unidade já garantia; na unidade de memória evita título/recebimento órfãos de ato recusado). O replay
  // acima devolve o recibo original SEM escrever — por isso o corte vem depois dele.
  assertSettlementBeforeAuctionList(process.status);
  // (4) Recálculo/congelamento do M03-03 SOB o lock (Q5=A): due, sobre-acumuladas e seleção validados aqui.
  const accrual = await unit.charges.loadAccrualContext(tenantId, processId);
  if (!accrual) {
    throw processNotFoundError();
  }
  // Sob a trava: em conferência ninguém paga valor incompleto (nem recebe recibo dele).
  if (accrual.legacyHold) throw legacyHoldSettlementError(); // LEGACY_HOLD_SETTLE
  // Data anterior ao dia do congelamento tiraria diárias do devido. Depois da repetição: ato antigo ainda devolve o recibo.
  if (accrual.frozenAt && deriveBusinessDate(parsed.occurredAt) < deriveBusinessDate(accrual.frozenAt)) throw settlementBeforeFreezeError(); // SETTLE_NOT_BEFORE_FREEZE
  // O dinheiro entra no caixa aberto agora, e a gaveta não conta o de outro dia. Também depois da repetição.
  if (parsed.kind === "settlement" && parsed.paymentMethod === "cash" && deriveBusinessDate(parsed.occurredAt) !== input.today) throw settlementCashDateError(); // CASH_ONLY_TODAY
  const ledger = await unit.charges.listCharges({ tenantId, processId });
  const state = computeReleaseChargeState(accrual, ledger, settlementStateAsOf(accrual, parsed.occurredAt));
  const requestedIds = parsed.kind === "settlement" ? parsed.chargeIds : undefined;
  const selection = selectSettlementLines(state, ledger, requestedIds, parsed.amountCents);
  // Na parcial nada é estornado: a diária sumiria do devido sem estar no recibo. O ato que cobre tudo faz o acerto.
  const estornos = selection.coversAll ? buildEstornoInstructions(state, ledger) : []; // PARTIAL_NO_REVERSAL
  const estornosLiquidos = estornos.filter((estorno) => dailyNetCents(estorno.dailyChargeId, ledger) !== 0); // D7_NET_REVERSAL
  if (estornosLiquidos.length > 0) await unit.assertFiscalRitoBeforeReversal(tenantId, processId); // D7_SETTLE_REVERSAL
  // B-PAGOU-PARA-DIARIA — quitou tudo, a diária para. Gravada depois da última escrita do ato.
  const stopsDailies = selection.coversAll; // PAID_IN_FULL_ONLY
  const suspendedFrom = auctionSuspensionStart(accrual, process.status);
  const stoppedAt = stopsDailies ? paidInFullStopAt(accrual, ledger, state, input.registeredAt, suspendedFrom) : undefined;
  // (4b) ATO DE RECONCILIAÇÃO — devido ZERO: nenhum dinheiro muda de mão, então NÃO há conta, título,
  // recebimento, recibo nem linha em impound_manual_settlements (a tabela exige title_id/entry_id NOT NULL e
  // CHECK amount > 0 — nenhum predicado é afrouxado). O ato faz só o que o legado fazia: estorno residual das
  // sobre-acumuladas + carimbo `settled_*` + 1 evento SETTLEMENT, tudo na MESMA transação. Sem ele o processo
  // cuja única pendência é sobre-acumulada nunca alcançaria o gate de liberação (debtsSettled +
  // reconciliationConsistent) — regressão de paridade contra o settle legado.
  if (selection.kind === "reconciliation") {
    const reconciled = await unit.charges.settleProcess({
      tenantId,
      processId,
      estornos,
      note: parsed.note,
      actorId: actorUserId,
      occurredAt: parsed.occurredAt,
      onlyChargeIds: selection.stampChargeIds,
    });
    // Acerto de valor zero só para a conta se já entrou dinheiro neste processo: dispensar tudo não é pagar.
    const moneyAlreadyPaid = ledger.some((line) => line.settledAt !== undefined && dailyNetCents(line.id, ledger) > 0); // ZERO_ACT_NEEDS_MONEY
    if (stoppedAt && moneyAlreadyPaid) await unit.charges.stopDailiesPaidInFull({ tenantId, processId, stoppedAt, recordedAt: new Date() });
    // B-LEI-RETIRADA-QUITADO — acerto de valor zero só retira se já entrou dinheiro no processo (mesma condição da diária).
    // AUCTION_WITHDRAW_PAID_IN_FULL (acerto sem dinheiro): a condição exige `moneyAlreadyPaid`.
    if (moneyAlreadyPaid) {
      await withdrawFromAuctionIfNothingDue(unit, { tenantId, processId, actorId: actorUserId }, accrual, suspendedFrom, stoppedAt, input.registeredAt);
    }
    return {
      kind: "reconciliation",
      processId,
      settledTotal: reconciled.settledTotal,
      settledCount: reconciled.settledCount,
      estornoCount: reconciled.estornoCount,
      chargeIds: reconciled.chargeIds,
      note: parsed.note,
    };
  }
  // (4c) ATO DE DINHEIRO — invariante fail-closed: a conta foi validada no fast-fail de pool ANTES de abrir a
  // unidade (settle). Se um chamador futuro entrar aqui sem conta, NADA é escrito (nunca dinheiro sem conta).
  if (parsed.kind !== "settlement" || account === undefined) {
    throw invalidAccountReferenceError();
  }
  // (4d) B-GRV-PATIO-INTEGRACOES (D-DONO-1812-RESPOSTAS-MANHA, item 10) — a baixa manual só entra na conta CADASTRADA
  // do pátio do processo, lida da mesma linha de `yards` travada FOR SHARE no passo (2b) (a troca concorrente espera
  // este commit). Sem pátio, sem conta, ou conta diferente: o MESMO 400 invalid_account_reference, antes de qualquer
  // escrita (não revela se a conta faltava, divergia ou era de outra organização). Sem fallback. Depois do replay (3).
  if (scope.yardFinancialAccountId === null || scope.yardFinancialAccountId !== input.accountId) {
    throw invalidAccountReferenceError();
  }
  // Moeda da conta = moeda do ledger (single-currency por conta/título no v1 — mesma regra do payTitle).
  if (account.currency !== selection.currency) {
    throw currencyMismatchError();
  }
  // (5) UM título POR ATO de quitação (Emenda P5b) — source_id = id do ato (gerado aqui e gravado em
  // impound_manual_settlements no passo (8)); valor = o recebido NESTE ato. O título nasce e é pago na
  // MESMA transação, pelo recebimento do passo (6). O vínculo processo ↔ título continua em
  // impound_manual_settlements.title_id — o serviço NÃO procura título por processId. Paridade mínima
  // com o legado (gravaConta.php): um processo pago em duas idas ao balcão tem duas contas. O índice de
  // origem segue valendo sem predicado alterado: um source_id (ato) por título.
  // (4d) F2b — FOTOGRAFIA do recibo v2, lida NESTA transação (depois das travas, antes de qualquer escrita do
  // ato): processo/veículo, entrada efetiva, pátio/fuso, filial/timbre, pagador e limites do catálogo. Falha de
  // leitura aborta a unidade inteira (nem título, nem recebimento, nem carimbo). Sem pátio ou sem filial a
  // quitação SEGUE com o timbre nulo (EM-F2B-SEM-FILIAL — decisão do dono D-DONO-1812-QUITACAO-SEM-FILIAL-SEGUE).
  const sources = await unit.loadReceiptSources(
    tenantId,
    processId,
    [...new Set(selection.lines.map((line) => line.charge.serviceCatalogId).filter((id): id is string => Boolean(id)))],
  );
  // Pagador: snapshot ativo PAYER ?? snapshot ativo OWNER ?? nome congelado no processo (proprietário ?? condutor
  // ?? placa ?? "Responsável não identificado"). O documento acompanha EXATAMENTE a pessoa escolhida.
  const payer = resolveReceiptPayer(sources, process);
  const partyName = payer.name;
  const settlementId = randomUUID();
  const title = await unit.fin.titles.create({
    tenantId,
    direction: "receivable",
    partyType: "other",
    partyName,
    amount: parsed.amountCents / 100,
    currency: selection.currency,
    issueDate: parsed.occurredAt,
    dueDate: parsed.occurredAt,
    status: "open",
    competencia,
    yardId: process.yardId ?? undefined,
    sourceType: IMPOUND_SETTLEMENT_SOURCE_TYPE,
    sourceId: settlementId,
    description: "Débitos de custódia — quitação manual",
    createdBy: actorUserId,
    updatedBy: actorUserId,
  });
  // (6) UM recebimento pelo miolo existente da unidade financeira (o MESMO do payTitle): lançamento com o
  // client_action_id do ato (reusa a guarda financial_entries_title_client_action_active_key) + CAS do título.
  const entry = await applyTitlePaymentInUnit(unit.fin, {
    tenantId,
    userId: actorUserId,
    title,
    account,
    yardId: process.yardId ?? undefined,
    amount: parsed.amountCents / 100,
    direction: "in",
    paymentMethod: parsed.paymentMethod,
    occurredAt: parsed.occurredAt,
    competencia,
    description: "Quitação de débitos de custódia no balcão",
    clientActionId: parsed.clientActionId,
  });
  // (7) Carimbo SOMENTE nas linhas realmente pagas (alocação parcial explícita) + estorno das DAILYs
  // sobre-acumuladas + 1 evento SETTLEMENT na cadeia (settleProcess, sob o MESMO lock reentrante).
  const settleResult = await unit.charges.settleProcess({
    tenantId,
    processId,
    estornos,
    note: parsed.note,
    actorId: actorUserId,
    occurredAt: parsed.occurredAt,
    onlyChargeIds: selection.stampChargeIds,
  });
  // B-LEI-RETIRADA-QUITADO — quitou tudo: o veículo sai do lote (NA MESMA transação). O recibo é a última escrita.
  // AUCTION_WITHDRAW_PAID_IN_FULL (ato de dinheiro): só a quitação TOTAL retira; a parcial não.
  if (selection.coversAll) {
    await withdrawFromAuctionIfNothingDue(unit, { tenantId, processId, actorId: actorUserId }, accrual, suspendedFrom, stoppedAt, input.registeredAt);
  }
  // (8) Ato append-only com o snapshot IMUTÁVEL do recibo — ÚLTIMA escrita da unidade: o P2002 de qualquer
  // unicidade aborta TUDO no Postgres (o serviço decide replay × 409 fora da tx). Linha com líquido negativo
  // (só por ADJUSTMENT de insider) é gravada como 0.00 — o CHECK amount >= 0 da migration não é afrouxado e o
  // total recebido do recibo permanece o valor real do ato.
  const receiptLines: ManualSettlementReceiptLineV2[] = selection.lines.map((line) => ({
    chargeId: line.charge.id,
    kind: line.charge.kind,
    refDate: line.charge.refDate,
    description: line.charge.description,
    amount: centsToMoneyString(Math.max(0, line.amountCents)),
    // F2b — atributos congelados da própria linha quitada: nada aqui recalcula preço, total ou diária.
    quantity: line.charge.quantity,
    quantityCap: receiptQuantityCap(line.charge, accrual, sources),
    unitAmount: line.charge.unitAmount,
    billingMode: line.charge.billingMode ?? null,
    periodSeq: line.charge.periodSeq ?? null,
  }));
  // (8a) F2b — logo congelado: a marca de retenção entra NESTA transação (rollback junto com o ato).
  const letterhead = await freezeReceiptLetterhead(unit, tenantId, sources);
  const issuedAt = new Date();
  const receipt: ManualSettlementReceiptV2 = {
    version: 2,
    dailyGroupingVersion: 1,
    settlementId,
    processId,
    titleId: title.id,
    entryId: entry.id,
    accountId: account.id,
    paymentMethod: parsed.paymentMethod,
    amount: parsed.amount,
    currency: selection.currency,
    partyName,
    paidAt: parsed.occurredAt.toISOString(),
    lines: receiptLines,
    settledTotal: settleResult.settledTotal,
    settledCount: settleResult.settledCount,
    estornoCount: settleResult.estornoCount,
    chargeIds: settleResult.chargeIds,
    note: parsed.note,
    issuedAt: issuedAt.toISOString(),
    letterhead,
    payer,
    entry: formatEntryInTimezone(sources.process.enteredAt, sources.yardTimezone ?? accrual.timezone ?? BUSINESS_TIMEZONE),
    call: {
      origin: sources.process.originAuthority,
      removalDocumentNumber: sources.process.removalDocumentNumber,
    },
    vehicle: {
      type: sources.process.vehicleTypeName ?? sources.process.vehicleCategory,
      plate: sources.process.vehiclePlate,
      brand: sources.process.vehicleBrand,
      model: sources.process.vehicleModel,
      color: sources.process.vehicleColor,
      chassis: sources.process.vehicleChassis,
      renavam: sources.process.vehicleRenavam,
    },
    billingPeriod: buildReceiptBillingPeriod(receiptLines),
  };
  await unit.settlements.insert({
    id: receipt.settlementId,
    tenantId,
    processId,
    actorUserId,
    clientActionId: parsed.clientActionId,
    requestFingerprint: fingerprint,
    titleId: title.id,
    entryId: entry.id,
    accountId: account.id,
    paymentMethod: parsed.paymentMethod,
    amount: parsed.amount,
    paidAt: parsed.occurredAt,
    receipt,
    lines: receiptLines.map((line) => ({ chargeId: line.chargeId, amount: line.amount })),
    createdBy: actorUserId,
    createdAt: issuedAt,
  });
  if (stoppedAt) await unit.charges.stopDailiesPaidInFull({ tenantId, processId, stoppedAt, recordedAt: issuedAt });
  return { kind: "settlement", replayed: false, receipt };
}

// ── B-LEG-M03-04b (F2b) — funções PURAS da fotografia do recibo v2 ─────────────────────────────────────────────

function resolveReceiptPayer(sources: SettlementReceiptSources, process: SettlementProcessRef): ManualSettlementReceiptPayer {
  if (sources.payer) {
    const snapshot = sources.payer.snapshot;
    const hasDocument = snapshot.documentType !== "NONE" && Boolean(snapshot.documentKey);
    return {
      role: sources.payer.role,
      name: snapshot.displayName,
      documentType: hasDocument ? snapshot.documentType : null,
      document: hasDocument ? snapshot.documentKey ?? null : null,
    };
  }
  return {
    role: null,
    name: process.ownerName ?? process.driverName ?? process.vehiclePlate ?? UNIDENTIFIED_PAYER,
    documentType: null,
    document: null,
  };
}

// Entrada EFETIVA (entered_at, nunca declared_entered_at) no fuso do pátio: data AAAA-MM-DD e hora HH:MM.
function formatEntryInTimezone(enteredAt: Date | null, timezone: string): ManualSettlementReceiptV2["entry"] {
  if (!enteredAt) {
    return { date: null, time: null, timezone };
  }
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(enteredAt);
  // Mapa parte → valor (sem despacho por `type`: o censo do 07c trata `x.type ===` como ponto de despacho).
  const byPart = new Map<string, string>(parts.map((item) => [item.type, item.value]));
  const part = (name: Intl.DateTimeFormatPartTypes) => byPart.get(name) ?? "";
  return { date: `${part("year")}-${part("month")}-${part("day")}`, time: `${part("hour")}:${part("minute")}`, timezone };
}

// Período de cobrança: do menor ao maior ref_date das linhas QUITADAS neste ato (sem relógio, sem catálogo).
function buildReceiptBillingPeriod(lines: readonly ManualSettlementReceiptLineV2[]): ManualSettlementReceiptV2["billingPeriod"] {
  const dates = lines.map((line) => line.refDate).filter((date): date is string => Boolean(date)).sort();
  return { start: dates[0] ?? null, end: dates[dates.length - 1] ?? null };
}

// Limite congelado: DAILY usa o limite do regime do processo (regime_daily_quantity_cap); item de catálogo usa
// o quantity_cap do catálogo; nulo quando não se aplica.
function receiptQuantityCap(charge: ProcessCharge, accrual: AccrualContext, sources: SettlementReceiptSources): string | null {
  if (charge.kind === "DAILY") {
    return accrual.dailyItemCap === undefined || accrual.dailyItemCap === null ? null : String(accrual.dailyItemCap);
  }
  if (charge.serviceCatalogId) {
    return sources.catalogQuantityCaps[charge.serviceCatalogId] ?? null;
  }
  return null;
}

// Timbre de UMA filial (a do pátio do processo). Sem filial ⇒ tudo nulo e o ato segue. O logo só é congelado se
// o anexo for marcado como retido NESTA transação; senão o recibo sai sem logo.
async function freezeReceiptLetterhead(
  unit: SettlementUnitContext,
  tenantId: string,
  sources: SettlementReceiptSources,
): Promise<ManualSettlementReceiptV2["letterhead"]> {
  const branch = sources.branch;
  if (!branch) {
    return {
      branchId: null,
      logoAttachmentId: null,
      legalName: null,
      street: null,
      number: null,
      district: null,
      city: null,
      state: null,
      phone: null,
      email: null,
      cnpj: null,
    };
  }
  const retained = branch.logoAttachmentId ? await unit.retainReceiptLogo(tenantId, branch.logoAttachmentId) : false;
  return { ...branch, logoAttachmentId: retained ? branch.logoAttachmentId : null };
}


// ── runtime (env-gate memory×prisma), espelha impound/jurisdiction ──────────────────────────────────────────
const memoryRepository = new InMemoryChargeRepository(getMemoryImpoundRepositoryForTests());
let defaultChargeServicePromise: Promise<ChargeService> | undefined;

export function createMemoryChargeService(): ChargeService {
  const catalog = getMemoryServiceCatalogRepositoryForTests();
  return new ChargeService(memoryRepository, createMemoryResolveTariff(), catalogTermsResolver(catalog), catalog);
}

// Testes InMemory injetam um resolveTariff STUB (determinismo + fail-closed) sobre o MESMO repo de memória.
export function createChargeServiceWithResolver(resolveTariff: TariffResolver): ChargeService {
  const catalog = getMemoryServiceCatalogRepositoryForTests();
  return new ChargeService(memoryRepository, resolveTariff, catalogTermsResolver(catalog), catalog);
}

export function createChargeServiceWithRemovalRunner(
  resolveTariff: TariffResolver,
  removalUnit: RemovalUnitRunner,
): ChargeService {
  const catalog = getMemoryServiceCatalogRepositoryForTests();
  return new ChargeService(
    memoryRepository,
    resolveTariff,
    catalogTermsResolver(catalog),
    catalog,
    createDefaultSettlementUnitRunner,
    createDefaultSettlementAccountReader,
    async () => removalUnit,
  );
}

// B-LEG-M03-03b — franquia e teto do item, lidos pela porta que JÁ EXISTE (ServiceCatalogRepository.findById,
// escopada pela organização do ator). Serviço inexistente/de outra organização → undefined (o chamador falha fechado).
function catalogTermsResolver(repository: Pick<ServiceCatalogRepository, "findById">): ServiceCatalogMetaResolver {
  return async ({ tenantId, serviceCatalogId }) => {
    const service = await repository.findById(tenantId, serviceCatalogId);
    if (!service || !service.isActive || service.status !== "active") return undefined;
    return { freeAllowance: service.freeAllowance ?? null, quantityCap: service.quantityCap ?? null };
  };
}

function canonicalClientValue(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string") return value.trim();
  return JSON.stringify(value) ?? String(value);
}

function validateRequestedEntryShape(itemCount: number, exemptionReason: string | undefined): void {
  if (itemCount === 0 && !exemptionReason) {
    throw new ChargeError(422, "CHARGE_INVALID", "no_charge_items", "Entry composition requires items or an exemption.");
  }
  if (itemCount > 0 && exemptionReason) {
    throw new ChargeError(422, "CHARGE_INVALID", "exemption_with_items", "Entry composition cannot combine items and an exemption.");
  }
  if (exemptionReason && exemptionReason.length < 5) {
    throw new ChargeError(422, "CHARGE_INVALID", "invalid_exemption_reason", "Exemption reason must contain 5 to 500 characters.");
  }
}

const NO_CATALOG_TERMS: ServiceCatalogMetaResolver = async () => undefined;

export function getMemoryChargeRepositoryForTests(): InMemoryChargeRepository {
  return memoryRepository;
}

export async function createDefaultChargeService(): Promise<ChargeService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryChargeService();
  }
  defaultChargeServicePromise ??= createPrismaChargeService();
  return defaultChargeServicePromise;
}

export function resetChargeRuntimeForTests(): void {
  memoryRepository.reset();
  getMemoryManualSettlementStoreForTests().reset();
  getMemorySettlementReversalStoreForTests().reset();
  defaultChargeServicePromise = undefined;
}

export async function createDefaultEntryChargeOptionPorts(): Promise<EntryChargeOptionPorts> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return {
      getProcess: defaultChargeProcessReader,
      repository: memoryRepository,
      catalog: getMemoryServiceCatalogRepositoryForTests(),
      resolveCatalogMeta: catalogTermsResolver(getMemoryServiceCatalogRepositoryForTests()),
      resolveTariff: createMemoryResolveTariff(),
    };
  }
  const { createPrismaChargeRepository } = await import("./charge-prisma.repository.js");
  const { createPrismaServiceCatalogRepository } = await import("../service-catalog/service-catalog-prisma.repository.js");
  const { createResolveTariff } = await import("../tariffs/tariff-resolution.js");
  const catalog = await createPrismaServiceCatalogRepository();
  return {
    getProcess: defaultChargeProcessReader,
    repository: await createPrismaChargeRepository(),
    catalog,
    resolveCatalogMeta: catalogTermsResolver(catalog),
    resolveTariff: await createResolveTariff(),
  };
}

async function createPrismaChargeService(): Promise<ChargeService> {
  const { createPrismaChargeRepository } = await import("./charge-prisma.repository.js");
  const { createResolveTariff } = await import("../tariffs/tariff-resolution.js");
  const { createPrismaServiceCatalogRepository } = await import("../service-catalog/service-catalog-prisma.repository.js");
  const catalog = await createPrismaServiceCatalogRepository();
  return new ChargeService(
    await createPrismaChargeRepository(),
    await createResolveTariff(),
    catalogTermsResolver(catalog),
    catalog,
  );
}

async function createDefaultRemovalUnitRunner(): Promise<RemovalUnitRunner> {
  if (env.CORE_SAAS_PERSISTENCE === "prisma") {
    const { createPrismaRemovalUnitRunner } = await import("./charge-prisma.repository.js");
    return createPrismaRemovalUnitRunner();
  }
  const tariffRepo = getMemoryTariffRepositoryForTests();
  const priceRepo = getMemoryPriceTableRepositoryForTests();
  return new InMemoryRemovalUnitRunner({
    charges: memoryRepository,
    // O runtime de memória não inventa a associação jurídica que não está no DTO do catálogo.
    resolveCatalog: async () => null,
    tariffRepo,
    scopedResolver: (input) => resolvePublishedPriceTableIdsScoped(priceRepo, input),
    recordTieBreak: async () => undefined,
  });
}

// B-LEG-M03-04a — defaults do ato de quitação (env-gate memory×prisma, mesmo idioma dos resolvers acima).
// Memória: unidade financeira dublê + ledger singleton + depósito de memória. Prisma: TUDO ligado à mesma
// transação RLS (charge-prisma.repository.ts). Function declaration (hoisted) — o default do construtor refere-a.
async function createDefaultSettlementUnitRunner(postDailies: DailyPoster): Promise<SettlementUnitRunner> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    // B-LEI-RETIRADA-QUITADO — repositório de leilão de memória ligado à unidade (import dinâmico: evita ciclo).
    const { getMemoryAuctionRepositoryForTests } = await import("../auction/auction.service.js");
    return createMemorySettlementUnitRunner(
      memoryRepository,
      getMemoryImpoundRepositoryForTests(),
      postDailies,
      getMemoryManualSettlementStoreForTests(),
      getMemoryYardRepositoryForTests(),
      getMemorySettlementReversalStoreForTests(),
      getMemoryAuctionRepositoryForTests(),
    );
  }
  const { createPrismaSettlementUnitRunner } = await import("./charge-prisma.repository.js");
  return createPrismaSettlementUnitRunner();
}

// Leitor de contas do FAST-FAIL de pool — os MESMOS singletons/leitores do módulo financeiro nos dois modos
// (invalid_account_reference / account_inactive com a mesma precedência pública do payTitle).
async function createDefaultSettlementAccountReader(): Promise<AccountReader> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    const { getMemoryFinancialAccountRepositoryForTests } = await import("../financial-accounts/financial-account.service.js");
    const repository = getMemoryFinancialAccountRepositoryForTests();
    return {
      async findAccount(tenantId, accountId) {
        const account = await repository.findById(tenantId, accountId);
        if (!account) return undefined;
        return { id: account.id, name: account.name, currency: account.currency, isActive: account.isActive, openingBalance: account.openingBalance };
      },
    };
  }
  const { createPrismaAccountReader } = await import("../financial-entries/financial-entry-prisma.repository.js");
  return createPrismaAccountReader();
}

// A colisão no índice da chave sem detentor visível é recusa de chave (409), nunca 500. O detentor é procurado depois.
function rethrowKeyCollision(error: unknown): never {
  if (typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002") throw clientActionConflictError();
  throw error;
}
