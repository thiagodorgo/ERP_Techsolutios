import { createLogger } from "../../infra/logging/logger.js";

import { env } from "../../config/env.js";
import { getMemoryImpoundRepositoryForTests } from "../impound/impound.service.js";
import { createDefaultImpoundService } from "../impound/impound.service.js";
import type { ServiceCatalogRepository } from "../service-catalog/service-catalog.repository.js";
import { withChargeCatalogNames } from "./charge.names.js";
import { getMemoryServiceCatalogRepositoryForTests } from "../service-catalog/service-catalog.service.js";
import { createMemoryResolveTariff, type TariffResolver } from "../tariffs/tariff-resolution.js";
import type { EntryChargeOptionPorts } from "./charge.entry-options.js";
import { buildAccrualParams, computeDuePeriods, localWallClock, summarizeAccrual, type DuePeriod } from "./charge.accrual.js";
import { dailyNetCents, dailyUncoveredPeriodSeqs, InMemoryChargeRepository, type ChargeRepository } from "./charge.repository.js";
import {
  ChargeError,
  type AccrualContext,
  type AccrueProcessResult,
  type ChargeActorContext,
  type ChargeKind,
  type ChargeStatement,
  type ChargeStatementCap,
  type EstornoInstruction,
  type ProcessCharge,
  type ReleaseChargeState,
  type ServiceCatalogMetaResolver,
  type SettleResult,
} from "./charge.types.js";
import {
  moneyToCents,
  multiplyMoney,
  optionalString,
  parseCurrency,
  parseInformedQuantity,
  parseManualChargeKind,
  parseMoney,
  parseOptionalDateOnly,
  parseOptionalUuid,
  parseRequiredUuid,
  toMoneyString,
} from "./charge.validators.js";

type RawRecord = Record<string, unknown>;

const CANDIDATE_PAGE = 500;
// C4 — observabilidade do fail-closed POR PROCESSO (sem PII: só tenantId/processId/reason). O error_count no
// DailyAccrualRun conta; o log warn torna a diária bloqueada RASTREÁVEL na operação.
const logger = createLogger();

export type TenantAccrualScanResult = {
  readonly runId: string;
  readonly processed: number;
  readonly accrued: number;
  readonly errors: number;
};

