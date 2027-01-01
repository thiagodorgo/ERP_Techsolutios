import { legacyAccrualFields } from "../charging/charge.repository.js";
import { formatCents } from "./billing/billing.money.js";
import type { FinancialResultEffect, FinancialResultPolicy, FinancialResultRow, FinancialResultScope } from "./report.types.js";
import { env } from "../../config/env.js";
import { deriveBusinessDate } from "../../config/business-time.js";
import { buildCashFlowProjection } from "./report.cash-flow.js";
import { parseCashFlowProjectionFilters, parseFinancialResultFilters } from "./report.validators.js";
import type { CashFlowProjectionFilters, CashFlowProjectionItem, CashFlowProjectionItemsResult, CashFlowProjectionQuery, CashFlowProjectionResult } from "./report.types.js";
import { parseStockCapDays, stockCappedDueCents, stockDays, stockIntegralDueCents } from "../charging/charge.stock.js";
import { centsToMoney } from "../charging/charge.validators.js";
import { resolveActorAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import { maskName } from "../parties/party.dto.js";
import { RlsUserAccessScopeRepository } from "../core-saas/repositories/user-access-scope.repository.js";
import { buildReportExport } from "./report.export.js";
import { ExportJobStore, ImmediateExportExecutor, type ExportExecutor } from "./report.export-jobs.js";
import { InMemoryReportRepository, PrismaReportRepository, type ReportRepository } from "./report.repository.js";
import { FINANCIAL_VIEW_PROFILES, type FinancialReportFilters, type FinancialReportSpec, type RemovalScopeOptions, type ReportActor, type ReportExportFile, type ReportExportFormat, type ReportScopeOptions, type StockAgingBin, type StockAgingTotal, type StockOrder, type StockProcessRow, type StockReportFilters, type StockReportItem, type StockReportResult } from "./report.types.js";
import { ReportError } from "./report.types.js";

export const SYNC_EXPORT_LIMIT = 10_000;
export const EXPORT_PAGE_SIZE = 2_000;
export const JOB_TTL_MS = 15 * 60_000;

type AccessScope = { readonly organizationWide: boolean; readonly branchIds: ReadonlySet<string>; readonly yardIds: ReadonlySet<string>; readonly teamIds: ReadonlySet<string>; readonly authorityIds: ReadonlySet<string> };

/**
 * Sem `parties:read_personal`, o nome da contraparte sai com a máscara do cadastro e a descrição, que é texto livre e pode
 * trazer nome em qualquer grafia, não sai: vai um texto genérico pelo tipo do item, exista ou não descrição gravada.
 */
function withoutPersonalData(item: CashFlowProjectionItem): CashFlowProjectionItem {
  const description = item.source === "title" ? "Título" : item.direction === "in" ? "Recebimento" : "Pagamento";
  return { ...item, partyName: item.partyName === null ? null : maskName(item.partyName), description };
}

function visibleTitle<T extends { readonly partyName: string; readonly description: string | null }>(item: T) {
  return { ...item, partyName: maskName(item.partyName) ?? "", description: "Título" };
}

export class ReportService {
  private readonly jobs: ExportJobStore;
  private readonly executor: ExportExecutor;
  private readonly clock: () => number;
  constructor(
    private readonly repository: ReportRepository,
    private readonly accessScopes?: UserAccessScopeReader,
    jobs?: ExportJobStore,
    executor: ExportExecutor = new ImmediateExportExecutor(),
    clock: () => number = Date.now,
  ) {
    this.jobs = jobs ?? new ExportJobStore(clock);
    this.executor = executor;
    this.clock = clock;
  }

  async listFinancialResult(actor: ReportActor, filters: import("./report.types.js").FinancialResultFilters) {
    if (!actor.tenantId || !(["reports:read", "reports:money:read"] as const).every((key) => actor.permissions.includes(key))) forbidden();
    const parsed = parseFinancialResultFilters({ ...filters });
    const unavailable = (): never => { throw new ReportError(503, "SERVICE_UNAVAILABLE", "financial_result_not_ready", "O Resultado ainda não está disponível. Aguarde a conferência das fontes financeiras."); };
    if (!this.repository.readFinancialResult || !this.accessScopes) return unavailable();
    const scope = await this.scope(actor);
    if (!scope.organizationWide && scope.branchIds.size === 0 && scope.yardIds.size === 0) forbidden();
    if (parsed.branchId && !scope.organizationWide && !scope.branchIds.has(parsed.branchId)) forbidden();
    if (parsed.yardId && !scope.organizationWide && !scope.yardIds.has(parsed.yardId)) forbidden();
    const snapshot = await this.repository.readFinancialResult({
      ...parsed, tenantId: actor.tenantId, organizationWide: scope.organizationWide,
      allowedBranchIds: [...scope.branchIds], allowedYardIds: [...scope.yardIds],
    });
    if (!snapshot.ready) return unavailable();
    const yardIds = new Set(snapshot.yardIds.filter((id) => !parsed.yardId || parsed.yardId === id));
    return buildFinancialResult({ ...parsed, tenantId: actor.tenantId, yardIds,
      ...(scope.organizationWide ? {} : { reach: { branchIds: scope.branchIds, yardIds: scope.yardIds } }),
    }, snapshot.effects, snapshot.policy, snapshot.expectedNetCents);
  }

  async listCashFlowProjection(actor: ReportActor, filters: CashFlowProjectionFilters, now: Date = new Date(this.clock())): Promise<CashFlowProjectionResult> {
    const input = await this.projectionQuery(actor, filters, now);
    return buildCashFlowProjection(input, await this.repository.getCashFlowProjection(input));
  }

  // B-LEG-M04-06 (06a, corte dos itens) — o detalhe que explica a série: MESMOS filtros, MESMA redução de
  // acesso e MESMA data-base (o helper privado comum impede divergência, plano §5.2); só acrescenta a
  // paginação (limit/offset já validados pelo parsePagination). A autoridade continua no ator.
  async listCashFlowProjectionItems(actor: ReportActor, filters: CashFlowProjectionFilters, pagination: { limit: number; offset: number }, now: Date = new Date(this.clock())): Promise<CashFlowProjectionItemsResult> {
    const input = await this.projectionQuery(actor, filters, now);
    const result = await this.repository.listCashFlowProjectionItems({ ...input, limit: pagination.limit, offset: pagination.offset });
    return actor.permissions.includes("parties:read_personal") ? result : { ...result, items: result.items.map(withoutPersonalData) };
  }

  private async projectionQuery(actor: ReportActor, filters: CashFlowProjectionFilters, now: Date): Promise<CashFlowProjectionQuery> {
    const parsed = parseCashFlowProjectionFilters({ ...filters });
    const today = deriveBusinessDate(now);
    if (parsed.from < today) throw new ReportError(422, "projection_from_in_past", "projection_from_in_past", "A data inicial não pode estar no passado.");
    const scope = await this.scope(actor);
    return { ...parsed, tenantId: actor.tenantId, today, organizationWide: scope.organizationWide, allowedBranchIds: [...scope.branchIds], allowedYardIds: [...scope.yardIds] };
  }

  async listFinancialTitles(actor: ReportActor, filters: FinancialReportFilters, pagination: { limit: number; offset: number }) {
    const spec = this.spec(actor, filters, await this.scope(actor));
    const result = await this.repository.listFinancialTitles({ ...spec, spec, ...pagination });
    return actor.permissions.includes("parties:read_personal") ? result : { ...result, items: result.items.map(visibleTitle) };
  }

  // B-LEG-M13-03 F1 — estoque em custódia com dias e saldo devedor. O saldo integral é o MESMO
  // da consulta pública, respeitando o teto do processo e os dias recebidos pelo legado. A outra coluna
  // aplica também capDays (tenant_settings, padrão 180), pela fila lógica; os dias vêm do motor no asOf
  // min(now, frozen_at). No recorte fora_do_estoque os itens vêm sem saldos e o envelope zera (F3).
  // F1b (P-EM1249-01 A): filtros (pátio, placa, dias) e ordenação sobre o conjunto que o repositório JÁ
  // autorizou e carregou (≤ 2 consultas), ANTES da página; totais e agregados (faixas, 30+/90+) são do
  // conjunto FILTRADO inteiro. Nenhum preço é recalculado: reusa charge.stock.ts.
  async listStock(actor: ReportActor, filters: StockReportFilters, pagination: { limit: number; offset: number }, now: Date = new Date()): Promise<StockReportResult> {
    const scope = await this.scope(actor);
    const result = await this.repository.listStock({
      tenantId: actor.tenantId,
      recorte: filters.recorte,
      ...(filters.vehicleTypeId ? { vehicleTypeId: filters.vehicleTypeId } : {}),
      now,
      ...(scope.organizationWide ? {} : { allowedBranchIds: [...scope.branchIds], allowedYardIds: [...scope.yardIds] }),
    });
    const capDays = parseStockCapDays(result.capDaysSetting);
    const outside = filters.recorte === "fora_do_estoque";
    const linesOf = (processId: string) => result.chargesByProcess.get(processId) ?? [];
    const authorized = filterAuthorizedStockRowsByYard(result.processes, filters.yardId);
    const entries = applyStockFilters(authorized.map((row): StockEntry => {
      const lines = outside ? [] : linesOf(row.processId);
      const context = { ...row, ...legacyAccrualFields(row.legacyBasis ?? null, lines, row.timezone), model: row.dailyModel, cap: row.dailyCap };
      return { row, days: stockDays(row, now), integralCents: outside ? 0 : stockIntegralDueCents(lines, context, now), cappedCents: outside ? 0 : stockCappedDueCents(lines, capDays, context, now) };
    }), filters);
    const aggregates = buildStockAggregates(entries, outside, capDays);
    const items = orderStockEntries(entries, filters.order ?? "entered_asc").slice(pagination.offset, pagination.offset + pagination.limit).map((entry): StockReportItem => {
      const { row } = entry;
      const base = { processId: row.processId, plate: row.plate, brand: row.brand, model: row.model, vehicleTypeId: row.vehicleTypeId, vehicleTypeName: row.vehicleTypeName, yardId: row.yardId, yardName: row.yardName, branchId: row.branchId, branchName: row.branchName, enteredAt: row.enteredAt, days: entry.days, hasActiveExclusion: row.hasActiveExclusion };
      if (outside) return base;
      return { ...base, integralDue: centsToMoney(entry.integralCents), cappedDue: centsToMoney(entry.cappedCents) };
    });
    return {
      items,
      total: outside ? 0 : entries.length,
      totalIntegral: aggregates.totalIntegral,
      totalCapped: aggregates.totalCapped,
      limit: pagination.limit,
      offset: pagination.offset,
      currency: result.currency,
      capDays: aggregates.capDays,
      aging: aggregates.aging,
      over30: aggregates.over30,
      over90: aggregates.over90,
    };
  }

  recordReleaseQueueExport(actor: ReportActor, format: ReportExportFormat | "print", rowCount: number): Promise<void> {
    return this.repository.recordExport(actor.tenantId, actor.userId, {
      report: "release_queue", format, record_count: rowCount,
    });
  }

  recordProcessSheetExport(actor: ReportActor, format: ReportExportFormat, rowCount: number): Promise<void> {
    return this.repository.recordExport(actor.tenantId, actor.userId, {
      report: "process_sheet", format, record_count: rowCount,
    });
  }

  async listScopes(actor: ReportActor): Promise<ReportScopeOptions | RemovalScopeOptions> {
    const scope = await this.scope(actor);
    const options = await this.repository.listScopes(actor.tenantId, { organizationWide: scope.organizationWide, branchIds: [...scope.branchIds], yardIds: [...scope.yardIds], authorityIds: [...scope.authorityIds] });
    if (actor.permissions.includes("reports:read")) return options;
    // Sem `reports:read` saem só as três listas das remoções: nem setores, pátios e delegacias, nem o alcance da pessoa.
    return { uops: options.uops, vehicleTypes: options.vehicleTypes, origins: options.origins };
  }

  async requestExport(actor: ReportActor, filters: FinancialReportFilters, format: ReportExportFormat): Promise<{ status: 200; file: ReportExportFile } | { status: 202; jobId: string }> {
    const scope = await this.scope(actor);
    const spec = this.spec(actor, filters, scope);
    const count = await this.repository.listFinancialTitles({ ...spec, spec, limit: 1, offset: 0 });
    if (count.total <= SYNC_EXPORT_LIMIT) {
      const file = await this.generate(actor, spec, format);
      return { status: 200, file };
    }
    const jobId = this.jobs.enqueue(actor.tenantId, actor.userId, "financial_titles", financialScopeKey(scope, actor));
    this.executor.schedule(() => this.finishJob(jobId, actor, spec, format));
    return { status: 202, jobId };
  }

  async getExport(actor: ReportActor, jobId: string): Promise<{ status: 202; jobId: string } | { status: 200; file: ReportExportFile }> {
    const job = this.jobs.get(jobId, actor, "financial_titles");
    if (!job || job.scopeKey !== financialScopeKey(await this.scope(actor), actor)) {
      throw new ReportError(404, "REPORT_EXPORT_NOT_FOUND", "export_not_found", "A exportação não foi encontrada.");
    }
    if (job.status === "failed") throw new ReportError(503, "REPORT_EXPORT_UNAVAILABLE", "export_failed", "Não foi possível gerar a exportação.");
    return job.status === "ready" && job.file ? { status: 200, file: job.file } : { status: 202, jobId };
  }

  private async finishJob(jobId: string, actor: ReportActor, spec: FinancialReportSpec, format: ReportExportFormat): Promise<void> {
    try {
      const file = await this.generate(actor, spec, format);
      this.jobs.markReady(jobId, file);
    } catch {
      this.jobs.markFailed(jobId);
    }
  }

  private async generate(actor: ReportActor, spec: FinancialReportSpec, format: ReportExportFormat): Promise<ReportExportFile> {
    const { items, pendingReviewCount } = await this.repository.readFinancialExport(spec, EXPORT_PAGE_SIZE);
    const file = buildReportExport(format, spec, actor.permissions.includes("parties:read_personal") ? items : items.map(visibleTitle), pendingReviewCount);
    const metadata = { report: "financial_titles", view: spec.view, date_type: spec.dateType, from: spec.from?.toISOString() ?? null, to_exclusive: spec.toExclusive?.toISOString() ?? null, branch_id: spec.branchId ?? null, yard_id: spec.yardId ?? null, uop_id: spec.teamId ?? null, authority_id: spec.authorityId ?? null, format, record_count: file.rowCount };
    await this.repository.recordExport(actor.tenantId, actor.userId, metadata); // AUDIT_BEFORE_READY
    return file;
  }

  private spec(actor: ReportActor, filters: FinancialReportFilters, scope: AccessScope): FinancialReportSpec {
    if (filters.branchId && !scope.organizationWide && !scope.branchIds.has(filters.branchId)) forbidden();
    if (filters.yardId && !scope.organizationWide && !scope.yardIds.has(filters.yardId)) forbidden();
    // UOP é um filtro de processo; só estreita o alcance financeiro preservado no spec.
    if (filters.authorityId && !scope.organizationWide && !scope.authorityIds.has(filters.authorityId)) forbidden();
    return buildFinancialReportSpec(actor, filters, scope, this.clock);
  }

  private scope(actor: ReportActor) {
    if (!this.accessScopes) return Promise.resolve({ organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() });
    return resolveActorAccessScope(this.accessScopes, actor);
  }
}

function financialScopeKey(scope: AccessScope, actor: ReportActor): string {
  return JSON.stringify([actor.permissions.includes("parties:read_personal"), financialAccessKey(scope)]);
}

function financialAccessKey(scope: AccessScope): string {
  if (scope.organizationWide) return "organization";
  return JSON.stringify({
    branchIds: [...scope.branchIds].sort(),
    yardIds: [...scope.yardIds].sort(),
    teamIds: [...scope.teamIds].sort(),
    authorityIds: [...scope.authorityIds].sort(),
  });
}

export function buildFinancialReportSpec(actor: ReportActor, filters: FinancialReportFilters, scope: AccessScope, clock: () => number = Date.now): FinancialReportSpec {
  return Object.freeze({
    tenantId: actor.tenantId,
    generatedAt: new Date(clock()),
    ...filters,
    searchDocumentOnly: !actor.permissions.includes("parties:read_personal"),
    profile: FINANCIAL_VIEW_PROFILES[filters.view],
    ...(scope.organizationWide ? {} : {
      allowedBranchIds: [...scope.branchIds],
      allowedYardIds: [...scope.yardIds],
      allowedTeamIds: [...scope.teamIds],
      allowedAuthorityIds: [...scope.authorityIds], // FINANCIAL_AUTHORITY_SCOPE
    }),
  });
}

const memoryRepository = new InMemoryReportRepository(); let defaultServicePromise: Promise<ReportService> | undefined;
export function createMemoryReportService(): ReportService { return new ReportService(memoryRepository); }
export function getMemoryReportRepositoryForTests(): InMemoryReportRepository { return memoryRepository; }
export function resetReportRuntimeForTests(): void { memoryRepository.reset(); defaultServicePromise = undefined; }
export async function createDefaultReportService(): Promise<ReportService> {
  defaultServicePromise ??= env.CORE_SAAS_PERSISTENCE !== "prisma"
    ? Promise.resolve(createMemoryReportService())
    : (async () => { const { prisma } = await import("../../database/prisma.js"); return new ReportService(new PrismaReportRepository(prisma), new RlsUserAccessScopeRepository(prisma)); })();
  return defaultServicePromise;
}

function forbidden(): never { throw new ReportError(403, "FORBIDDEN", "scope_forbidden", "Acesso não permitido."); }

// ---------------------------------------------------------------------------
// B-LEG-M13-03 F1b — filtros, agregados e ordenação do estoque (puros, sobre o conjunto já carregado).
// ---------------------------------------------------------------------------
export type StockEntry = { readonly row: StockProcessRow; readonly days: number; readonly integralCents: number; readonly cappedCents: number };

// Faixas FIXAS da maquete aprovada (estoque-custodia-m13-03: 1–7 · 8–30 · 31–90 · 91–180 · 181–365 · 366+).
// A primeira faixa começa em 0 para que a soma das faixas feche com o conjunto (veículo com 0 dia não some).
const STOCK_AGING_BINS: readonly { readonly key: string; readonly minDays: number; readonly maxDays: number | null }[] = [
  { key: "1-7", minDays: 0, maxDays: 7 },
  { key: "8-30", minDays: 8, maxDays: 30 },
  { key: "31-90", minDays: 31, maxDays: 90 },
  { key: "91-180", minDays: 91, maxDays: 180 },
  { key: "181-365", minDays: 181, maxDays: 365 },
  { key: "366+", minDays: 366, maxDays: null },
];
const STOCK_OVER_30 = 30;
const STOCK_OVER_90 = 90;

// Já pós-escopo: opera SÓ sobre as linhas que o repositório autorizou (filial OU pátio). Pátio alheio,
// inexistente ou de outra organização não casa nenhuma linha ⇒ conjunto vazio, indistinguível — nunca
// consulta pátio para decidir 403/404.
export function filterAuthorizedStockRowsByYard(rows: readonly StockProcessRow[], yardId: string | undefined): readonly StockProcessRow[] {
  return yardId === undefined ? rows : rows.filter((row) => row.yardId === yardId);
}

export function applyStockFilters(entries: readonly StockEntry[], filters: StockReportFilters): readonly StockEntry[] {
  return entries.filter((entry) => {
    if (filters.daysMin !== undefined && entry.days < filters.daysMin) return false;
    if (filters.daysMax !== undefined && entry.days > filters.daysMax) return false;
    if (filters.plate !== undefined) {
      const plate = (entry.row.plate ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (!plate.includes(filters.plate)) return false;
    }
    return true;
  });
}

// Agregados do conjunto FILTRADO inteiro (nunca da página). Em fora_do_estoque tudo zera: o recorte não
// entra na valorização e não expõe saldo (F3).
export function buildStockAggregates(entries: readonly StockEntry[], outside: boolean, capDays: number): { capDays: number; totalIntegral: string; totalCapped: string; aging: readonly StockAgingBin[]; over30: StockAgingTotal; over90: StockAgingTotal } {
  const counted = outside ? [] : entries;
  const sum = (list: readonly StockEntry[], key: "integralCents" | "cappedCents") => list.reduce((total, entry) => total + entry[key], 0);
  const aging = STOCK_AGING_BINS.map((bin): StockAgingBin => {
    const inBin = counted.filter((entry) => entry.days >= bin.minDays && (bin.maxDays === null || entry.days <= bin.maxDays));
    return { key: bin.key, minDays: bin.minDays, maxDays: bin.maxDays, count: inBin.length, integralDue: centsToMoney(sum(inBin, "integralCents")) };
  });
  const over = (threshold: number): StockAgingTotal => {
    const list = counted.filter((entry) => entry.days >= threshold);
    return { count: list.length, integralDue: centsToMoney(sum(list, "integralCents")) };
  };
  return { capDays, totalIntegral: centsToMoney(sum(counted, "integralCents")), totalCapped: centsToMoney(sum(counted, "cappedCents")), aging, over30: over(STOCK_OVER_30), over90: over(STOCK_OVER_90) };
}

// Ordena o conjunto filtrado ANTES da página; desempate SEMPRE por processId ascendente. Em
// fora_do_estoque o saldo é 0 (sem valorização), então integral_due só desempata por processId.
export function orderStockEntries(entries: readonly StockEntry[], order: StockOrder): readonly StockEntry[] {
  const [field, direction] = order.split("_") as [string, "asc" | "desc"];
  const key = (entry: StockEntry): number | string => {
    if (field === "entered") return entry.row.enteredAt.getTime();
    if (field === "days") return entry.days;
    if (field === "plate") return entry.row.plate ?? "";
    return entry.integralCents;
  };
  return [...entries].sort((left, right) => {
    const a = key(left); const b = key(right);
    const compared = a < b ? -1 : a > b ? 1 : 0;
    if (compared !== 0) return direction === "asc" ? compared : -compared;
    return left.row.processId < right.row.processId ? -1 : left.row.processId > right.row.processId ? 1 : 0;
  });
}

type FinancialResultRevenue = "removal" | "daily" | "auction";

export function buildFinancialResultPredicate(scope: FinancialResultScope): (effect: FinancialResultEffect) => boolean {
  return (effect) => effect.tenantId === scope.tenantId && scope.yardIds.has(effect.yardId)
    && effect.competence === scope.competence && effect.currency === scope.currency
    && (scope.branchId === undefined || effect.branchId === scope.branchId)
    && (scope.reach === undefined || scope.reach.yardIds.has(effect.yardId)
      || (effect.branchId !== undefined && scope.reach.branchIds.has(effect.branchId)));
}

/**
 * Calcula sobre efeitos canônicos já consolidados pelo produtor, um por chave.
 * Os pátios e o fechamento devem vir da mesma seleção autorizada no servidor.
 */
export function buildFinancialResult(
  scope: FinancialResultScope,
  effects: readonly FinancialResultEffect[],
  policy: FinancialResultPolicy,
  expectedNetCents?: bigint,
) {
  const revenueByKind: Record<FinancialResultRevenue, bigint> = { removal: 0n, daily: 0n, auction: 0n };
  const fixedByClass = new Map<string, { readonly label: string; cents: bigint }>();
  const seen = new Set<string>();
  let variableCosts = 0n;
  let fixedCosts = 0n;
  let heldCount = 0;
  let heldCents = 0n;
  let liveRows = 0;
  let historicalRows = 0;

  for (const effect of effects.filter(buildFinancialResultPredicate(scope))) {
    if (effect.kind === "other_revenue") continue;
    if (seen.has(effect.key)) throw new Error("duplicate_financial_result_effect");
    seen.add(effect.key);

    const classification = effect.kind === "cost" && effect.classificationKey !== undefined && !effect.held
      ? policy.classifyCost(effect.classificationKey)
      : undefined;
    if (effect.held || (effect.kind === "cost" && !classification)
      || (effect.kind === "auction" && !policy.isAuctionReceived(effect.key))) {
      heldCount++;
      heldCents += effect.cents;
      continue;
    }

    if (effect.kind !== "cost") {
      revenueByKind[effect.kind] += effect.cents;
    } else if (classification?.kind === "fixed") {
      const existing = fixedByClass.get(classification.code);
      if (existing && existing.label !== classification.label) throw new Error("inconsistent_financial_result_classification");
      fixedByClass.set(classification.code, {
        label: classification.label,
        cents: (existing?.cents ?? 0n) + effect.cents,
      });
      fixedCosts += effect.cents;
    } else {
      variableCosts += effect.cents;
    }

    if (effect.source === "live") liveRows++;
    else historicalRows++;
  }

  const revenue = revenueByKind.removal + revenueByKind.daily + revenueByKind.auction;
  const grossResult = revenue - variableCosts;
  const netResult = grossResult - fixedCosts;
  const rows: FinancialResultRow[] = [
    { code: "revenue.removal", group: "revenue", label: "Remoção", amount: formatCents(revenueByKind.removal) },
    { code: "revenue.daily", group: "revenue", label: "Diárias", amount: formatCents(revenueByKind.daily) },
    { code: "revenue.auction", group: "revenue", label: "Leilão", amount: formatCents(revenueByKind.auction) },
    { code: "variable_costs.total", group: "variable_cost", label: "Custos variáveis", amount: formatCents(variableCosts) },
    { code: "gross_result", group: "gross_result", label: "Lucro bruto", amount: formatCents(grossResult) },
    ...[...fixedByClass.keys()].sort().map((code): FinancialResultRow => {
      const row = fixedByClass.get(code)!;
      return { code: `fixed_costs.by_class.${code}`, group: "fixed_cost", label: row.label, amount: formatCents(row.cents) };
    }),
    { code: "fixed_costs.total", group: "fixed_cost", label: "Custos fixos", amount: formatCents(fixedCosts) },
    { code: "net_result", group: "net_result", label: "Lucro líquido", amount: formatCents(netResult) },
  ];
  const difference = expectedNetCents === undefined ? null : netResult - expectedNetCents;
  const close = difference === null || expectedNetCents === undefined
    ? { status: "open" as const, expectedNet: null, reportNet: formatCents(netResult), difference: null, matches: null }
    : { status: "closed" as const, expectedNet: formatCents(expectedNetCents), reportNet: formatCents(netResult),
        difference: formatCents(difference), matches: difference === 0n };
  const status = heldCount > 0 ? "classification_pending" as const
    : close.matches === false ? "close_mismatch" as const : "complete" as const;

  return {
    competence: scope.competence, currency: scope.currency, status, rows, close,
    totals: {
      revenue: formatCents(revenue), variableCosts: formatCents(variableCosts), grossResult: formatCents(grossResult),
      fixedCosts: formatCents(fixedCosts), netResult: formatCents(netResult),
    },
    held: { count: heldCount, amount: formatCents(heldCents) },
    lineage: { liveRows, historicalRows, reportVersion: "financial_result@1" },
  };
}
