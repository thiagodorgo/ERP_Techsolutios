export interface BillingVehiclesQuery {
  view: "vehicles";
  from: string;
  to: string;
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
  return { view: "vehicles", from: input.from, to: input.to };
}
