import { BUSINESS_TIMEZONE } from "../../config/business-time.js";
import type { LegacyReconciliationSnapshot } from "../legacy-import/reconciliation.types.js";
import { parseCents } from "./billing/billing.money.js";
import { FINANCIAL_AUDIT_PRINT_MANIFEST, FINANCIAL_COMPLEMENTS_MANIFEST as manifest } from "./financial-complements.manifest.js";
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
  if (!coversCashFlowPeriod(flow)) throw new Error("financial_complements_incomplete");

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
    if (day.projectedBalance === null) {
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

function coversCashFlowPeriod({ days, period }: CashFlowProjectionResult): boolean {
  const { from, to, timezone } = period;
  if (timezone !== BUSINESS_TIMEZONE) return false;
  if (days[0]?.date !== from || days.at(-1)?.date !== to) return false;

  const expectedDate = new Date(`${from}T00:00:00Z`);
  return Number.isFinite(expectedDate.getTime()) && days.every(({ date }) => {
    const matches = date === expectedDate.toISOString().slice(0, 10);
    expectedDate.setUTCDate(expectedDate.getUTCDate() + 1);
    return matches;
  });
}

function requireField(fields: TargetAmounts, code: string): string {
  const field = fields.get(code);
  if (field === undefined) throw new Error("financial_complements_fields_mismatch");
  return field;
}


type FinancialAuditPrintEvidence = {
  readonly fields: readonly string[];
  /** Ordinais da correspondência aprovada entre grupos, no mesmo período e recorte. */
  readonly countByGroup: ReadonlyMap<number, number>;
  readonly total: number;
};

/** Compara a estrutura e as contagens da folha sem publicar identificadores de colaborador. */
export function reconcileFinancialAuditPrint(
  source: FinancialAuditPrintEvidence,
  target: FinancialAuditPrintEvidence,
) {
  validateFinancialAuditPrintCounts(source);
  validateFinancialAuditPrintCounts(target);

  const { version, fields } = FINANCIAL_AUDIT_PRINT_MANIFEST;
  const fieldOrderMatches = [source, target].every((report) =>
    report.fields.length === fields.length && fields.every((field, index) => report.fields[index] === field));
  const groups = new Set([...source.countByGroup.keys(), ...target.countByGroup.keys()]);
  let differentGroupCount = 0;
  for (const group of groups) {
    if (source.countByGroup.get(group) !== target.countByGroup.get(group)) differentGroupCount++;
  }
  const totalMatches = source.total === target.total;
  return {
    version,
    matches: fieldOrderMatches && differentGroupCount === 0 && totalMatches,
    fieldOrderMatches,
    differentGroupCount,
    totalMatches,
  };
}

function validateFinancialAuditPrintCounts(evidence: FinancialAuditPrintEvidence): void {
  let sum = 0;
  for (const [group, count] of evidence.countByGroup) {
    if (!Number.isSafeInteger(group) || group < 0 || !Number.isSafeInteger(count) || count < 1) {
      throw new Error("financial_audit_print_invalid_count");
    }
    sum += count;
  }
  if (!Number.isSafeInteger(evidence.total) || evidence.total !== sum) {
    throw new Error("financial_audit_print_invalid_count");
  }
}
