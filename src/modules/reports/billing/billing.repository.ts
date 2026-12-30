import type { Prisma, PrismaClient } from "@prisma/client";
import { BUSINESS_TIMEZONE, deriveBusinessDate } from "../../../config/business-time.js";
import { withTenantRls } from "../../../database/rls.js";
import type { ManualSettlementReceipt } from "../../charging/charge.types.js";
import type { EffectiveUserAccessScope } from "../../core-saas/access-scope/user-access-scope.js";
import { resolveLegacyWallClock } from "../../legacy-import/legacy-wall-clock.js";
import { ReportError } from "../report.types.js";
import { listHistoricalVehicleBilling } from "./billing-history.repository.js";
import { buildMonthlySeries, projectMonthlyDailies } from "./billing-monthly.js";
import { projectBillingPaymentEvents, type BillingSettlementEvent } from "./billing-payment.js";
import { formatCents, parseCents, sumCanonicalMoney, type BillingMoneyRow } from "./billing.money.js";
import type { BillingRow } from "./billing.types.js";
import type { BillingReportQuery, BillingVehiclesQuery } from "./billing.validators.js";

export function billingWindow(query: { from: string; to: string }) {
  const midnight = (civil: Date) => new Date(resolveLegacyWallClock(
    civil.getUTCFullYear(), civil.getUTCMonth() + 1, civil.getUTCDate(), 0, 0, 0, BUSINESS_TIMEZONE,
  ).instantMs);
  const from = midnight(new Date(`${query.from}T00:00:00.000Z`));
  const nextDay = new Date(`${query.to}T00:00:00.000Z`);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  return { gte: from, lt: midnight(nextDay) };
}

const adjustmentOrReversal: Prisma.ImpoundProcessWhereInput[] = [
  { charges: { some: { kind: "ADJUSTMENT" } } },
  { settlement_reversals: { some: {} } },
];

export function billingChargeWhere(tenantId: string, scope: EffectiveUserAccessScope, query: BillingVehiclesQuery) {
  const window = billingWindow(query);
  const process: Prisma.ImpoundProcessWhereInput = {
    ...(scope.organizationWide ? (query.yardId ? { yard_id: query.yardId } : {}) : {
      yard_id: { in: [...scope.yardIds].filter((id) => !query.yardId || id === query.yardId) },
    }),
    ...(query.branchId ? { branch_id: query.branchId } : {}),
    ...(query.situation === "auctioned" ? { status: { in: ["AUCTIONED", "AUCTION_CLOSED"] } } : {}),
    ...(query.situation === "released" ? { status: { in: ["RELEASED", "RELEASED_FOR_REPAIR"] } } : {}),
    ...(query.situation === "in_custody" ? { status: { in: ["ACTIVE_CUSTODY", "RECEPTION", "JUDICIAL_HOLD", "AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED", "AUCTIONED", "AUCTION_CLOSED"] } } : {}),
    ...(query.withAdjustment === true ? { OR: adjustmentOrReversal } : {}),
    ...(query.withAdjustment === false ? { NOT: adjustmentOrReversal } : {}),
    ...(query.orderBy === "entry" ? { entered_at: window } : {}),
    ...(query.orderBy === "exit" ? { releases: { some: { status: "COMPLETED", released_at: window } } } : {}),
  };
  return { tenant_id: tenantId, ...(Object.keys(process).length ? { process } : {}) };
}

export class PrismaBillingSource {
  constructor(private readonly client: PrismaClient, private readonly cutoverDate?: string) {}

  listHistorical(tenantId: string, scope: EffectiveUserAccessScope, query: BillingVehiclesQuery) {
    return listHistoricalVehicleBilling(this.client, tenantId, scope, query, this.cutoverDate);
  }

  listHistoricalServices(tenantId: string, scope: EffectiveUserAccessScope, query: Extract<BillingReportQuery, {view:"services"}>) {
    return listHistoricalVehicleBilling(this.client, tenantId, scope, {...query,view:"vehicles"}, this.cutoverDate, {serviceCatalogId:query.serviceCatalogId});
  }

  async countHistoricalServicesForReview(tenantId: string, scope: EffectiveUserAccessScope, query: Extract<BillingReportQuery, { view: "services" }>) {
    const { from, to, yardId, branchId } = query;
    const report = await listHistoricalVehicleBilling(
      this.client, tenantId, scope, { view: "vehicles", from, to, yardId, branchId },
      this.cutoverDate, { reviewOnly: true },
    );
    return report.pendingReviewCount;
  }

