import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { parseStockSuspensions, STOCK_CAP_DAYS_SETTING_KEY, stockTermNumber } from "../charging/charge.stock.js";
import type { ProcessCharge } from "../charging/charge.types.js";
import { toMoneyString } from "../charging/charge.validators.js";
import type { DailyCap, DailyModel } from "../jurisdiction/jurisdiction.types.js";
import type {
  FinancialReportQuery,
  FinancialReportResult,
  FinancialReportRow,
  ReportScopeOption,
  ReportScopeOptions,
  StockProcessRow,
  StockProcessSeed,
  StockRecorte,
  StockReportQuery,
  StockRepositoryResult,
} from "./report.types.js";

export interface ReportRepository {
  listFinancialTitles(input: FinancialReportQuery): Promise<FinancialReportResult>;
  listStock(input: StockReportQuery): Promise<StockRepositoryResult>;
  listScopes(tenantId: string, scope: { organizationWide: boolean; branchIds: readonly string[]; yardIds: readonly string[]; authorityIds: readonly string[] }): Promise<ReportScopeOptions>;
  recordExport(tenantId: string, actorUserId: string, metadata: Prisma.InputJsonObject): Promise<void>;
}

export class PrismaReportRepository implements ReportRepository {
  constructor(private readonly client: PrismaClient) {}

