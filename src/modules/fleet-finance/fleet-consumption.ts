import { deriveCompetencia } from "../../config/business-time.js";

type SourceIdentity = { readonly sourceId: string };

type VehicleExpense = SourceIdentity & {
  readonly incurredAt: Date;
  readonly vehicleId: string;
  readonly yardId: string | null;
};

type ConsumptionExpense = VehicleExpense & (
  | {
      readonly sourceType: "fuel_log";
      readonly fuelOrigin: "external_station" | "own_tank" | "expense_report";
      /** No tanque próprio, é o valor da saída do estoque no abastecimento. */
      readonly amountCents: number;
    }
  | {
      readonly sourceType: "maintenance_order";
      readonly serviceCents: number;
      readonly purchasedPartsCents: number;
      readonly stockPartsUsedCents: number;
    }
  | { readonly sourceType: "expense_report_item"; readonly amountCents: number; readonly fuelLogId?: string }
  | { readonly sourceType: "driver_recovery"; readonly amountCents: number }
);

type DamageCostSource = {
  readonly sourceType: "maintenance_order" | "expense_report_item";
  readonly sourceId: string;
};

/** Origens normalizadas de uma organização já autorizada, com valores em centavos inteiros. */
export type FleetConsumptionSource = ConsumptionExpense | (SourceIdentity & (
  | { readonly sourceType: "damage"; readonly costSource: DamageCostSource; readonly amountCents: number }
  | { readonly sourceType: "purchase_order_receipt"; readonly amountCents: number }
  | { readonly sourceType: "financial_title"; readonly originalSource: SourceIdentity & { readonly sourceType: string }; readonly amountCents: number }
));

export type FleetConsumptionLine = {
  readonly sourceType: ConsumptionExpense["sourceType"];
  readonly sourceId: string;
  readonly month: string;
  readonly vehicleId: string;
  readonly yardId: string | null;
  readonly category: "cost" | "recovered";
  readonly amountCents: number;
};

function consumptionLine(expense: ConsumptionExpense, amountCents: number): FleetConsumptionLine {
  return {
    sourceType: expense.sourceType,
    sourceId: expense.sourceId,
    month: deriveCompetencia(expense.incurredAt),
    vehicleId: expense.vehicleId,
    yardId: expense.yardId,
    category: expense.sourceType === "driver_recovery" ? "recovered" : "cost",
    amountCents,
  };
}

/** Classifica cada gasto na origem efetiva, com as dimensões do próprio lançamento. */
export function classifyFleetConsumption(sources: readonly FleetConsumptionSource[]): FleetConsumptionLine[] {
  return sources.flatMap((source) => {
    switch (source.sourceType) {
      case "maintenance_order":
        return [consumptionLine(source, source.serviceCents + source.purchasedPartsCents + source.stockPartsUsedCents)];
      case "expense_report_item":
        // O abastecimento conserva o custo mesmo quando o RDV aparece em outro recorte.
        return source.fuelLogId === undefined ? [consumptionLine(source, source.amountCents)] : [];
      case "fuel_log":
      case "driver_recovery":
        return [consumptionLine(source, source.amountCents)];
      case "damage":
      case "purchase_order_receipt":
      case "financial_title":
        return [];
    }
  });
}

type Totals = { costCents: number; recoveredCents: number; netCents: number };
type Group = Totals & Pick<FleetConsumptionLine, "month" | "vehicleId" | "yardId">;

export function summarizeFleetConsumption(sources: readonly FleetConsumptionSource[]) {
  const groups = new Map<string, Group>();
  const totals = { costCents: 0, recoveredCents: 0, netCents: 0 };
  for (const line of classifyFleetConsumption(sources)) {
    const { month, vehicleId, yardId } = line;
    const key = JSON.stringify([month, vehicleId, yardId]);
    let group = groups.get(key);
    if (!group) {
      group = { month, vehicleId, yardId, costCents: 0, recoveredCents: 0, netCents: 0 };
      groups.set(key, group);
    }
    const field = line.category === "cost" ? "costCents" : "recoveredCents";
    group[field] += line.amountCents;
    totals[field] += line.amountCents;
    group.netCents = group.costCents - group.recoveredCents;
  }
  totals.netCents = totals.costCents - totals.recoveredCents;
  return { ...totals, groups: [...groups.values()] };
}
