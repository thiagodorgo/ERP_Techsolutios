import { BUSINESS_TIMEZONE } from "../../../config/business-time.js";
import { resolveLegacyWallClock } from "../../legacy-import/legacy-wall-clock.js";
import type { EffectiveUserAccessScope } from "../../core-saas/access-scope/user-access-scope.js";
import type { BillingReportQuery, BillingVehiclesQuery } from "./billing.validators.js";
import { projectBillingPaymentEvents } from "./billing-payment.js";
import { buildMonthlySeries, projectMonthlyDailies } from "./billing-monthly.js";
import { sumCanonicalMoney } from "./billing.money.js";

// Os limites do perÃƒÂ­odo sÃƒÂ£o dias civis de SÃƒÂ£o Paulo, inclusive em horÃƒÂ¡rios de verÃƒÂ£o histÃƒÂ³ricos.
export function billingChargeWhere(tenantId: string, scope: EffectiveUserAccessScope, query: BillingVehiclesQuery) {
  const midnight = (civil: Date) => new Date(resolveLegacyWallClock(civil.getUTCFullYear(), civil.getUTCMonth() + 1, civil.getUTCDate(), 0, 0, 0, BUSINESS_TIMEZONE).instantMs);
  const from = midnight(new Date(`${query.from}T00:00:00.000Z`));
  const nextDay = new Date(`${query.to}T00:00:00.000Z`);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  const to = midnight(nextDay);
  const window = { gte: from, lt: to };
  const process = {
    ...(scope.organizationWide ? (query.yardId ? { yard_id: query.yardId } : {}) : { yard_id: { in: query.yardId ? [...scope.yardIds].filter((id) => id === query.yardId) : [...scope.yardIds] } }),
    ...(query.branchId ? { branch_id: query.branchId } : {}),
    ...(query.situation === "auctioned" ? { status: { in: ["AUCTIONED", "AUCTION_CLOSED"] } } : {}),
    ...(query.situation === "released" ? { status: { in: ["RELEASED", "RELEASED_FOR_REPAIR"] } } : {}),
    ...(query.situation === "in_custody" ? { status: { in: ["ACTIVE_CUSTODY", "RECEPTION", "JUDICIAL_HOLD", "AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED", "AUCTIONED", "AUCTION_CLOSED"] } } : {}),
    ...(query.withAdjustment === undefined ? {} : { charges: query.withAdjustment ? { some: { kind: "ADJUSTMENT" } } : { none: { kind: "ADJUSTMENT" } } }),
    ...(query.orderBy === "entry" ? { entered_at: window } : {}),
    ...(query.orderBy === "exit" ? { releases: { some: { status: "COMPLETED", released_at: window } } } : {}),
  };
  return { tenant_id: tenantId, ...(Object.keys(process).length ? { process } : {}), ...(query.orderBy === "entry" || query.orderBy === "exit" ? {} : { settled_at: window }) };
}

export class PrismaBillingSource {
  constructor(private readonly client: import("@prisma/client").PrismaClient) {}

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