  async listMonthlySeries(tenantId: string, scope: EffectiveUserAccessScope, query: Extract<BillingReportQuery, { view: "monthly_dailies" }>) {
    const months = buildMonthlySeries(query.competence, []);
    const first = new Date(`${months[0].competence}-01T00:00:00.000Z`);
    const end = new Date(`${query.competence}-01T00:00:00.000Z`);
    end.setUTCMonth(end.getUTCMonth() + 1);
    const scopeWhere = billingChargeWhere(tenantId, scope, { view: "vehicles", from: query.from, to: query.to, yardId: query.yardId, branchId: query.branchId });
    const { withTenantRls } = await import("../../../database/rls.js");
    return withTenantRls(this.client, tenantId, async (tx) => {
      const select = { id: true, process_id: true, kind: true, ref_date: true, total_amount: true, currency: true, adjustment_of_charge_id: true } as const;
      const base = { tenant_id: tenantId, ...(scopeWhere.process ? { process: scopeWhere.process } : {}) };
      const rows = await tx.processCharge.findMany({ where: { ...base, kind: { in: ["DAILY", "ADJUSTMENT"] }, ref_date: { gte: first, lt: end } }, select });
      const ids = new Set(rows.map((row) => row.id));
      const missing = [...new Set(rows.flatMap((row) => row.adjustment_of_charge_id && !ids.has(row.adjustment_of_charge_id) ? [row.adjustment_of_charge_id] : []))];
      const originals = missing.length ? await tx.processCharge.findMany({ where: { ...base, id: { in: missing }, kind: "DAILY" }, select }) : [];
      const facts = [...rows, ...originals].map((row) => ({ id: row.id, processId: row.process_id, kind: row.kind, refDate: row.ref_date?.toISOString().slice(0, 10) ?? null, amount: row.total_amount.toFixed(2), currency: row.currency, adjustmentOf: row.adjustment_of_charge_id }));
      const selected = months.flatMap(({ competence }) => projectMonthlyDailies(facts, competence).items.map((item) => ({ competence, amount: item.amount, currency: item.currency })));
      return buildMonthlySeries(query.competence, selected);
    });
  }

  async list(tenantId: string, scope: EffectiveUserAccessScope, query: BillingReportQuery): Promise<BillingRow[]> {
    if (query.view === "services" && !query.serviceCatalogId) throw new Error("INVALID_BILLING_QUERY");
    const vehicleQuery: BillingVehiclesQuery = query.view === "vehicles" ? query : {
      view: "vehicles", from: query.from, to: query.to, yardId: query.yardId, branchId: query.branchId,
    };
    const where = billingChargeWhere(tenantId, scope, vehicleQuery);

    return withTenantRls(this.client, tenantId, async (tx) => {
      if (query.view === "monthly_dailies") return listMonthlyDailies(tx, where, query);
      const window = billingWindow(query);
      const order = query.view === "vehicles" && query.orderBy ? query.orderBy : "payment";
      const rows = order === "payment"
        ? await listCashEvents(tx, where, window, query.view === "services" ? query.serviceCatalogId : undefined)
        : await listVehicleCharges(tx, where, window, order);
      if (query.view !== "vehicles" || query.situation !== "settled" || rows.length === 0) return rows;

      const settled = await settledProcesses(tx, where, rows.map((row) => row.processId));
      return rows.filter((row) => settled.has(row.processId));
    });
  }

  async listPaymentSeries(tenantId: string, scope: EffectiveUserAccessScope, query: Exclude<BillingReportQuery, MonthlyQuery>) {
    const competence = query.to.slice(0, 7);
    const [first] = buildMonthlySeries(competence, []);
    const expanded = { ...query, from: `${first.competence}-01` };
    const [current, history] = await Promise.all([
      this.list(tenantId, scope, expanded),
      expanded.view === "vehicles" ? this.listHistorical(tenantId, scope, expanded) : this.listHistoricalServices(tenantId, scope, expanded),
    ]);
    const seriesFacts = [...current, ...(history?.rows ?? [])].flatMap((row) => row.date
      ? [{ competence: row.date.slice(0, 7), amount: row.amount, currency: row.currency }]
      : []);
    return buildMonthlySeries(competence, seriesFacts);
  }

  async recordExport(tenantId: string, actorUserId: string, metadata: Prisma.InputJsonObject) {
    await withTenantRls(this.client, tenantId, async (tx) => {
      await tx.auditLog.create({
        data: { tenant_id: tenantId, actor_user_id: actorUserId, action: "reports.export.completed", entity: "billing_report", metadata },
      });
    });
  }
}

type MonthlyQuery = Extract<BillingReportQuery, { view: "monthly_dailies" }>;
type Window = ReturnType<typeof billingWindow>;
type SourceWhere = ReturnType<typeof billingChargeWhere>;

