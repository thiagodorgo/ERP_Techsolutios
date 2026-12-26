export interface BillingVehiclesQuery {
  view: "vehicles";
  yardId?: string;
  branchId?: string;
  from: string;
  to: string;
  groupBy?: "vehicle" | "item" | "yard" | "branch";
  orderBy?: "payment" | "exit" | "entry";
  situation?: "settled" | "released" | "auctioned" | "in_custody";
  withAdjustment?: boolean;
}

type BillingPeriodQuery = {
  from: string;
  to: string;
  yardId?: string;
  branchId?: string;
};
export type BillingReportQuery = BillingVehiclesQuery | (BillingPeriodQuery & (
  | { view: "monthly_dailies"; competence: string }
  | { view: "services"; serviceCatalogId: string }
));

function isCivilDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function parseBillingReportQuery(input: Record<string, unknown>): BillingReportQuery {
  if (input.tenant_id !== undefined || input.tenantId !== undefined) throw new Error("INVALID_BILLING_QUERY");
  if (input.view === "monthly_dailies" || input.view === "services") {
    let from = input.from;
    let to = input.to;
    if (input.view === "monthly_dailies") {
      if (typeof input.competence !== "string" || !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(input.competence)) throw new Error("INVALID_BILLING_QUERY");
      from = `${input.competence}-01`;
      const end = new Date(`${from}T00:00:00.000Z`);
      end.setUTCMonth(end.getUTCMonth() + 1);
      end.setUTCDate(0);
      to = end.toISOString().slice(0, 10);
      if ((input.from !== undefined && input.from !== from) || (input.to !== undefined && input.to !== to)) throw new Error("INVALID_BILLING_QUERY");
    }
    const common = parseBillingReportQuery({ view: "vehicles", from, to, yard_id: input.yard_id, yardId: input.yardId, branch_id: input.branch_id, branchId: input.branchId });
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (input.view === "services" && (typeof input.service_catalog_id !== "string" || !uuid.test(input.service_catalog_id))) throw new Error("INVALID_BILLING_QUERY");
    const period = { from: common.from, to: common.to, ...(common.yardId ? { yardId: common.yardId } : {}), ...(common.branchId ? { branchId: common.branchId } : {}) };
    return input.view === "monthly_dailies" ? { ...period, view: "monthly_dailies", competence: input.competence as string } : { ...period, view: "services", serviceCatalogId: input.service_catalog_id as string };
  }
  if (input.view !== "vehicles" || !isCivilDate(input.from) || !isCivilDate(input.to) || input.from > input.to) {
    throw new Error("INVALID_BILLING_QUERY");
  }
  const groups = ["vehicle", "item", "yard", "branch"] as const;
  const orders = ["payment", "exit", "entry"] as const;
  if (input.group_by !== undefined && !groups.includes(input.group_by as typeof groups[number])) throw new Error("INVALID_BILLING_QUERY");
  if (input.order_by !== undefined && !orders.includes(input.order_by as typeof orders[number])) throw new Error("INVALID_BILLING_QUERY");
  const situations = ["settled", "released", "auctioned", "in_custody"] as const;
  if (input.situation !== undefined && !situations.includes(input.situation as typeof situations[number])) throw new Error("INVALID_BILLING_QUERY");
  if (input.with_adjustment !== undefined && input.with_adjustment !== "true" && input.with_adjustment !== "false") throw new Error("INVALID_BILLING_QUERY");
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if ((input.yard_id !== undefined && input.yardId !== undefined && input.yard_id !== input.yardId) || (input.branch_id !== undefined && input.branchId !== undefined && input.branch_id !== input.branchId)) throw new Error("INVALID_BILLING_QUERY");
  const yardId = input.yard_id ?? input.yardId;
  const branchId = input.branch_id ?? input.branchId;
  for (const value of [yardId, branchId]) if (value !== undefined && (typeof value !== "string" || !uuid.test(value))) throw new Error("INVALID_BILLING_QUERY");
  return { view: "vehicles", from: input.from, to: input.to, yardId: yardId as string | undefined, branchId: branchId as string | undefined, groupBy: input.group_by as BillingVehiclesQuery["groupBy"], orderBy: input.order_by as BillingVehiclesQuery["orderBy"], situation: input.situation as BillingVehiclesQuery["situation"], withAdjustment: input.with_adjustment === undefined ? undefined : input.with_adjustment === "true" };
}
