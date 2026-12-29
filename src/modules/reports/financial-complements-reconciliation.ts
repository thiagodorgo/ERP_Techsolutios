import type { LegacyReconciliationSnapshot } from "../legacy-import/reconciliation.types.js";
import { parseCents } from "./billing/billing.money.js";
import { FINANCIAL_COMPLEMENTS_MANIFEST as manifest } from "./financial-complements.manifest.js";
import type { buildFinancialResult } from "./report.service.js";
import type { CashFlowProjectionResult } from "./report.types.js";

type TargetAmounts = ReadonlyMap<string, string>;
const namespace = "m13-07";

/** Acrescenta a paridade monetária ao snapshot já produzido para o mesmo recorte. */
export function appendFinancialComplementsParity(
  snapshot: LegacyReconciliationSnapshot,
  sourceCents: ReadonlyMap<string, string>,
  result: ReturnType<typeof buildFinancialResult>,
  flow: CashFlowProjectionResult,
): LegacyReconciliationSnapshot {
  if (result.status !== "complete" || result.held.count !== 0 || flow.currency !== result.currency) {
    throw new Error("financial_complements_incomplete");
  }

  const targetCents = new Map<string, string>();
  const add = (code: string, amount: string) => {
    if (targetCents.has(code)) throw new Error("financial_complements_duplicate_field");
    targetCents.set(code, parseCents(amount).toString());
  };
  const resultCodes = new Set<string>(manifest.result);
  const fixedTotal = "fixed_costs.total";
  const fixedClasses = result.rows.filter(({ code }) => /^fixed_costs\.by_class\.[a-z][a-z0-9_-]{0,47}$/.test(code));
  const resultAmounts = new Map(result.rows.map(({ code, amount }) => [code, amount]));
  if (resultAmounts.size !== result.rows.length || resultAmounts.size !== resultCodes.size + fixedClasses.length) {
    throw new Error("financial_complements_fields_mismatch");
  }
  for (const code of manifest.result) {
    if (code === fixedTotal) {
      for (const fixed of fixedClasses) add(`${namespace}.result.${fixed.code}`, fixed.amount);
    }
    add(`${namespace}.result.${code}`, requireField(resultAmounts, code));
  }

  for (const day of flow.days) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day.date) || day.projectedBalance === null) {
      throw new Error("financial_complements_incomplete");
    }
    const prefix = `${namespace}.cash_flow.${day.date}`;
    for (const { field, key } of manifest.cashFlow) add(`${prefix}.${field}`, day[key]);
    add(`${prefix}.${manifest.cashFlowBalance}`, day.projectedBalance);
  }
  for (const { field, key } of manifest.cashFlow) add(`${namespace}.cash_flow.total.${field}`, flow.totals[key]);

  if (sourceCents.size !== targetCents.size) throw new Error("financial_complements_fields_mismatch");
  const existingCodes = new Set(snapshot.parity.map(({ reportCode }) => reportCode));
  const parity = [...targetCents].map(([reportCode, target]) => {
    if (existingCodes.has(reportCode)) throw new Error("financial_complements_duplicate_field");
    const source = requireField(sourceCents, reportCode);
    if (!/^-?\d+$/.test(source)) throw new Error("financial_complements_invalid_cents");
    return { reportCode, sourceCents: BigInt(source).toString(), targetCents: target };
  });
  return { ...snapshot, parity: [...snapshot.parity, ...parity] };
}

function requireField(fields: TargetAmounts, code: string): string {
  const field = fields.get(code);
  if (field === undefined) throw new Error("financial_complements_fields_mismatch");
  return field;
}
