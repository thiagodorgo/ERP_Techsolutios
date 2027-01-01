import { decideLegacyChargeBasis, legacyPaidOnOfPageSql, withReceiptFloor } from "../release/release-legacy-billed-period.js";
import { foldLegacyReceiptProofs, legacyReceiptProofRowsSql } from "../release/legacy-receipt-proof.js";
import { PROMOTION_LINK_RELATION, PROMOTION_TARGET_ENTITY_TYPE } from "../legacy-archive/legacy-archive-promotion.types.js";
import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { memoryProcessReportRepository, readRemovalScopeOptions } from "./report.process.repository.js";
import { queryCashFlowProjection, queryCashFlowProjectionItems } from "./report.cash-flow.repository.js";
import { projectionFromMemory, projectionItemsFromMemory } from "./report.cash-flow.js";
import type { CashFlowProjectionItemsQuery, CashFlowProjectionItemsResult, CashFlowProjectionQuery, CashFlowProjectionRepositoryResult, ProjectionData } from "./report.types.js";
import { parseStockSuspensions, STOCK_CAP_DAYS_SETTING_KEY, stockTermNumber } from "../charging/charge.stock.js";
import { ENTRY_YARD_ID_SQL } from "../impound/impound-yard-transfer.js";
import { REPAIR_DAILY_SUSPENSION } from "../impound/impound.types.js";
import type { ProcessCharge } from "../charging/charge.types.js";
import { toMoneyString } from "../charging/charge.validators.js";
import { readUnconfirmedM04TitleIds } from "./report.history.repository.js";
import { financialTotalsByCurrency, registerQueriedFinancialSpec } from "./report.export.js";
import type { DailyCap, DailyModel } from "../jurisdiction/jurisdiction.types.js";
import type {
  FinancialReportQuery,
  FinancialReportResult,
  FinancialReportCurrencyTotals,
  FinancialReportRow,
  FinancialReportSpec,
  ReportScopeOption,
  ReportScopeOptions,
  StockProcessRow,
  StockProcessSeed,
  StockRecorte,
  StockReportQuery,
  StockRepositoryResult,
} from "./report.types.js";

type FinancialExportRows = Pick<FinancialReportResult, "items" | "pendingReviewCount">;
const FINANCIAL_EXPORT_READ_TIMEOUT_MS = 60_000;

function financialReportTotals(totals: readonly FinancialReportCurrencyTotals[]) {
  const single = totals.length === 1 ? totals[0] : undefined;
  return {
    currency: single?.currency ?? null,
    totalAmount: single?.totalAmount ?? (totals.length === 0 ? "0.00" : null),
    totalPaidAmount: single?.totalPaidAmount ?? (totals.length === 0 ? "0.00" : null),
    totalsByCurrency: totals,
  };
}

export interface ReportRepository {
  /** Ausente até a publicação das fontes canônicas. Não substituir por títulos genéricos nem por zeros. */
  readFinancialResult?(input: import("./report.types.js").FinancialResultQuery): Promise<import("./report.types.js").FinancialResultSnapshot>;
  getCashFlowProjection(input: CashFlowProjectionQuery): Promise<CashFlowProjectionRepositoryResult>;
  listCashFlowProjectionItems(input: CashFlowProjectionItemsQuery): Promise<CashFlowProjectionItemsResult>;
  listFinancialTitles(input: FinancialReportQuery): Promise<FinancialReportResult>;
  readFinancialExport(spec: FinancialReportSpec, pageSize: number): Promise<FinancialExportRows>;
  listStock(input: StockReportQuery): Promise<StockRepositoryResult>;
  listScopes(tenantId: string, scope: { organizationWide: boolean; branchIds: readonly string[]; yardIds: readonly string[]; authorityIds: readonly string[] }): Promise<ReportScopeOptions>;
  recordExport(tenantId: string, actorUserId: string, metadata: Prisma.InputJsonObject): Promise<void>;
}

export class PrismaReportRepository implements ReportRepository {
  constructor(private readonly client: PrismaClient) {}

  getCashFlowProjection(input: CashFlowProjectionQuery): Promise<CashFlowProjectionRepositoryResult> { return queryCashFlowProjection(this.client, input); }

  listCashFlowProjectionItems(input: CashFlowProjectionItemsQuery): Promise<CashFlowProjectionItemsResult> { return queryCashFlowProjectionItems(this.client, input); }