const processDetailsSelect = {
  removal_document_number: true, owner_name: true,
  yard_id: true, branch_id: true, vehicle_plate: true, vehicle_brand: true, vehicle_model: true, entered_at: true,
  yard: { select: { name: true } },
  branch: { select: { name: true } },
  _count: { select: { charges: { where: { kind: "ADJUSTMENT" } }, settlement_reversals: true } },
  releases: {
    where: { status: "COMPLETED", released_at: { not: null } },
    select: { released_at: true },
    orderBy: { released_at: "desc" },
    take: 1,
  },
} as const satisfies Prisma.ImpoundProcessSelect;

const chargeDetailsSelect = {
  description: true, service_catalog_id: true, kind: true, billing_mode: true,
  quantity: true, unit_amount: true,
  fiscal_documents: {
    where: { status: "CONFIRMED", archived_at: null, number: { not: null } },
    select: { number: true },
    orderBy: { number: "asc" },
  },
} as const satisfies Prisma.ProcessChargeSelect;

function processDetails(process: Prisma.ImpoundProcessGetPayload<{ select: typeof processDetailsSelect }>) {
  return {
    source: "erp" as const,
    yardId: process.yard_id, yardName: process.yard?.name ?? null,
    branchId: process.branch_id, branchName: process.branch?.name ?? null,
    plate: process.vehicle_plate, brand: process.vehicle_brand, model: process.vehicle_model,
    removalDocumentNumber: process.removal_document_number, ownerName: process.owner_name,
    enteredAt: process.entered_at?.toISOString(),
    exitedAt: process.releases[0]?.released_at?.toISOString(),
    adjusted: process._count.charges > 0 || process._count.settlement_reversals > 0,
  };
}

function chargeDetails(charge: Prisma.ProcessChargeGetPayload<{ select: typeof chargeDetailsSelect }>) {
  const numbers = charge.fiscal_documents.flatMap(({ number }) => number?.trim() ? [number] : []);
  return {
    description: charge.description, serviceCatalogId: charge.service_catalog_id,
    chargeType: charge.billing_mode ?? charge.kind, quantity: charge.quantity.toString(),
    unitAmount: charge.unit_amount.toFixed(2),
    ...(numbers.length ? { publicDfeReference: [...new Set(numbers)] } : {}),
  };
}

async function listVehicleCharges(tx: Prisma.TransactionClient, where: SourceWhere, window: Window, order: "entry" | "exit"): Promise<BillingRow[]> {
  const rows = await tx.processCharge.findMany({
    where,
    select: {
      id: true, process_id: true, total_amount: true, currency: true, ...chargeDetailsSelect,
      process: { select: processDetailsSelect },
    },
    orderBy: { id: "asc" },
  });
  return rows.flatMap((row) => {
    const instant = order === "entry" ? row.process.entered_at : row.process.releases[0]?.released_at;
    if (!instant || instant < window.gte || instant >= window.lt) return [];
    return [{
      ...processDetails(row.process), ...chargeDetails(row),
      processId: row.process_id, amount: row.total_amount.toFixed(2), currency: row.currency,
      date: deriveBusinessDate(instant),
    }];
  });
}

async function listCashEvents(
  tx: Prisma.TransactionClient,
  where: SourceWhere,
  window: Window,
  serviceCatalogId?: string,
) {
  const settlements = await tx.impoundManualSettlement.findMany({
    where: {
      ...where,
      ...(serviceCatalogId ? { lines: { some: { charge: { service_catalog_id: serviceCatalogId } } } } : {}),
      OR: [{ paid_at: window }, { reversal: { is: { occurred_at: window } } }],
    },
    select: {
      id: true, process_id: true, amount: true, paid_at: true, receipt_snapshot: true,
      reversal: { select: { occurred_at: true } },
      process: { select: processDetailsSelect },
      lines: {
        ...(serviceCatalogId ? { where: { charge: { service_catalog_id: serviceCatalogId } } } : {}),
        select: { charge_id: true, amount: true, charge: { select: chargeDetailsSelect } },
        orderBy: { id: "asc" },
      },
    },
    orderBy: { id: "asc" },
  });
  const allocations = settlements.flatMap((receipt) => {
    if (!receipt.lines.length && serviceCatalogId) return [];
    const currency = receiptCurrency(receipt.receipt_snapshot);
    const vehicle = processDetails(receipt.process);
    const snapshot = receipt.receipt_snapshot as unknown as Partial<ManualSettlementReceipt>;
    const credits = new Map((snapshot.lines ?? [])
      .filter((line) => line.kind === "ADJUSTMENT" && line.amount.startsWith("-"))
      .map((line) => [line.chargeId, line]));
    const lines = receipt.lines.flatMap<BillingSettlementEvent>((line) => {
      const allocation = {
        processId: receipt.process_id, yardId: receipt.process.yard_id, amount: line.amount.toFixed(2), currency,
        paidAt: receipt.paid_at, reversalAt: receipt.reversal?.occurred_at ?? null,
        details: {
          ...vehicle, ...chargeDetails(line.charge),
          ...(serviceCatalogId && line.charge.kind !== "ADJUSTMENT"
            ? { serviceQuantityFact: { chargeId: line.charge_id, receiptId: receipt.id } }
            : {}),
        },
      };
      const credit = credits.get(line.charge_id);
      return credit ? [allocation, {
        ...allocation,
        amount: credit.amount,
        details: {
          ...vehicle,
          description: credit.description ?? null,
          chargeType: credit.kind,
          serviceCatalogId: line.charge.service_catalog_id,
          adjusted: true,
        },
      }] : [allocation];
    });
    if (!serviceCatalogId && sumCanonicalMoney(lines).total !== receipt.amount.toFixed(2)) {
      throw new ReportError(409, "BILLING_ALLOCATION_MISMATCH", "billing_allocation_mismatch", "A alocação do recebimento diverge do valor recebido.");
    }
    return lines;
  });
  return projectBillingPaymentEvents(allocations, window.gte, window.lt);
}

