import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type { FinancialReportQuery, FinancialReportResult, FinancialReportRow, ReportScopeOption, ReportScopeOptions } from "./report.types.js";

export interface ReportRepository {
  listFinancialTitles(input: FinancialReportQuery): Promise<FinancialReportResult>;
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
  async listScopes(_tenantId: string, scope: { organizationWide: boolean }): Promise<ReportScopeOptions> { return { organizationWide: scope.organizationWide, branches: [], yards: [], authorities: [] }; }
  async recordExport(tenantId: string, actorUserId: string, metadata: Prisma.InputJsonObject): Promise<void> { this.audits.push({ tenantId, actorUserId, metadata }); }
  reset(): void { this.rows = []; this.audits.length = 0; this.lastQuery = undefined; }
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