  listFinancialTitles(input: FinancialReportQuery): Promise<FinancialReportResult> {
    registerQueriedFinancialSpec(input.spec);
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      const { where, pendingWhere } = await financialVisibility(tx, input);
      const [rows, total, sums, pendingReviewCount] = await Promise.all([
        listFinancialRows(tx, input, where),
        tx.financialTitle.count({ where }),
        tx.financialTitle.groupBy({ by: ["currency"], where, orderBy: { currency: "asc" }, _sum: { amount: true, paid_amount: true } }),
        pendingWhere ? tx.financialTitle.count({ where: pendingWhere }) : 0,
      ]);
      return {
        items: rows.map(financialReportRow),
        total,
        pendingReviewCount,
        ...financialReportTotals(sums.map(({ currency, _sum }) => ({
          currency,
          totalAmount: _sum.amount?.toFixed(2) ?? "0.00",
          totalPaidAmount: _sum.paid_amount?.toFixed(2) ?? "0.00",
        }))),
        limit: input.limit,
        offset: input.offset,
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  readFinancialExport(spec: FinancialReportSpec, pageSize: number): Promise<FinancialExportRows> {
    registerQueriedFinancialSpec(spec);
    return withTenantRls(this.client, spec.tenantId, async (tx) => {
      const input = { ...spec, spec, limit: pageSize, offset: 0 };
      // A confirmação e o recorte precisam valer para todas as páginas deste arquivo.
      const { where, pendingWhere } = await financialVisibility(tx, input);
      const [total, pendingReviewCount] = await Promise.all([
        tx.financialTitle.count({ where }),
        pendingWhere ? tx.financialTitle.count({ where: pendingWhere }) : 0,
      ]);
      const items: FinancialReportRow[] = [];
      for (let offset = 0; offset < total; offset += pageSize) {
        const rows = await listFinancialRows(tx, { ...input, offset, limit: Math.min(pageSize, total - offset) }, where);
        for (const row of rows) items.push(financialReportRow(row));
      }
      return { items, pendingReviewCount };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: FINANCIAL_EXPORT_READ_TIMEOUT_MS });
  }

  // B-LEG-M13-03 F1 — estoque em custódia: o conjunto (Q1, com o contexto do motor de diárias) e as
  // linhas STORED de encargo (Q2), ambos sob RLS. Conjunto + totais resolvidos em NO MÁXIMO 2 consultas,
  // independente de limit/offset (Emenda C747 F4b) — paginação e valuation vivem no serviço.
  listStock(input: StockReportQuery): Promise<StockRepositoryResult> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      const conditions: Prisma.Sql[] = [
        Prisma.sql`ip.tenant_id = ${input.tenantId}::uuid`,
        Prisma.sql`ip.entered_at IS NOT NULL`,
        Prisma.sql`ip.entered_at <= ${input.now}`,
      ];
      // Restrição THEFT/RENAJUD ativa no instante da consulta (valid_from <= now < COALESCE(valid_to, ∞)).
      const activeRestriction = Prisma.sql`EXISTS (SELECT 1 FROM process_legal_restrictions plr WHERE plr.tenant_id = ip.tenant_id AND plr.process_id = ip.id AND plr.type IN ('THEFT', 'RENAJUD') AND plr.valid_from <= ${input.now} AND (plr.valid_to IS NULL OR plr.valid_to > ${input.now}))`;
      if (input.recorte === "estoque") {
        conditions.push(Prisma.sql`ip.status = 'ACTIVE_CUSTODY'`);
        conditions.push(Prisma.sql`NOT ${activeRestriction}`);
      } else {
        conditions.push(Prisma.sql`((ip.status = 'ACTIVE_CUSTODY' AND ${activeRestriction}) OR ip.status IN ('AUCTION_ELIGIBLE', 'AUCTION_PREP', 'LOTTED', 'AUCTIONED', 'AUCTION_CLOSED'))`);
      }
      if (input.vehicleTypeId) conditions.push(Prisma.sql`ip.vehicle_type_id = ${input.vehicleTypeId}::uuid`);
      if (input.allowedBranchIds || input.allowedYardIds) {
        const branchIds = [...(input.allowedBranchIds ?? [])];
        const yardIds = [...(input.allowedYardIds ?? [])];
        if (branchIds.length === 0 && yardIds.length === 0) {
          conditions.push(Prisma.sql`FALSE`); // fail-closed: espelho do financialWhere OR:[]
        } else {
          const scopeOr: Prisma.Sql[] = [];
          if (branchIds.length > 0) scopeOr.push(Prisma.sql`COALESCE(ip.branch_id, y.branch_id) = ANY(${branchIds}::uuid[])`);
          if (yardIds.length > 0) scopeOr.push(Prisma.sql`ip.yard_id = ANY(${yardIds}::uuid[])`);
          conditions.push(Prisma.sql`(${Prisma.join(scopeOr, " OR ")})`);
        }
      }
      const rows = await tx.$queryRaw<StockDbRow[]>`
        WITH page AS (
          SELECT ip.id, ip.tenant_id FROM impound_processes ip
          LEFT JOIN yards y ON y.tenant_id = ip.tenant_id AND y.id = ip.yard_id
          WHERE ${Prisma.join(conditions, " AND ")}
        ), receipt_rows AS (${legacyReceiptProofRowsSql(input.tenantId, Prisma.sql`ARRAY(SELECT id FROM page)`)}),
        receipt_proofs AS (
          SELECT process_id, jsonb_agg(jsonb_build_object('seen', seen::text, 'seq', seq::text, 'receipt', receipt)) AS proofs
          FROM receipt_rows GROUP BY process_id
        ), paid AS (${legacyPaidOnOfPageSql()})
        SELECT ip.id AS process_id, ip.vehicle_plate, ip.vehicle_brand, ip.vehicle_model,
               ip.vehicle_type_id, vt.name AS vehicle_type_name,
               ip.yard_id, y.name AS yard_name, COALESCE(entry_y.timezone, 'America/Sao_Paulo') AS timezone,
               COALESCE(ip.branch_id, y.branch_id) AS branch_id, b.name AS branch_name,
               ip.entered_at, ip.frozen_at, ip.daily_paid_stop_at,
               (EXISTS (SELECT 1 FROM legacy_record_maps lrm
                 WHERE lrm.tenant_id = ip.tenant_id AND lrm.target_id = ip.id
                   AND lrm.source_system = 'patio_legacy' AND lrm.source_table = 'veiculos' AND lrm.target_model = 'ImpoundProcess')
                OR EXISTS (SELECT 1 FROM historical_links hl
                 WHERE hl.tenant_id = ip.tenant_id AND hl.target_entity_id = ip.id
                   AND hl.target_entity_type = ${PROMOTION_TARGET_ENTITY_TYPE} AND hl.relation = ${PROMOTION_LINK_RELATION})) AS legacy_origin,
               latest.status AS legacy_status, latest.checked_at AS legacy_checked_at, latest.created_at AS legacy_recorded_at,
               latest.legacy_billed_through, latest.other_charges AS legacy_other_charges, paid.paid_on AS legacy_paid_on,
               receipt_proofs.proofs AS legacy_receipt_rows,
               ip.regime_daily_model, ip.regime_daily_cap,
               ip.regime_daily_date_midnight_rule, ip.regime_daily_date_overnight_rule,
               ip.regime_daily_free_allowance, ip.regime_daily_quantity_cap,
               COALESCE(susp.suspensions, '[]'::jsonb) AS suspensions,
               (SELECT ts.value FROM tenant_settings ts
                 WHERE ts.tenant_id = ip.tenant_id AND ts.key = ${STOCK_CAP_DAYS_SETTING_KEY} LIMIT 1) AS cap_days_setting
        FROM impound_processes ip
        JOIN page ON page.id = ip.id AND page.tenant_id = ip.tenant_id
        LEFT JOIN paid ON paid.process_id = ip.id
        LEFT JOIN receipt_proofs ON receipt_proofs.process_id = ip.id
        LEFT JOIN LATERAL (
          SELECT lbc.status, lbc.checked_at, lbc.created_at, lbc.legacy_billed_through, lbc.other_charges
          FROM legacy_billed_period_checks lbc WHERE lbc.tenant_id = ip.tenant_id AND lbc.impound_process_id = ip.id
          ORDER BY lbc.seq DESC LIMIT 1
        ) latest ON true
        LEFT JOIN vehicle_types vt ON vt.tenant_id = ip.tenant_id AND vt.id = ip.vehicle_type_id
        LEFT JOIN yards y ON y.tenant_id = ip.tenant_id AND y.id = ip.yard_id
        LEFT JOIN yards entry_y ON entry_y.tenant_id = ip.tenant_id AND entry_y.id = ${ENTRY_YARD_ID_SQL}
        LEFT JOIN branches b ON b.tenant_id = ip.tenant_id AND b.id = COALESCE(ip.branch_id, y.branch_id)
        LEFT JOIN LATERAL (
          SELECT jsonb_agg(jsonb_build_object(
                   'from', floor(extract(epoch FROM ids.started_at) * 1000),
                   'to', CASE WHEN ids.ended_at IS NULL THEN NULL ELSE floor(extract(epoch FROM ids.ended_at) * 1000) END,
                   'restartOnReturn', ids.reason = ${REPAIR_DAILY_SUSPENSION}
                 ) ORDER BY ids.started_at ASC) AS suspensions
          FROM impound_daily_suspensions ids
          WHERE ids.tenant_id = ip.tenant_id AND ids.process_id = ip.id
        ) susp ON true
        WHERE ${Prisma.join(conditions, " AND ")}
        ORDER BY ip.entered_at ASC, ip.id ASC
      `;
      const processes = rows.map((row): StockProcessRow => ({
        processId: row.process_id,
        legacyBasis: stockLegacyBasis(row),
        dailyPaidStopAt: row.daily_paid_stop_at ?? undefined,
        plate: row.vehicle_plate,
        brand: row.vehicle_brand,
        model: row.vehicle_model,
        vehicleTypeId: row.vehicle_type_id,
        vehicleTypeName: row.vehicle_type_name,
        yardId: row.yard_id,
        yardName: row.yard_name,
        branchId: row.branch_id,
        branchName: row.branch_name,
        enteredAt: row.entered_at,
        frozenAt: row.frozen_at,
        timezone: row.timezone,
        dailyModel: row.regime_daily_model as DailyModel,
        dailyCap: row.regime_daily_cap as DailyCap,
        dailyDateMidnightRule: row.regime_daily_date_midnight_rule === true,
        dailyDateOvernightRule: row.regime_daily_date_overnight_rule === true,
        dailyFreeAllowance: stockTermNumber(row.regime_daily_free_allowance),
        dailyItemCap: stockTermNumber(row.regime_daily_quantity_cap),
        suspensions: parseStockSuspensions(row.suspensions),
        hasActiveExclusion: input.recorte === "fora_do_estoque",
      }));
      let queryCount = 1;
      const chargesByProcess = new Map<string, ProcessCharge[]>();
      let currency = "BRL";
      if (input.recorte === "estoque" && processes.length > 0) {
        const processIds = processes.map((row) => row.processId);
        const chargeRows = await tx.$queryRaw<StockChargeDbRow[]>`
          SELECT id, tenant_id, process_id, kind, period_seq, ref_date, description, client_action_id, quantity, unit_amount, total_amount,
                 currency, adjustment_of_charge_id, paid_amount, settled_at, created_at, updated_at
          FROM process_charges
          WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ANY(${processIds}::uuid[])
          ORDER BY process_id ASC, created_at ASC, id ASC
        `;
        queryCount += 1;
        for (const chargeRow of chargeRows) {
          const mapped = mapStockCharge(chargeRow);
          const list = chargesByProcess.get(chargeRow.process_id);
          if (list) list.push(mapped);
          else chargesByProcess.set(chargeRow.process_id, [mapped]);
        }
        currency = chargeRows[0]?.currency ?? "BRL";
      }
      return {
        processes,
        chargesByProcess,
        capDaysSetting: rows[0]?.cap_days_setting ?? null,
        currency,
        queryCount,
      };
    });
  }

  listScopes(tenantId: string, scope: { organizationWide: boolean; branchIds: readonly string[]; yardIds: readonly string[]; authorityIds: readonly string[] }): Promise<ReportScopeOptions> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const [branches, yards, authorities, removalOptions] = await Promise.all([
        tx.branch.findMany({ where: { tenant_id: tenantId, ...(scope.organizationWide ? {} : { id: { in: [...scope.branchIds] } }) }, select: { id: true, name: true, kind: true }, orderBy: [{ kind: "asc" }, { name: "asc" }] }),
        tx.yard.findMany({ where: { tenant_id: tenantId, ...(scope.organizationWide ? {} : { id: { in: [...scope.yardIds] } }) }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
        tx.jurisdictionProfile.findMany({ where: { tenant_id: tenantId, ...(scope.organizationWide ? {} : { id: { in: [...scope.authorityIds] } }) }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
        readRemovalScopeOptions(tx, tenantId, scope.organizationWide ? undefined : scope.yardIds),
      ]);
      return {
        organizationWide: scope.organizationWide,
        ...removalOptions,
        branches: branches.map((row): ReportScopeOption => ({ id: row.id, label: row.name, kind: row.kind })),
        yards: yards.map((row): ReportScopeOption => ({ id: row.id, label: row.name, kind: "PATIO" })),
        authorities: authorities.map((row): ReportScopeOption => ({ id: row.id, label: row.name, kind: "AUTORIDADE" })),
      };
    });
  }

  recordExport(tenantId: string, actorUserId: string, metadata: Prisma.InputJsonObject): Promise<void> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const entity = metadata.report === "release_queue" ? "process_report" : "financial_titles_report";
      await tx.auditLog.create({ data: { tenant_id: tenantId, actor_user_id: actorUserId, action: "reports.export.completed", entity, metadata } });
    });
  }
}