async function settledProcesses(tx: Prisma.TransactionClient, where: SourceWhere, rowProcessIds: readonly string[]) {
  const processIds = [...new Set(rowProcessIds)];
  const processWhere = { ...where, process_id: { in: processIds } };
  const [charges, receipts] = await Promise.all([
    tx.processCharge.findMany({
      where: processWhere,
      select: { process_id: true, total_amount: true, currency: true },
    }),
    tx.impoundManualSettlement.findMany({
      where: { ...processWhere, reversal: { is: null } },
      select: { process_id: true, amount: true, receipt_snapshot: true, reversal: { select: { occurred_at: true } } },
    }),
  ]);
  const balances = new Map<string, BillingMoneyRow[]>();
  for (const charge of charges) {
    const row = { processId: charge.process_id, amount: charge.total_amount.toFixed(2), currency: charge.currency };
    const balance = balances.get(row.processId);
    if (balance) balance.push(row);
    else balances.set(row.processId, [row]);
  }
  for (const receipt of receipts) {
    if (receipt.reversal) continue;
    const balance = balances.get(receipt.process_id);
    balance?.push({ processId: receipt.process_id, amount: formatCents(-parseCents(receipt.amount.toFixed(2))), currency: receiptCurrency(receipt.receipt_snapshot) });
  }
  return new Set([...balances].flatMap(([processId, lines]) => sumCanonicalMoney(lines).total === "0.00" ? [processId] : []));
}

async function listMonthlyDailies(tx: Prisma.TransactionClient, where: SourceWhere, query: MonthlyQuery): Promise<BillingRow[]> {
  const from = new Date(`${query.from}T00:00:00.000Z`);
  const to = new Date(`${query.to}T00:00:00.000Z`);
  to.setUTCDate(to.getUTCDate() + 1);
  const select = {
    id: true, ref_date: true, process_id: true, total_amount: true,
    currency: true, adjustment_of_charge_id: true, ...chargeDetailsSelect,
    process: { select: { ...processDetailsSelect, vehicle_type: { select: { name: true } } } },
  } as const;
  const rows = await tx.processCharge.findMany({
    where: { ...where, kind: { in: ["DAILY", "ADJUSTMENT"] }, ref_date: { gte: from, lt: to } },
    select, orderBy: [{ ref_date: "asc" }, { id: "asc" }],
  });
  const known = new Set(rows.map((row) => row.id));
  const missing = [...new Set(rows.flatMap((row) => row.adjustment_of_charge_id && !known.has(row.adjustment_of_charge_id)
    ? [row.adjustment_of_charge_id] : []))];
  const originals = missing.length ? await tx.processCharge.findMany({ where: { ...where, id: { in: missing }, kind: "DAILY" }, select }) : [];
  const all = [...rows, ...originals];
  const byId = new Map(all.map((row) => [row.id, row]));
  const projected = projectMonthlyDailies(all.map((row) => ({
    id: row.id, kind: row.kind, refDate: row.ref_date?.toISOString().slice(0, 10) ?? null, processId: row.process_id,
    amount: row.total_amount.toFixed(2), currency: row.currency, adjustmentOf: row.adjustment_of_charge_id,
  })), query.competence);
  return projected.items.map((item) => {
    const row = byId.get(item.id)!;
    return {
      ...processDetails(row.process), ...chargeDetails(row), date: item.refDate ?? undefined,
      vehicleTypeName: row.process.vehicle_type?.name ?? null,
      processId: item.processId, amount: item.amount, currency: item.currency, days: item.kind === "DAILY" ? 1 : 0,
    };
  });
}

function receiptCurrency(snapshot: unknown): string {
  if (typeof snapshot !== "object" || snapshot === null || !("currency" in snapshot) || typeof snapshot.currency !== "string" || !/^[A-Z]{3}$/.test(snapshot.currency)) throw new Error("INVALID_MONEY");
  return snapshot.currency;
}