  async list(tenantId: string, scope: EffectiveUserAccessScope, query: BillingReportQuery) {
    if (query.view === "vehicles" && (query.groupBy || (query.situation && query.situation !== "released" && query.situation !== "in_custody" && query.situation !== "auctioned" && query.situation !== "settled"))) throw new Error("BILLING_FILTER_NOT_IMPLEMENTED");
    if (query.view === "vehicles" && query.situation === "settled" && (query.orderBy === "entry" || query.orderBy === "exit")) throw new Error("BILLING_FILTER_NOT_IMPLEMENTED");
    if (query.view === "services" && !query.serviceCatalogId) throw new Error("INVALID_BILLING_QUERY");
    const { withTenantRls } = await import("../../../database/rls.js");
    return withTenantRls(this.client, tenantId, async (tx) => {
      const vehicleQuery: BillingVehiclesQuery = query.view === "vehicles" ? query : { view: "vehicles", from: query.from, to: query.to, yardId: query.yardId, branchId: query.branchId };
      const where = billingChargeWhere(tenantId, scope, vehicleQuery);
      if (query.view === "monthly_dailies") {
        const from = new Date(`${query.from}T00:00:00.000Z`);
        const to = new Date(`${query.to}T00:00:00.000Z`);
        to.setUTCDate(to.getUTCDate() + 1);
        const select = { id: true, kind: true, ref_date: true, process_id: true, total_amount: true, currency: true, adjustment_of_charge_id: true, process: { select: { yard_id: true } } } as const;
        const rows = await tx.processCharge.findMany({
          where: { tenant_id: tenantId, ...(where.process ? { process: where.process } : {}), kind: { in: ["DAILY", "ADJUSTMENT"] }, ref_date: { gte: from, lt: to } },
          select, orderBy: [{ ref_date: "asc" }, { id: "asc" }],
        });
        const known = new Set(rows.map((row) => row.id));
        const missing = [...new Set(rows.flatMap((row) => row.adjustment_of_charge_id && !known.has(row.adjustment_of_charge_id) ? [row.adjustment_of_charge_id] : []))];
        const originals = missing.length ? await tx.processCharge.findMany({ where: { tenant_id: tenantId, ...(where.process ? { process: where.process } : {}), id: { in: missing }, kind: "DAILY" }, select }) : [];
        const all = [...rows, ...originals];
        const yards = new Map(all.map((row) => [row.id, row.process.yard_id]));
        const projected = projectMonthlyDailies(all.map((row) => ({ id: row.id, kind: row.kind, refDate: row.ref_date?.toISOString().slice(0, 10) ?? null, processId: row.process_id, amount: row.total_amount.toFixed(2), currency: row.currency, adjustmentOf: row.adjustment_of_charge_id })), query.competence);
        return projected.items.map((row) => ({ processId: row.processId, amount: row.amount, currency: row.currency, yardId: yards.get(row.id) ?? null }));
      }
      if (query.view === "services") {
        const window = where.settled_at!;
        const settlements = await tx.impoundManualSettlement.findMany({
          where: { tenant_id: tenantId, ...(where.process ? { process: where.process } : {}), OR: [{ paid_at: window }, { reversal: { is: { occurred_at: window } } }] },
          select: { process_id: true, paid_at: true, receipt_snapshot: true, reversal: { select: { occurred_at: true } }, process: { select: { yard_id: true } }, lines: { where: { charge: { service_catalog_id: query.serviceCatalogId } }, select: { amount: true } } },
        });
        return projectBillingPaymentEvents(settlements.flatMap((row) => row.lines.map((line) => ({
          processId: row.process_id, yardId: row.process.yard_id, amount: line.amount.toFixed(2), currency: receiptCurrency(row.receipt_snapshot), paidAt: row.paid_at, reversalAt: row.reversal?.occurred_at ?? null,
        }))), window.gte, window.lt);
      }
      if (query.orderBy === undefined || query.orderBy === "payment") {
        const window = where.settled_at!;
        const settlements = await tx.impoundManualSettlement.findMany({
          where: {
            tenant_id: tenantId,
            ...(where.process ? { process: where.process } : {}),
            OR: [{ paid_at: window }, { reversal: { is: { occurred_at: window } } }],
          },
          select: { process_id: true, amount: true, paid_at: true, receipt_snapshot: true, reversal: { select: { occurred_at: true } }, process: { select: { yard_id: true } } },
        });
        let events = projectBillingPaymentEvents(settlements.map((row) => ({
          processId: row.process_id, yardId: row.process.yard_id, amount: row.amount.toFixed(2), currency: receiptCurrency(row.receipt_snapshot), paidAt: row.paid_at, reversalAt: row.reversal?.occurred_at ?? null,
        })), window.gte, window.lt);
        if (query.situation === "settled" && events.length) {
          const processIds = [...new Set(events.map((row) => row.processId))];
          const [charges, receipts] = await Promise.all([
            tx.processCharge.findMany({ where: { tenant_id: tenantId, process_id: { in: processIds }, ...(where.process ? { process: where.process } : {}) }, select: { process_id: true, total_amount: true, currency: true } }),
            tx.impoundManualSettlement.findMany({ where: { tenant_id: tenantId, process_id: { in: processIds }, ...(where.process ? { process: where.process } : {}), reversal: { is: null } }, select: { process_id: true, amount: true, receipt_snapshot: true, reversal: { select: { occurred_at: true } } } }),
          ]);
          const settled = new Set(processIds.filter((processId) => {
            const debt = charges.filter((row) => row.process_id === processId).map((row) => ({ processId, amount: row.total_amount.toFixed(2), currency: row.currency }));
            const payments = receipts.filter((row) => row.process_id === processId && !row.reversal).map((row) => ({ processId, amount: row.amount.toFixed(2) === "0.00" ? "0.00" : `-${row.amount.toFixed(2)}`, currency: receiptCurrency(row.receipt_snapshot) }));
            return debt.length > 0 && sumCanonicalMoney([...debt, ...payments]).total === "0.00";
          }));
          events = events.filter((row) => settled.has(row.processId));
        }
        return events;
      }
      const rows = await tx.processCharge.findMany({
        where,
        select: { id: true, settled_at: true, process_id: true, total_amount: true, currency: true, process: { select: { yard_id: true, entered_at: true, releases: { where: { status: "COMPLETED", ...(query.orderBy === "exit" ? { released_at: where.process?.releases?.some.released_at } : {}) }, select: { released_at: true }, orderBy: { released_at: "asc" }, take: 1 } } } },
        orderBy: [{ settled_at: "asc" }, { id: "asc" }],
      });
      if (query.orderBy === "entry" || query.orderBy === "exit") {
        const dateOf = (row: typeof rows[number]) => query.orderBy === "entry" ? row.process.entered_at : row.process.releases[0]?.released_at;
        rows.sort((a, b) => (dateOf(a)?.getTime() ?? 0) - (dateOf(b)?.getTime() ?? 0) || a.id.localeCompare(b.id));
      }
      return rows.map((row) => ({ processId: row.process_id, amount: row.total_amount.toFixed(2), currency: row.currency, yardId: row.process.yard_id }));
    });
  }
}

function receiptCurrency(snapshot: unknown): string {
  if (typeof snapshot !== "object" || snapshot === null || !("currency" in snapshot) || typeof snapshot.currency !== "string" || !/^[A-Z]{3}$/.test(snapshot.currency)) throw new Error("INVALID_MONEY");
  return snapshot.currency;
}