export class InMemoryReportRepository implements ReportRepository {
  private projectionData = new Map<string, ProjectionData>();
  lastProjectionQuery: CashFlowProjectionQuery | undefined;
  lastProjectionItemsQuery: CashFlowProjectionItemsQuery | undefined;
  setProjectionData(tenantId: string, data: ProjectionData): void { this.projectionData.set(tenantId, data); }
  async getCashFlowProjection(input: CashFlowProjectionQuery): Promise<CashFlowProjectionRepositoryResult> {
    this.lastProjectionQuery = input;
    return projectionFromMemory(input, this.projectionData.get(input.tenantId) ?? { yards: [], accounts: [], entries: [], titles: [] });
  }
  async listCashFlowProjectionItems(input: CashFlowProjectionItemsQuery): Promise<CashFlowProjectionItemsResult> {
    this.lastProjectionItemsQuery = input;
    return projectionItemsFromMemory(input, this.projectionData.get(input.tenantId) ?? { yards: [], accounts: [], entries: [], titles: [] });
  }
  private rows: { tenantId: string; row: FinancialReportRow }[] = [];
  readonly audits: { tenantId: string; actorUserId: string; metadata: Prisma.InputJsonObject }[] = [];
  lastQuery: FinancialReportQuery | undefined;
  readonly financialQueries: FinancialReportQuery[] = [];
  private stockProcesses: { tenantId: string; seed: StockProcessSeed }[] = [];
  private readonly stockCharges = new Map<string, ProcessCharge[]>();
  private readonly stockCapDays = new Map<string, string | null>();
  lastStockQuery: StockReportQuery | undefined;
  setRows(tenantId: string, rows: readonly FinancialReportRow[]): void {
    this.rows = [...this.rows.filter((stored) => stored.tenantId !== tenantId), ...rows.map((row) => ({ tenantId, row }))];
  }
  async listFinancialTitles(input: FinancialReportQuery): Promise<FinancialReportResult> {
    registerQueriedFinancialSpec(input.spec);
    this.lastQuery = input;
    this.financialQueries.push(input);
    const paid = input.view.endsWith("_paid"); const direction = input.view.startsWith("receivable") ? "receivable" : "payable";
    const filtered = this.rows
      .filter((stored) => stored.tenantId === input.tenantId).map((stored) => stored.row)
      .filter((row) => row.direction === direction && (paid ? row.status === "paid" : row.status !== "paid" && row.status !== "cancelled"))
      .filter((row) => memoryRowMatchesFilters(row, input))
      .filter((row) => memoryRowInScope(row, input))
      .sort((left, right) => {
        const leftDate = financialRowDate(left, input).getTime(); const rightDate = financialRowDate(right, input).getTime();
        return rightDate - leftDate || (left.id < right.id ? 1 : left.id > right.id ? -1 : 0);
      });
    return {
      items: filtered.slice(input.offset, input.offset + input.limit),
      total: filtered.length,
      ...financialReportTotals(financialTotalsByCurrency(filtered)),
      pendingReviewCount: 0,
      limit: input.limit,
      offset: input.offset,
    };
  }
  async readFinancialExport(spec: FinancialReportSpec, _pageSize: number): Promise<FinancialExportRows> {
    return this.listFinancialTitles({ ...spec, spec, limit: Number.MAX_SAFE_INTEGER, offset: 0 });
  }
  setStockProcesses(tenantId: string, processes: readonly StockProcessSeed[]): void {
    this.stockProcesses = [...this.stockProcesses.filter((stored) => stored.tenantId !== tenantId), ...processes.map((seed) => ({ tenantId, seed }))];
  }
  setStockCharges(tenantId: string, processId: string, lines: readonly ProcessCharge[]): void {
    this.stockCharges.set(`${tenantId}:${processId}`, [...lines]);
  }
  setStockCapDays(tenantId: string, value: string | null): void {
    this.stockCapDays.set(tenantId, value);
  }
  // B-LEG-M13-03 F1 — espelho em memória do listStock Prisma: mesmo predicado de recorte, escopo do
  // ator fail-closed, ordenação entered_at ASC + id ASC e contagem de consultas (Q2 só quando o
  // recorte estoque tem processos).
  async listStock(input: StockReportQuery): Promise<StockRepositoryResult> {
    this.lastStockQuery = input;
    const processes = this.stockProcesses
      .filter((stored) => stored.tenantId === input.tenantId)
      .map((stored) => stored.seed)
      .filter((seed) => seed.enteredAt.getTime() <= input.now.getTime())
      .filter((seed) => stockSeedInRecorte(seed, input.recorte))
      .filter((seed) => input.vehicleTypeId === undefined || seed.vehicleTypeId === input.vehicleTypeId)
      .filter((seed) => stockSeedInScope(seed, input))
      .map((seed) => toStockProcessRow(seed, input.recorte))
      .sort((left, right) => left.enteredAt.getTime() - right.enteredAt.getTime() || (left.processId < right.processId ? -1 : left.processId > right.processId ? 1 : 0));
    const chargesByProcess = new Map<string, ProcessCharge[]>();
    let queryCount = 1;
    let currency: string | undefined;
    if (input.recorte === "estoque" && processes.length > 0) {
      queryCount += 1;
      for (const row of processes) {
        const lines = this.stockCharges.get(`${input.tenantId}:${row.processId}`) ?? [];
        chargesByProcess.set(row.processId, [...lines]);
        if (currency === undefined && lines.length > 0) currency = lines[0]!.currency;
      }
    }
    return { processes, chargesByProcess, capDaysSetting: this.stockCapDays.get(input.tenantId) ?? null, currency: currency ?? "BRL", queryCount };
  }
  async listScopes(tenantId: string, scope: { organizationWide: boolean; yardIds: readonly string[] }): Promise<ReportScopeOptions> {
    return {
      organizationWide: scope.organizationWide, branches: [], yards: [], authorities: [],
      ...memoryProcessReportRepository.listRemovalScopeOptions(tenantId, scope.organizationWide ? undefined : scope.yardIds),
    };
  }
  async recordExport(tenantId: string, actorUserId: string, metadata: Prisma.InputJsonObject): Promise<void> { this.audits.push({ tenantId, actorUserId, metadata }); }
  reset(): void { this.projectionData.clear(); this.lastProjectionQuery = undefined; this.lastProjectionItemsQuery = undefined; this.rows = []; this.audits.length = 0; this.lastQuery = undefined; this.financialQueries.length = 0; this.stockProcesses = []; this.stockCharges.clear(); this.stockCapDays.clear(); this.lastStockQuery = undefined; }
}