  listFinancialTitles(input: FinancialReportQuery): Promise<FinancialReportResult> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      const where = financialWhere(input);
      const [rows, total, sums] = await Promise.all([
        tx.financialTitle.findMany({ where, include: { financial_entries: { where: { tenant_id: input.tenantId, deleted_at: null }, orderBy: { occurred_at: "desc" }, take: 1, select: { occurred_at: true } } }, orderBy: [{ due_date: "desc" }, { id: "desc" }], skip: input.offset, take: input.limit }),
        tx.financialTitle.count({ where }),
        tx.financialTitle.aggregate({ where, _sum: { amount: true, paid_amount: true } }),
      ]);
      return {
        items: rows.map((row): FinancialReportRow => ({ id: row.id, direction: row.direction, status: row.status, partyName: row.party_name, document: row.document, category: row.category, description: row.description, amount: row.amount.toFixed(2), paidAmount: row.paid_amount.toFixed(2), currency: row.currency, issueDate: row.issue_date, dueDate: row.due_date, paymentDate: row.financial_entries[0]?.occurred_at ?? null })),
        total,
        totalAmount: sums._sum.amount?.toFixed(2) ?? "0.00",
        totalPaidAmount: sums._sum.paid_amount?.toFixed(2) ?? "0.00",
        limit: input.limit,
        offset: input.offset,
      };
    });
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
        SELECT ip.id AS process_id, ip.vehicle_plate, ip.vehicle_brand, ip.vehicle_model,
               ip.vehicle_type_id, vt.name AS vehicle_type_name,
               ip.yard_id, y.name AS yard_name, COALESCE(y.timezone, 'America/Sao_Paulo') AS timezone,
               COALESCE(ip.branch_id, y.branch_id) AS branch_id, b.name AS branch_name,
               ip.entered_at, ip.frozen_at,
               ip.regime_daily_model, ip.regime_daily_cap,
               ip.regime_daily_date_midnight_rule, ip.regime_daily_date_overnight_rule,
               ip.regime_daily_free_allowance, ip.regime_daily_quantity_cap,
               COALESCE(susp.suspensions, '[]'::jsonb) AS suspensions,
               (SELECT ts.value FROM tenant_settings ts
                 WHERE ts.tenant_id = ip.tenant_id AND ts.key = ${STOCK_CAP_DAYS_SETTING_KEY} LIMIT 1) AS cap_days_setting
        FROM impound_processes ip
        LEFT JOIN vehicle_types vt ON vt.tenant_id = ip.tenant_id AND vt.id = ip.vehicle_type_id
        LEFT JOIN yards y ON y.tenant_id = ip.tenant_id AND y.id = ip.yard_id
        LEFT JOIN branches b ON b.tenant_id = ip.tenant_id AND b.id = COALESCE(ip.branch_id, y.branch_id)
        LEFT JOIN LATERAL (
          SELECT jsonb_agg(jsonb_build_object(
                   'from', floor(extract(epoch FROM ids.started_at) * 1000),
                   'to', CASE WHEN ids.ended_at IS NULL THEN NULL ELSE floor(extract(epoch FROM ids.ended_at) * 1000) END
                 ) ORDER BY ids.started_at ASC) AS suspensions
          FROM impound_daily_suspensions ids
          WHERE ids.tenant_id = ip.tenant_id AND ids.process_id = ip.id
        ) susp ON true
        WHERE ${Prisma.join(conditions, " AND ")}
        ORDER BY ip.entered_at ASC, ip.id ASC
      `;
      const processes = rows.map((row): StockProcessRow => ({
        processId: row.process_id,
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
          SELECT id, tenant_id, process_id, kind, period_seq, quantity, unit_amount, total_amount,
                 currency, adjustment_of_charge_id, settled_at, created_at, updated_at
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
      const [branches, yards, authorities] = await Promise.all([
        tx.branch.findMany({ where: { tenant_id: tenantId, ...(scope.organizationWide ? {} : { id: { in: [...scope.branchIds] } }) }, select: { id: true, name: true, kind: true }, orderBy: [{ kind: "asc" }, { name: "asc" }] }),
        tx.yard.findMany({ where: { tenant_id: tenantId, ...(scope.organizationWide ? {} : { id: { in: [...scope.yardIds] } }) }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
        tx.jurisdictionProfile.findMany({ where: { tenant_id: tenantId, ...(scope.organizationWide ? {} : { id: { in: [...scope.authorityIds] } }) }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
      ]);
      return {
        organizationWide: scope.organizationWide,
        branches: branches.map((row): ReportScopeOption => ({ id: row.id, label: row.name, kind: row.kind })),
        yards: yards.map((row): ReportScopeOption => ({ id: row.id, label: row.name, kind: "PATIO" })),
        authorities: authorities.map((row): ReportScopeOption => ({ id: row.id, label: row.name, kind: "AUTORIDADE" })),
      };
    });
  }

  recordExport(tenantId: string, actorUserId: string, metadata: Prisma.InputJsonObject): Promise<void> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      await tx.auditLog.create({ data: { tenant_id: tenantId, actor_user_id: actorUserId, action: "reports.export.completed", entity: "financial_titles_report", metadata } });
    });
  }
}

export class InMemoryReportRepository implements ReportRepository {
  private rows: { tenantId: string; row: FinancialReportRow }[] = [];
  readonly audits: { tenantId: string; actorUserId: string; metadata: Prisma.InputJsonObject }[] = [];
  lastQuery: FinancialReportQuery | undefined;
  private stockProcesses: { tenantId: string; seed: StockProcessSeed }[] = [];
  private readonly stockCharges = new Map<string, ProcessCharge[]>();
  private readonly stockCapDays = new Map<string, string | null>();
  lastStockQuery: StockReportQuery | undefined;
  setRows(tenantId: string, rows: readonly FinancialReportRow[]): void {
    this.rows = [...this.rows.filter((stored) => stored.tenantId !== tenantId), ...rows.map((row) => ({ tenantId, row }))];
  }
  async listFinancialTitles(input: FinancialReportQuery): Promise<FinancialReportResult> {
    this.lastQuery = input;
    const paid = input.view.endsWith("_paid"); const direction = input.view.startsWith("receivable") ? "receivable" : "payable";
    const filtered = this.rows.filter((stored) => stored.tenantId === input.tenantId).map((stored) => stored.row).filter((row) => row.direction === direction && (paid ? row.status === "paid" : row.status !== "paid" && row.status !== "cancelled")).filter((row) => { const date = input.dateType === "issue" ? row.issueDate : input.dateType === "payment" ? row.paymentDate : row.dueDate; return date !== null && (!input.from || date >= input.from) && (!input.toExclusive || date < input.toExclusive); });
    const sum = (key: "amount" | "paidAmount") => filtered.reduce((total, row) => total + Number(row[key]), 0).toFixed(2);
    return { items: filtered.slice(input.offset, input.offset + input.limit), total: filtered.length, totalAmount: sum("amount"), totalPaidAmount: sum("paidAmount"), limit: input.limit, offset: input.offset };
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
  async listScopes(_tenantId: string, scope: { organizationWide: boolean }): Promise<ReportScopeOptions> { return { organizationWide: scope.organizationWide, branches: [], yards: [], authorities: [] }; }
  async recordExport(tenantId: string, actorUserId: string, metadata: Prisma.InputJsonObject): Promise<void> { this.audits.push({ tenantId, actorUserId, metadata }); }
  reset(): void { this.rows = []; this.audits.length = 0; this.lastQuery = undefined; this.stockProcesses = []; this.stockCharges.clear(); this.stockCapDays.clear(); this.lastStockQuery = undefined; }
}

function financialWhere(input: FinancialReportQuery): Prisma.FinancialTitleWhereInput {
  const paid = input.view.endsWith("_paid"); const direction = input.view.startsWith("receivable") ? "receivable" : "payable";
  const where: Prisma.FinancialTitleWhereInput = { tenant_id: input.tenantId, deleted_at: null, direction, status: paid ? "paid" : { notIn: ["paid", "cancelled"] } };
  if (input.from || input.toExclusive) {
    const range = { ...(input.from ? { gte: input.from } : {}), ...(input.toExclusive ? { lt: input.toExclusive } : {}) };
    if (input.dateType === "payment") where.financial_entries = { some: { tenant_id: input.tenantId, deleted_at: null, occurred_at: range } };
    else where[input.dateType === "issue" ? "issue_date" : "due_date"] = range;
  }
  if (input.branchId) where.account = { yards: { some: { tenant_id: input.tenantId, branch_id: input.branchId } } };
  else if (input.yardId) where.account = { yards: { some: { tenant_id: input.tenantId, id: input.yardId } } };
  else if (input.allowedBranchIds || input.allowedYardIds || input.allowedTeamIds) where.OR = [
    ...(input.allowedBranchIds?.length ? [{ account: { yards: { some: { tenant_id: input.tenantId, branch_id: { in: [...input.allowedBranchIds] } } } } } as Prisma.FinancialTitleWhereInput] : []),
    ...(input.allowedYardIds?.length ? [{ account: { yards: { some: { tenant_id: input.tenantId, id: { in: [...input.allowedYardIds] } } } } } as Prisma.FinancialTitleWhereInput] : []),
    ...(input.allowedTeamIds?.length ? [{ work_order: { team_id: { in: [...input.allowedTeamIds] } } } as Prisma.FinancialTitleWhereInput] : []),
  ];
  return where;
}

// B-LEG-M13-03 F1 — linhas de banco (Q1/Q2) do estoque em custódia e espelho das sementes em memória.
const STOCK_AUCTION_STATUSES = new Set(["AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED", "AUCTIONED", "AUCTION_CLOSED"]);

type StockDbRow = {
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
  readonly id: string;
  readonly tenant_id: string;
  readonly process_id: string;
  readonly kind: string;
  readonly period_seq: number | null;
  readonly quantity: unknown;
  readonly unit_amount: unknown;
  readonly total_amount: unknown;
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
    quantity: toMoneyString(Number(record.quantity)),
    unitAmount: toMoneyString(Number(record.unit_amount)),
    totalAmount: toMoneyString(Number(record.total_amount)),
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
