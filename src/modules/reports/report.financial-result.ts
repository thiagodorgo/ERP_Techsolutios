import { formatCents } from "./billing/billing.money.js";
import type { FinancialResultEffect, FinancialResultPolicy, FinancialResultRow, FinancialResultScope } from "./report.types.js";

// Cálculo puro do resultado do mês: sem banco nem configuração do servidor, como `report.cash-flow.ts`.
type FinancialResultRevenue = "removal" | "daily" | "auction";

export function buildFinancialResultPredicate(scope: FinancialResultScope): (effect: FinancialResultEffect) => boolean {
  return (effect) => effect.tenantId === scope.tenantId && scope.yardIds.has(effect.yardId)
    && effect.competence === scope.competence && effect.currency === scope.currency
    && (scope.branchId === undefined || effect.branchId === scope.branchId)
    && (scope.reach === undefined || scope.reach.yardIds.has(effect.yardId)
      || (effect.branchId !== undefined && scope.reach.branchIds.has(effect.branchId)));
}

/**
 * Calcula sobre efeitos canônicos já consolidados pelo produtor, um por chave.
 * Os pátios e o fechamento devem vir da mesma seleção autorizada no servidor.
 */
export function buildFinancialResult(
  scope: FinancialResultScope,
  effects: readonly FinancialResultEffect[],
  policy: FinancialResultPolicy,
  expectedNetCents?: bigint,
) {
  const revenueByKind: Record<FinancialResultRevenue, bigint> = { removal: 0n, daily: 0n, auction: 0n };
  const fixedByClass = new Map<string, { readonly label: string; cents: bigint }>();
  const seen = new Set<string>();
  let variableCosts = 0n;
  let fixedCosts = 0n;
  let heldCount = 0;
  let heldCents = 0n;
  let liveRows = 0;
  let historicalRows = 0;

  for (const effect of effects.filter(buildFinancialResultPredicate(scope))) {
    if (effect.kind === "other_revenue") continue;
    if (seen.has(effect.key)) throw new Error("duplicate_financial_result_effect");
    seen.add(effect.key);

    const classification = effect.kind === "cost" && effect.classificationKey !== undefined && !effect.held
      ? policy.classifyCost(effect.classificationKey)
      : undefined;
    if (effect.held || (effect.kind === "cost" && !classification)
      || (effect.kind === "auction" && !policy.isAuctionReceived(effect.key))) {
      heldCount++;
      heldCents += effect.cents;
      continue;
    }

    if (effect.kind !== "cost") {
      revenueByKind[effect.kind] += effect.cents;
    } else if (classification?.kind === "fixed") {
      const existing = fixedByClass.get(classification.code);
      if (existing && existing.label !== classification.label) throw new Error("inconsistent_financial_result_classification");
      fixedByClass.set(classification.code, {
        label: classification.label,
        cents: (existing?.cents ?? 0n) + effect.cents,
      });
      fixedCosts += effect.cents;
    } else {
      variableCosts += effect.cents;
    }

    if (effect.source === "live") liveRows++;
    else historicalRows++;
  }

  const revenue = revenueByKind.removal + revenueByKind.daily + revenueByKind.auction;
  const grossResult = revenue - variableCosts;
  const netResult = grossResult - fixedCosts;
  const rows: FinancialResultRow[] = [
    { code: "revenue.removal", group: "revenue", label: "Remoção", amount: formatCents(revenueByKind.removal) },
    { code: "revenue.daily", group: "revenue", label: "Diárias", amount: formatCents(revenueByKind.daily) },
    { code: "revenue.auction", group: "revenue", label: "Leilão", amount: formatCents(revenueByKind.auction) },
    { code: "variable_costs.total", group: "variable_cost", label: "Custos variáveis", amount: formatCents(variableCosts) },
    { code: "gross_result", group: "gross_result", label: "Lucro bruto", amount: formatCents(grossResult) },
    ...[...fixedByClass.keys()].sort().map((code): FinancialResultRow => {
      const row = fixedByClass.get(code)!;
      return { code: `fixed_costs.by_class.${code}`, group: "fixed_cost", label: row.label, amount: formatCents(row.cents) };
    }),
    { code: "fixed_costs.total", group: "fixed_cost", label: "Custos fixos", amount: formatCents(fixedCosts) },
    { code: "net_result", group: "net_result", label: "Lucro líquido", amount: formatCents(netResult) },
  ];
  const difference = expectedNetCents === undefined ? null : netResult - expectedNetCents;
  const close = difference === null || expectedNetCents === undefined
    ? { status: "open" as const, expectedNet: null, reportNet: formatCents(netResult), difference: null, matches: null }
    : { status: "closed" as const, expectedNet: formatCents(expectedNetCents), reportNet: formatCents(netResult),
        difference: formatCents(difference), matches: difference === 0n };
  const status = heldCount > 0 ? "classification_pending" as const
    : close.matches === false ? "close_mismatch" as const : "complete" as const;

  return {
    competence: scope.competence, currency: scope.currency, status, rows, close,
    totals: {
      revenue: formatCents(revenue), variableCosts: formatCents(variableCosts), grossResult: formatCents(grossResult),
      fixedCosts: formatCents(fixedCosts), netResult: formatCents(netResult),
    },
    held: { count: heldCount, amount: formatCents(heldCents) },
    lineage: { liveRows, historicalRows, reportVersion: "financial_result@1" },
  };
}