async function financialVisibility(tx: Prisma.TransactionClient, input: FinancialReportQuery): Promise<{
  where: Prisma.FinancialTitleWhereInput;
  pendingWhere?: Prisma.FinancialTitleWhereInput;
}> {
  const filtered = financialWhere(input);
  const unconfirmedIds = await readUnconfirmedM04TitleIds(tx, input.tenantId);
  if (unconfirmedIds.length === 0) return { where: filtered };
  return {
    where: { AND: [filtered, { id: { notIn: unconfirmedIds } }] },
    pendingWhere: { AND: [filtered, { id: { in: unconfirmedIds } }] },
  };
}

function financialWhere(input: FinancialReportQuery): Prisma.FinancialTitleWhereInput {
  const paid = input.view.endsWith("_paid"); const direction = input.view.startsWith("receivable") ? "receivable" : "payable";
  const where: Prisma.FinancialTitleWhereInput = { tenant_id: input.tenantId, deleted_at: null, direction, status: paid ? "paid" : { notIn: ["paid", "cancelled"] } };
  if (input.from || input.toExclusive) {
    const range = { ...(input.from ? { gte: input.from } : {}), ...(input.toExclusive ? { lt: input.toExclusive } : {}) };
    if (input.dateType === "payment") where.financial_entries = { some: { tenant_id: input.tenantId, deleted_at: null, occurred_at: range } };
    else where[input.dateType === "issue" ? "issue_date" : "due_date"] = range;
  }
  if (input.partyId) where.party_id = input.partyId;
  if (input.documentTypeId) where.document_type_id = input.documentTypeId;
  if (input.historyCategoryId) where.financial_category_id = input.historyCategoryId;
  if (input.costCenterId) where.cost_center_id = input.costCenterId;
  if (input.originCategoryId) where.origin_category_id = input.originCategoryId;
  if (input.accountId) where.account_id = input.accountId;
  if (input.search) {
    const match = { contains: input.search, mode: "insensitive" } as const;
    where.AND = input.searchDocumentOnly
      ? [{ document: match }]
      : [{ OR: [{ party_name: match }, { document: match }, { description: match }] }];
  }
  const scope = buildFinancialScopePredicate(input);
  if (scope) where.AND = [...asWhereList(where.AND), scope];
  return where;
}

