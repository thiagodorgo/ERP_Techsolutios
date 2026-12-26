export interface BillingVehiclesQuery {
  view: "vehicles";
  from: string;
  to: string;
  groupBy?: "vehicle" | "item" | "yard" | "branch";
  orderBy?: "payment" | "exit" | "entry";
  situation?: "settled" | "released" | "auctioned" | "in_custody";
  withAdjustment?: boolean;
}

function isCivilDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function parseBillingReportQuery(input: Record<string, unknown>): BillingVehiclesQuery {
  if (input.tenant_id !== undefined || input.tenantId !== undefined) throw new Error("INVALID_BILLING_QUERY");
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
  return { view: "vehicles", from: input.from, to: input.to, groupBy: input.group_by as BillingVehiclesQuery["groupBy"], orderBy: input.order_by as BillingVehiclesQuery["orderBy"], situation: input.situation as BillingVehiclesQuery["situation"], withAdjustment: input.with_adjustment === undefined ? undefined : input.with_adjustment === "true" };
}