export class ChargeService {
  constructor(
    private readonly repository: ChargeRepository,
    private readonly resolveTariff: TariffResolver,
    // B-LEG-M03-03b: termos do catálogo (franquia e teto) por porta de LEITURA do service-catalog. Sem composição,
    // falha FECHADO (o lançamento com item responde no_current_tariff; nunca aplica "sem franquia/sem teto" em silêncio).
    private readonly resolveCatalogMeta: ServiceCatalogMetaResolver = NO_CATALOG_TERMS,
    private readonly catalogForNames?: Pick<ServiceCatalogRepository, "findById">,
  ) {}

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
      branchId: ctx.branchId,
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
    const charges = await this.repository.listCharges({ tenantId: actor.tenantId, processId: normalizedId });
    return this.catalogForNames ? withChargeCatalogNames(actor.tenantId, charges, this.catalogForNames) : charges;
  }

  // POST /impound-processes/:id/charges — REMOVAL/ADDITIONAL/ADJUSTMENT manual (charging:create). DAILY é privativa
  // do motor. ADJUSTMENT (RN-DIA-05) exige o encargo corrigido + carrega delta COM SINAL (append-only, nunca UPDATE).
  async createManual(actor: ChargeActorContext, processId: string, body: RawRecord): Promise<ProcessCharge> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    const kind = parseManualChargeKind(body.kind);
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
    return this.repository.createManualCharge({
      tenantId: actor.tenantId,
      processId: normalizedId,
      kind,
      description: optionalString(body.description),
      quantity,
      unitAmount,
      totalAmount,
      currency: parseCurrency(body.currency),
      refDate: parseOptionalDateOnly(body.ref_date ?? body.refDate, "refDate"),
      adjustmentOfChargeId,
      actorId: actor.userId,
      occurredAt: new Date(),
    });
  }

  // B-LEG-M03-03b — POST …/charges COM serviceCatalogId: o servidor resolve a tarifa vigente na ENTRADA do processo
  // (R-3), a modalidade e os termos do catálogo (franquia e teto); o repositório lê a base do teto SOB a trava e
  // aplica R-1 a R-3 (applyItemTerms). Nunca cobra zero em silêncio: sem tarifa → 422 no_current_tariff; tarifa sem
  // modalidade → 422 billing_mode_unset. A diária é privativa do motor (422 daily_is_engine_only). O unitário só vem
  // do corpo na modalidade AMOUNT (Por Valor, quantidade 1); fora dela → 422 unit_amount_not_allowed.
  async createWithItem(actor: ChargeActorContext, processId: string, body: RawRecord): Promise<ProcessCharge> {
    const normalizedId = parseRequiredUuid(processId, "processId");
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
      branchId: ctx.branchId,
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
    });
  }

  // GET /impound-processes/:id/charges/statement — a MEMÓRIA DE CÁLCULO (RN-DIA-06): linhas discriminadas +
  // subtotais por kind + status do teto + projeção até asOf. A guia PDF (client-side) é PR-08; aqui só a base fiel.
  // B-LEG-M03-03b: R-8 (pago e saldo do servidor) sempre; R-9 (simulação) só com asOfDate ("YYYY-MM-DD", já
  // validado no formato pelo controller): recusa data anterior a hoje NA DATA LOCAL DO PÁTIO; o instante simulado é
  // a data pedida na HORA LOCAL atual; processo congelado usa min(pedido, frozen_at). A simulação não grava nada.
  async getStatement(actor: ChargeActorContext, processId: string, now: Date = new Date(), asOfDate?: string): Promise<ChargeStatement> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    const ctx = await this.repository.loadAccrualContext(actor.tenantId, normalizedId);
    if (!ctx) {
      throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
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
    const lines = await this.repository.listCharges({ tenantId: actor.tenantId, processId: normalizedId });
    const currency = lines[0]?.currency ?? "BRL";

    // R-8 — pago e saldo no servidor. O ADJUSTMENT dobra no líquido da linha que aponta (dailyNetCents); a linha
    // de subtotal do tipo ADJUSTMENT traz paid/balance zero para o ajuste não contar duas vezes.
    const subtotals = (["REMOVAL", "DAILY", "ADDITIONAL", "ADJUSTMENT"] as const)
      .filter((kind) => lines.some((line) => line.kind === kind))
      .map((kind) => {
        const ofKind = lines.filter((line) => line.kind === kind);
        const exigible = kind === "ADJUSTMENT" ? [] : ofKind;
        const paidCents = exigible.filter((line) => line.settledAt).reduce((acc, line) => acc + dailyNetCents(line.id, lines), 0);
        const balanceCents = exigible.filter((line) => !line.settledAt).reduce((acc, line) => acc + dailyNetCents(line.id, lines), 0);
        return { kind, total: sumMoney(ofKind.map((line) => line.totalAmount)), paid: centsToMoneyString(paidCents), balance: centsToMoneyString(balanceCents) };
      });
    const total = sumMoney(lines.map((line) => line.totalAmount));
    const paidCents = lines
      .filter((line) => line.kind !== "ADJUSTMENT" && line.settledAt)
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
      const persistedDailies = lines.filter((line) => line.kind === "DAILY").length;
      overAccruedDailies = Math.max(0, persistedDailies - summary.nAccrue);
      if (requested) {
        projection = await this.projectDailies(actor.tenantId, ctx, lines, params, balanceCents);
      }
    } else if (requested) {
      // Processo que ainda não entrou no pátio não acumula diária: a simulação é vazia (nada bloqueado).
      projection = { lines: [], total: "0.00", balance: centsToMoneyString(balanceCents) };
    }
    return {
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
      branchId: ctx.branchId,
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

  // POST /impound-processes/:id/charges/settle — QUITAÇÃO manual (charging:settle, D-Ω5P-07). Registra o
  // pagamento SEM PSP: reconcilia (estorna as DAILYs sobre-acumuladas — F1), carimba settled_* nas exigíveis
  // (NUNCA amount) e emite 1 SETTLEMENT na cadeia. Idempotente (re-run sem pendência = no-op).
  async settle(actor: ChargeActorContext, processId: string, body: RawRecord): Promise<SettleResult> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    const note = optionalString(body.note ?? body.settlement_note ?? body.settlementNote);
    const state = await this.getReleaseChargeState(actor.tenantId, normalizedId);
    if (!state) {
      throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const lines = await this.repository.listCharges({ tenantId: actor.tenantId, processId: normalizedId });
    const byId = new Map(lines.map((line) => [line.id, line]));
    // Reconcilia EXATAMENTE as DAILYs sobre-acumuladas (M1: o repo posta o RESÍDUO que zera o líquido, computado
    // sob lock; aqui só indicamos QUAIS DAILY + a moeda). Σ ledger = teto é garantido pelo líquido-zero, não pela
    // magnitude da DAILY.
    const estornos: EstornoInstruction[] = state.overAccruedDailyIds
      .map((id) => byId.get(id))
      .filter((charge): charge is ProcessCharge => charge !== undefined)
      .map((charge) => ({ dailyChargeId: charge.id, currency: charge.currency }));
    return this.repository.settleProcess({
      tenantId: actor.tenantId,
      processId: normalizedId,
      estornos,
      note,
      actorId: actor.userId,
      occurredAt: new Date(),
    });
  }

  // Estado do ledger para o GATE DE LIBERAÇÃO (I5) — consumido pelo release.service. Computa débitos quitados,
  // reconciliação (estorno das sobre-acumuladas), total quitado, e os sinais do freeze-retroactive (salto A).
  async getReleaseChargeState(tenantId: string, processId: string, now: Date = new Date()): Promise<ReleaseChargeState | undefined> {
    const ctx = await this.repository.loadAccrualContext(tenantId, processId);
    if (!ctx) return undefined;
    const lines = await this.repository.listCharges({ tenantId, processId });
    const exigible = lines.filter((line) => line.kind !== "ADJUSTMENT");
    const debtsSettled = exigible.every((line) => line.settledAt !== undefined);
    const exigibleCount = exigible.length;
    const dailies = lines.filter((line) => line.kind === "DAILY").sort((left, right) => (left.periodSeq ?? 0) - (right.periodSeq ?? 0));
    const persistedDailyCount = dailies.length;
    let overAccruedDailyIds: string[] = [];
    let nDueNow = 0;
    let nAccrueAtFreezeValue = 0;
    if (ctx.enteredAt) {
      // freeze-retroactive (salto A): nDue (uncapped, time-based) AT now. Se < persistedDailyCount, congelar em now
      // estranharia DAILYs já acumuladas (period termina depois de now) — MODEL-CORRECT p/ ROLLING e CALENDAR.
      nDueNow = summarizeAccrual(buildAccrualParams(ctx, now)).nDue;
      // over-accrual (reconciliação): DAILYs além do teto AT asOf=min(now, frozen_at). frozen ⇒ estável.
      const freezeAsOf = ctx.frozenAt ? new Date(Math.min(now.getTime(), ctx.frozenAt.getTime())) : now;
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

  // Ω5P PR-16 — READ-PORT do owner-portal (BFF público). RESUMO MINIMIZADO §2.8: só o TOTAL DEVIDO (memória
  // resumida), NUNCA linhas itemizadas/tarifa/placa (débitos itemizados = PR-17). Total devido = Σ do LÍQUIDO das
  // linhas EXIGÍVEIS (REMOVAL/DAILY/ADDITIONAL) AINDA NÃO quitadas (settled_at NULL), cada uma somada aos seus
  // ADJUSTMENTs (dailyNetCents é genérico p/ qualquer encargo). Tudo quitado → 0,00. Centavo EXATO (sem float).
  async getPublicSummary(tenantId: string, processId: string): Promise<{ totalDueCents: number; currency: string }> {
    const lines = await this.repository.listCharges({ tenantId, processId });
    const currency = lines.find((line) => line.kind !== "ADJUSTMENT")?.currency ?? lines[0]?.currency ?? "BRL";
    return { totalDueCents: publicDueCents(lines), currency };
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
  }> {
    const lines = await this.repository.listCharges({ tenantId, processId });
    const currency = lines.find((line) => line.kind !== "ADJUSTMENT")?.currency ?? lines[0]?.currency ?? "BRL";
    const kinds: ReadonlyArray<Exclude<ChargeKind, "ADJUSTMENT">> = ["REMOVAL", "DAILY", "ADDITIONAL"];
    const items: Array<{ kind: Exclude<ChargeKind, "ADJUSTMENT">; subtotalCents: number; count: number }> = [];
    for (const kind of kinds) {
      const dueLines = lines.filter((line) => line.kind === kind && !line.settledAt);
      if (dueLines.length === 0) continue;
      // Subtotal = LÍQUIDO REAL do kind (net COM sinal — cada linha somada aos ADJUSTMENTs que a apontam). NÃO
      // clampamos por-kind: o total é a autoridade; deixar o líquido negativo de um over-crédito insider VISÍVEL como
      // crédito é honesto e faz Σ subtotais == total (quando o global ≥ 0), sem mentir na tela do cidadão.
      const subtotalCents = dueLines.reduce((acc, line) => acc + dailyNetCents(line.id, lines), 0);
      items.push({ kind, subtotalCents, count: dueLines.length });
    }
    // TOTAL DEVIDO byte-idêntico ao da CONSULTA (getPublicSummary): MESMO clamp GLOBAL — max(0, Σ líquido de TODAS as
    // exigíveis). REUSA getPublicSummary; NUNCA soma subtotais clampados por-kind (com um kind de líquido negativo daria
    // REMOVAL +150,00 · ADDITIONAL −0,20 → 150,00 no dossiê × 149,80 na consulta — MÉDIA-1/R-omega5p-pr17).
    const { totalDueCents } = await this.getPublicSummary(tenantId, processId);
    // capReached: reusa o motor de acumulação (mesma projeção do getStatement) — asOf congelado quando frozen.
    let capReached = false;
    const ctx = await this.repository.loadAccrualContext(tenantId, processId);
    if (ctx?.enteredAt) {
      const asOf = ctx.frozenAt ? new Date(Math.min(now.getTime(), ctx.frozenAt.getTime())) : now;
      capReached = summarizeAccrual(buildAccrualParams(ctx, asOf)).capReached;
    }
    return { currency, items, capReached, totalDueCents };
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
    const cascadeOpenLines = lines.filter((line) => line.kind !== "ADJUSTMENT" && !line.settledAt && !cascadeOverAccrued.has(line.id));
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
    const state = await this.getReleaseChargeState(tenantId, processId, now);
    if (!state) return undefined;
    const lines = await this.repository.listCharges({ tenantId, processId });
    const currency = lines.find((line) => line.kind !== "ADJUSTMENT")?.currency ?? lines[0]?.currency ?? "BRL";
    const overAccrued = new Set(state.overAccruedDailyIds);
    let dueCents = 0;
    for (const line of lines) {
      if (line.kind === "ADJUSTMENT") continue;
      if (line.settledAt) continue;
      if (overAccrued.has(line.id)) continue;
      dueCents += dailyNetCents(line.id, lines);
    }
    const overAccruedUnreconciled = state.overAccruedDailyIds.some((id) => dailyNetCents(id, lines) !== 0);
    return { dueCents: Math.max(0, dueCents), overAccruedUnreconciled, currency };
  }

  // B-LEG-M01-03 (conserto SEG-7-12-01 + A-01) — reconciliação das diárias quando a data de entrada é corrigida.
  // - Entrada para MAIS TARDE: estorna (append-only, ADJUSTMENT negativo) as DAILYs cujo ref_date cai ANTES da
  //   nova data de entrada (idempotente por valor: dailyNetCents == 0 ⇒ skip).
  // - Entrada para MAIS CEDO: acumula as diárias faltantes do novo início do horizonte pela COBERTURA líquida por
  //   refDate. Nenhum period_seq persistido é renumerado: a cadeia de custódia antiga não é reescrita.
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
        description: "Estorno de diária sobre-acumulada (correção da data de entrada)",
        actorId,
        occurredAt: now,
      });
    }
    if (previousEnteredAt !== undefined && previousEnteredAt.getTime() > ctx.enteredAt.getTime()) {
      reconciled += await this.accrueEarlierDailies(tenantId, processId, ctx, previousEnteredAt, actorId, now);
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
        branchId: ctx.branchId,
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
  async accrueProcess(tenantId: string, processId: string, now: Date, actorId?: string): Promise<AccrueProcessResult> {
    const ctx = await this.repository.loadAccrualContext(tenantId, processId);
    if (!ctx || !ctx.enteredAt) return { examined: false, accrued: 0, errors: 0 };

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
        logger.warn({ tenantId, processId, periodSeq: period.periodSeq, reason: "no_daily_service_catalog" }, "charging.accrue-daily: fail-closed (sem serviço-diária); diária NÃO acumulada");
        break;
      }
      const tariff = await this.resolveTariff({
        tenantId,
        serviceCatalogId: ctx.dailyServiceCatalogId,
        scope: ctx.scope,
        branchId: ctx.branchId,
        vehicleCategory: ctx.vehicleCategory,
        // Decisão do dono: o processo conserva a tarifa vigente na entrada; mudança futura não reprecifica
        // automaticamente o veículo que já está no pátio.
        date: ctx.enteredAt,
      });
      // FAIL-CLOSED: sem tarifa vigente na refDate ⇒ NÃO cobra 0; PARA e sinaliza (catch-up quando publicada).
      if (!tariff) {
        errors += 1;
        logger.warn({ tenantId, processId, periodSeq: period.periodSeq, refDate: period.refDate, reason: "no_tariff_for_ref_date" }, "charging.accrue-daily: fail-closed (sem tarifa vigente na data); diária NÃO acumulada");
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
        if (error instanceof ChargeError && error.reason === "daily_not_due_under_lock") {
          errors += 1;
          logger.warn({ tenantId, processId, periodSeq: period.periodSeq, reason: "daily_not_due_under_lock" }, "charging.accrue-daily: recusada sob a trava (período de leilão aberto); para o laço");
          break;
        }
        throw error;
      }
    }
    return { examined: true, accrued, errors };
  }

  // Varredura de UM tenant (o sweep chama por tenant). Abre DailyAccrualRun(running) → acumula por candidato
  // (try/catch POR candidato isola o raio de dano — F-4) → fecha (completed/failed + counts).
  async accrueTenantScan(tenantId: string, now: Date = new Date()): Promise<TenantAccrualScanResult> {
    const run = await this.repository.startRun({ tenantId, runDate: now.toISOString().slice(0, 10) });
    let processed = 0;
    let accrued = 0;
    let errors = 0;
    try {
      const candidates = await this.repository.listAccrualCandidates(tenantId, CANDIDATE_PAGE);
      for (const processId of candidates) {
        try {
          const result = await this.accrueProcess(tenantId, processId, now);
          if (result.examined) processed += 1;
          accrued += result.accrued;
          errors += result.errors;
        } catch {
          errors += 1; // isola o candidato que lança; o run segue
        }
      }
      await this.repository.finishRun({ tenantId, runId: run.id, status: "completed", processedCount: processed, accruedCount: accrued, errorCount: errors });
    } catch (error) {
      await this.repository.finishRun({ tenantId, runId: run.id, status: "failed", processedCount: processed, accruedCount: accrued, errorCount: errors }).catch(() => undefined);
      throw error;
    }
    return { runId: run.id, processed, accrued, errors };
  }
}