export function buildFinancialScopePredicate(input: FinancialReportQuery): Prisma.FinancialTitleWhereInput | undefined {
  const explicit: Prisma.FinancialTitleWhereInput[] = [];
  // B-SEG-FINANCEIRO-PATIO (§4.4-3 / EB-2) — os filtros de pátio e de filial passam ao pátio do TÍTULO
  // (nunca mais a conta nem o processo; o braço pela conta sai).
  if (input.branchId) explicit.push({ yard: { tenant_id: input.tenantId, branch_id: input.branchId } });
  if (input.yardId) explicit.push({ yard_id: input.yardId });
  if (input.teamId) explicit.push({ work_order: { impound_processes: { some: { tenant_id: input.tenantId, OR: [{ authority_unit_id: input.teamId }, { uop_id: input.teamId }] } } } });
  if (input.authorityId) explicit.push({ work_order: { impound_processes: { some: { tenant_id: input.tenantId, profile_id: input.authorityId } } } });
  const allowed = allowedFinancialScopePredicate(input);
  if (allowed) explicit.push(allowed);
  return explicit.length > 0 ? { AND: explicit } : undefined;
}

function allowedFinancialScopePredicate(input: FinancialReportQuery): Prisma.FinancialTitleWhereInput | undefined {
  if (!input.allowedBranchIds && !input.allowedYardIds && !input.allowedTeamIds && !input.allowedAuthorityIds) return undefined;
  // B-SEG-FINANCEIRO-PATIO (§4.4-3 / EB-2) — quem tem pátio (direto ou pela filial, somada em pátios pelo leitor
  // canônico) é recortado SÓ pelo pátio do título: equipe e autoridade não ampliam dinheiro. Quem só tem equipe ou
  // autoridade cai nas cláusulas abaixo e segue como hoje.
  if (input.allowedYardIds?.length) return { yard_id: { in: [...input.allowedYardIds] } }; // so o patio decide
  const scopeOr: Prisma.FinancialTitleWhereInput[] = [];
  if (input.allowedBranchIds?.length) scopeOr.push({ yard: { tenant_id: input.tenantId, branch_id: { in: [...input.allowedBranchIds] } } }); // filial pelo patio do titulo
  if (input.allowedTeamIds?.length) scopeOr.push({ OR: [{ work_order: { team_id: { in: [...input.allowedTeamIds] } } }, { work_order: { impound_processes: { some: { tenant_id: input.tenantId, uop_id: { in: [...input.allowedTeamIds] } } } } }] });
  if (input.allowedAuthorityIds?.length) {
    const processScope = { tenant_id: input.tenantId, profile_id: { in: [...input.allowedAuthorityIds] } };
    scopeOr.push({ work_order: {
      impound_processes: { some: processScope }, // FINANCIAL_PROCESS_EXISTS
    } });
  }
  if (scopeOr.length === 0) scopeOr.push({ id: { in: [] } });
  return { OR: scopeOr }; // FINANCIAL_SCOPE_FAIL_CLOSED
}

