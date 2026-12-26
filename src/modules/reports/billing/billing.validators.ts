export interface BillingVehiclesQuery {
  view: "vehicles";
  from: string;
  to: string;
  groupBy?: "vehicle" | "item" | "yard" | "branch";
  orderBy?: "payment" | "exit" | "entry";
}

function isCivilDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function parseBillingReportQuery(input: Record<string, unknown>): BillingVehiclesQuery {
  if (input.view !== "vehicles" || !isCivilDate(input.from) || !isCivilDate(input.to) || input.from > input.to) {
    throw new Error("INVALID_BILLING_QUERY");
  }
  const groups = ["vehicle", "item", "yard", "branch"] as const;
  const orders = ["payment", "exit", "entry"] as const;
  if (input.group_by !== undefined && !groups.includes(input.group_by as typeof groups[number])) throw new Error("INVALID_BILLING_QUERY");
  if (input.order_by !== undefined && !orders.includes(input.order_by as typeof orders[number])) throw new Error("INVALID_BILLING_QUERY");
  return { view: "vehicles", from: input.from, to: input.to, groupBy: input.group_by as BillingVehiclesQuery["groupBy"], orderBy: input.order_by as BillingVehiclesQuery["orderBy"] };
}