// TOTAL DEVIDO público (getPublicSummary) e o `balance` da memória (R-8): o MESMO cálculo, um só valor de débito.
// Σ do líquido das exigíveis ainda não quitadas (cada uma com os ADJUSTMENTs que a apontam), clamp global em 0.
export function publicDueCents(lines: readonly ProcessCharge[]): number {
  let cents = 0;
  for (const line of lines) {
    if (line.kind === "ADJUSTMENT") continue; // ajustes entram via dailyNetCents da linha que apontam
    if (line.settledAt) continue; // já quitada → não é devida
    cents += dailyNetCents(line.id, lines);
  }
  return Math.max(0, cents);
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

// B-LEG-M03-03b — franquia e teto do item, lidos pela porta que JÁ EXISTE (ServiceCatalogRepository.findById,
// escopada pela organização do ator). Serviço inexistente/de outra organização → undefined (o chamador falha fechado).
function catalogTermsResolver(repository: Pick<ServiceCatalogRepository, "findById">): ServiceCatalogMetaResolver {
  return async ({ tenantId, serviceCatalogId }) => {
    const service = await repository.findById(tenantId, serviceCatalogId);
    if (!service) return undefined;
    return { freeAllowance: service.freeAllowance ?? null, quantityCap: service.quantityCap ?? null };
  };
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
  defaultChargeServicePromise = undefined;
}

export async function createDefaultEntryChargeOptionPorts(): Promise<EntryChargeOptionPorts> {
  const impound = await createDefaultImpoundService();
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return {
      getProcess: (actor, id) => impound.get(actor, id),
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
    getProcess: (actor, id) => impound.get(actor, id),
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