function asWhereList(value: Prisma.FinancialTitleWhereInput["AND"]): Prisma.FinancialTitleWhereInput[] {
  if (!value) return [];
  return Array.isArray(value) ? [...value] : [value];
}

const financialTitleInclude = {
  financial_entries: { where: { deleted_at: null }, orderBy: { occurred_at: "desc" as const }, take: 1, select: { occurred_at: true } },
  cost_center: { select: { name: true } }, financial_category: { select: { name: true } },
  origin_category: { select: { name: true } }, document_type: { select: { name: true } }, account: { select: { name: true } },
} satisfies Prisma.FinancialTitleInclude;

function financialReportRow(row: Prisma.FinancialTitleGetPayload<{ include: typeof financialTitleInclude }>): FinancialReportRow {
  return {
    id: row.id, direction: row.direction, status: row.status, partyName: row.party_name,
    partyId: row.party_id, document: row.document, category: row.category, description: row.description,
    installment: row.installment_number && row.installment_total ? `${row.installment_number}/${row.installment_total}` : "",
    documentType: row.document_type?.name ?? null, documentTypeId: row.document_type_id,
    history: row.financial_category?.name ?? row.category, historyCategoryId: row.financial_category_id,
    costCenter: row.cost_center?.name ?? null, costCenterId: row.cost_center_id,
    origin: row.origin_category?.name ?? null, originCategoryId: row.origin_category_id,
    account: row.account?.name ?? null, accountId: row.account_id,
    amount: row.amount.toFixed(2), paidAmount: row.paid_amount.toFixed(2), currency: row.currency,
    issueDate: row.issue_date, dueDate: row.due_date, paymentDate: row.financial_entries[0]?.occurred_at ?? null,
  };
}

