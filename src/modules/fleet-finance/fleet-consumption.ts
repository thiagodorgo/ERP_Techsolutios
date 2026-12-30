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
  | { readonly sourceType: "expense_report_item"; readonly amountCents: number; readonly fuelLogId?: string; readonly toll?: boolean }
  | { readonly sourceType: "fine" | "insurance_policy"; readonly amountCents: number }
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
      case "fine":
      case "insurance_policy":
      case "driver_recovery":
        return [consumptionLine(source, source.amountCents)];
      case "damage":
      case "purchase_order_receipt":
      case "financial_title":
        return [];
    }
  });
}

const COST_LABELS = {
  fuel_log: "Abastecimento",
  maintenance_order: "Manutenção",
  fine: "Multa",
  insurance_policy: "Seguro",
  toll: "Pedágio",
  expense_report_item: "Despesa de viagem",
} as const;

type CostType = keyof typeof COST_LABELS;

export function fleetCostDetails(sources: readonly FleetConsumptionSource[]) {
  const tolls = new Set(sources.flatMap((source) => source.sourceType === "expense_report_item" && source.toll ? [source.sourceId] : []));
  const amounts = new Map<CostType, number>();
  const lines = classifyFleetConsumption(sources).flatMap((line) => {
    if (line.sourceType === "driver_recovery") return [];
    const id: CostType = line.sourceType === "expense_report_item" && tolls.has(line.sourceId) ? "toll" : line.sourceType;
    amounts.set(id, (amounts.get(id) ?? 0) + line.amountCents);
    return [{ ...line, label: COST_LABELS[id] }];
  });
  const byType = (Object.keys(COST_LABELS) as CostType[]).flatMap((id) => {
    const costCents = amounts.get(id);
    return costCents === undefined ? [] : [{ id, label: COST_LABELS[id], costCents }];
  });
  return { byType, lines };
}

type Totals = { costCents: number; recoveredCents: number; netCents: number };
type Group = Totals & Pick<FleetConsumptionLine, "month" | "vehicleId" | "yardId">;

export function groupFleetCost(
  groups: readonly Group[],
  dimension: "vehicleId" | "yardId",
  labels: ReadonlyMap<string, string>,
) {
  const grouped = new Map<string | null, Totals>();
  for (const row of groups) {
    const id = row[dimension];
    const group = grouped.get(id) ?? { costCents: 0, recoveredCents: 0, netCents: 0 };
    group.costCents += row.costCents;
    group.recoveredCents += row.recoveredCents;
    group.netCents += row.netCents;
    grouped.set(id, group);
  }
  return Array.from(grouped, ([id, totals]) => ({
    id,
    label: (id && labels.get(id)) || (dimension === "yardId" ? "Sem pátio registrado" : "Viatura não identificada"),
    ...totals,
  })).sort((left, right) => right.costCents - left.costCents || left.label.localeCompare(right.label, "pt-BR"));
}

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