async function listFinancialRows(tx: Prisma.TransactionClient, input: FinancialReportQuery, where: Prisma.FinancialTitleWhereInput) {
  if (input.dateType !== "payment") return tx.financialTitle.findMany({ where, include: financialTitleInclude, orderBy: dateOrder(input), skip: input.offset, take: input.limit });
  const orderedEntries = await tx.financialEntry.findMany({
    where: { tenant_id: input.tenantId, deleted_at: null, title_id: { not: null }, title: { is: where } },
    distinct: ["title_id"], orderBy: [{ occurred_at: "desc" }, { title_id: "desc" }],
    skip: input.offset, take: input.limit, select: { title_id: true },
  });
  const ids = orderedEntries.flatMap((entry) => entry.title_id ? [entry.title_id] : []);
  const rows = await tx.financialTitle.findMany({ where: { tenant_id: input.tenantId, id: { in: ids } }, include: financialTitleInclude });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => { const row = byId.get(id); return row ? [row] : []; });
}

function dateOrder(input: FinancialReportQuery): Prisma.FinancialTitleOrderByWithRelationInput[] {
  if (input.dateType === "issue") return [{ issue_date: "desc" }, { id: "desc" }];
  return [{ due_date: "desc" }, { id: "desc" }];
}

function financialRowDate(row: FinancialReportRow, input: FinancialReportQuery): Date {
  return input.dateType === "issue" ? row.issueDate : input.dateType === "payment" ? row.paymentDate ?? new Date(0) : row.dueDate;
}

function memoryRowMatchesFilters(row: FinancialReportRow, input: FinancialReportQuery): boolean {
  const date = financialRowDate(row, input);
  if ((input.from && date < input.from) || (input.toExclusive && date >= input.toExclusive)) return false;
  if (input.partyId && row.partyId !== input.partyId) return false;
  if (input.documentTypeId && row.documentTypeId !== input.documentTypeId) return false;
  if (input.historyCategoryId && row.historyCategoryId !== input.historyCategoryId) return false;
  if (input.costCenterId && row.costCenterId !== input.costCenterId) return false;
  if (input.originCategoryId && row.originCategoryId !== input.originCategoryId) return false;
  if (input.accountId && row.accountId !== input.accountId) return false;
  if (input.search) {
    const document = row.document ?? "";
    const searchable = input.searchDocumentOnly ? document : `${row.partyName} ${document} ${row.description ?? ""}`;
    const haystack = searchable.toLocaleLowerCase("pt-BR");
    if (!haystack.includes(input.search.toLocaleLowerCase("pt-BR"))) return false;
  }
  return true;
}

function memoryRowInScope(row: FinancialReportRow, input: FinancialReportQuery): boolean {
  if (input.branchId && row.branchId !== input.branchId) return false;
  if (input.yardId && row.yardId !== input.yardId) return false;
  if (input.teamId && row.teamId !== input.teamId) return false;
  if (input.authorityId && row.authorityId !== input.authorityId) return false;
  if (!input.allowedBranchIds && !input.allowedYardIds && !input.allowedTeamIds && !input.allowedAuthorityIds) return true;
  // B-SEG-FINANCEIRO-PATIO (§4.4-3 / EB-2) — quem tem pátio é recortado só pelo pátio do título; sem pátio,
  // equipe/auxiliaridade seguem como hoje (espelho do predicado Prisma).
  if (input.allowedYardIds?.length) return row.yardId !== null && row.yardId !== undefined && input.allowedYardIds.includes(row.yardId); // so o patio decide
  return (row.branchId !== null && row.branchId !== undefined && (input.allowedBranchIds ?? []).includes(row.branchId))
    || (row.teamId !== null && row.teamId !== undefined && (input.allowedTeamIds ?? []).includes(row.teamId))
    || (row.authorityId !== null && row.authorityId !== undefined && (input.allowedAuthorityIds ?? []).includes(row.authorityId));
}

// B-LEG-M13-03 F1 — linhas de banco (Q1/Q2) do estoque em custódia e espelho das sementes em memória.
const STOCK_AUCTION_STATUSES = new Set(["AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED", "AUCTIONED", "AUCTION_CLOSED"]);

function stockLegacyBasis(row: StockDbRow) {
  const basis = decideLegacyChargeBasis(Number(row.legacy_origin), row.legacy_status && row.legacy_checked_at ? {
    status: row.legacy_status, checkedAt: row.legacy_checked_at, recordedAt: row.legacy_recorded_at ?? undefined,
    legacyBilledThrough: row.legacy_billed_through, otherCharges: row.legacy_other_charges,
  } : null, row.legacy_paid_on);
  if (!basis) return null;
  const proof = foldLegacyReceiptProofs((row.legacy_receipt_rows ?? []).map((receipt) => ({
    process_id: row.process_id, receipt: receipt.receipt,
    seen: receipt.seen === null ? null : BigInt(receipt.seen), seq: receipt.seq === null ? null : BigInt(receipt.seq),
  }))).get(row.process_id);
  return withReceiptFloor(basis, proof);
}

type StockDbRow = {
  readonly daily_paid_stop_at: Date | null;
  readonly legacy_origin: boolean;
  readonly legacy_status: string | null;
  readonly legacy_checked_at: Date | null;
  readonly legacy_recorded_at: Date | null;
  readonly legacy_billed_through: Date | null;
  readonly legacy_other_charges: string | null;
  readonly legacy_paid_on: string | null;
  readonly legacy_receipt_rows: readonly { seen: string | null; seq: string | null; receipt: unknown }[] | null;
  readonly process_id: string;
  readonly vehicle_plate: string | null;
  readonly vehicle_brand: string | null;
  readonly vehicle_model: string | null;
  readonly vehicle_type_id: string | null;
  readonly vehicle_type_name: string | null;
  readonly yard_id: string | null;
  readonly yard_name: string | null;
  readonly timezone: string;
  readonly branch_id: string | null;
  readonly branch_name: string | null;
  readonly entered_at: Date;
  readonly frozen_at: Date | null;
  readonly regime_daily_model: string;
  readonly regime_daily_cap: string;
  readonly regime_daily_date_midnight_rule: boolean | null;
  readonly regime_daily_date_overnight_rule: boolean | null;
  readonly regime_daily_free_allowance: unknown;
  readonly regime_daily_quantity_cap: unknown;
  readonly suspensions: unknown;
  readonly cap_days_setting: string | null;
};

type StockChargeDbRow = {
  readonly ref_date: Date | null;
  readonly description: string | null;
  readonly client_action_id: string | null;
  readonly id: string;
  readonly tenant_id: string;
  readonly process_id: string;
  readonly kind: string;
  readonly period_seq: number | null;
  readonly quantity: unknown;
  readonly unit_amount: unknown;
  readonly total_amount: unknown;
  readonly paid_amount: unknown;
  readonly currency: string;
  readonly adjustment_of_charge_id: string | null;
  readonly settled_at: Date | null;
  readonly created_at: Date;
  readonly updated_at: Date;
};

// Mesma conversão do mapCharge de charge-prisma.repository (Decimal → string canônica "0.00"), só com
// as colunas que a Q2 do estoque seleciona.
function mapStockCharge(record: StockChargeDbRow): ProcessCharge {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    processId: record.process_id,
    kind: record.kind as ProcessCharge["kind"],
    periodSeq: record.period_seq ?? undefined,
    refDate: record.ref_date?.toISOString().slice(0, 10),
    description: record.description ?? undefined,
    clientActionId: record.client_action_id ?? undefined,
    quantity: toMoneyString(Number(record.quantity)),
    unitAmount: toMoneyString(Number(record.unit_amount)),
    totalAmount: toMoneyString(Number(record.total_amount)),
    paidAmount: toMoneyString(Number(record.paid_amount)),
    currency: record.currency,
    adjustmentOfChargeId: record.adjustment_of_charge_id ?? undefined,
    settledAt: record.settled_at ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

// Predicado do recorte (Emenda C747 F3): estoque = ACTIVE_CUSTODY sem restrição THEFT/RENAJUD ativa;
// fora_do_estoque = (ACTIVE_CUSTODY com restrição ativa) OU status de leilão.
function stockSeedInRecorte(seed: StockProcessSeed, recorte: StockRecorte): boolean {
  const restricted = seed.status === "ACTIVE_CUSTODY" && seed.restricted === true;
  const auctioned = STOCK_AUCTION_STATUSES.has(seed.status);
  return recorte === "estoque" ? seed.status === "ACTIVE_CUSTODY" && !restricted : restricted || auctioned;
}

// Escopo do ator fail-closed: listas ausentes = organizationWide; presentes e vazias = nada; senão
// branchId (= COALESCE(process.branch_id, yard.branch_id) da semente) OU yardId concedido.
function stockSeedInScope(seed: StockProcessSeed, input: StockReportQuery): boolean {
  if (!input.allowedBranchIds && !input.allowedYardIds) return true;
  const branchIds = input.allowedBranchIds ?? [];
  const yardIds = input.allowedYardIds ?? [];
  if (branchIds.length === 0 && yardIds.length === 0) return false;
  return (seed.branchId !== null && branchIds.includes(seed.branchId)) || (seed.yardId !== null && yardIds.includes(seed.yardId));
}

// Semente → linha do conjunto: status/restricted são só insumo do predicado e NÃO saem no DTO (A8).
function toStockProcessRow(seed: StockProcessSeed, recorte: StockRecorte): StockProcessRow {
  const { status: seedStatus, restricted: seedRestricted, ...row } = seed;
  void seedStatus; void seedRestricted;
  return { ...row, hasActiveExclusion: recorte === "fora_do_estoque" };
}
