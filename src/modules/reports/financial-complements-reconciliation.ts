import { BUSINESS_TIMEZONE } from "../../config/business-time.js";
import type { LegacyMoneyCell, LegacyReconciliationSnapshot } from "../legacy-import/reconciliation.types.js";
import { parseCents } from "./billing/billing.money.js";
import { financialComplementsCode, type FinancialComplementsScope } from "./financial-complements.code.js";
import { FINANCIAL_AUDIT_PRINT_MANIFEST, FINANCIAL_COMPLEMENTS_MANIFEST as manifest } from "./financial-complements.manifest.js";
import type { buildFinancialResult } from "./report.financial-result.js";
import type { CashFlowProjectionResult } from "./report.types.js";

type TargetAmounts = ReadonlyMap<string, string>;

/**
 * Acrescenta a paridade monetária ao snapshot já produzido para o mesmo recorte. O código de cada valor leva o período
 * e o recorte. `cells` diz de quais células do acervo cada valor saiu; valor sem composição não pode ser relido depois
 * de abrir, e o portão financeiro não abre com ele.
 */
export function appendFinancialComplementsParity(
  snapshot: LegacyReconciliationSnapshot,
  sourceCents: ReadonlyMap<string, string>,
  result: ReturnType<typeof buildFinancialResult>,
  flow: CashFlowProjectionResult,
  scope: FinancialComplementsScope,
  cells: ReadonlyMap<string, readonly LegacyMoneyCell[]> = new Map(),
): LegacyReconciliationSnapshot {
  if (result.status !== "complete" || result.held.count !== 0 || flow.currency !== result.currency) {
    throw new Error("financial_complements_incomplete");
  }
  if (!coversCashFlowPeriod(flow)) throw new Error("financial_complements_incomplete");

  const resultCode = (field: string) => financialComplementsCode("result", result.competence, scope, field);
  const flowCode = (field: string) => financialComplementsCode("cash_flow", `${flow.period.from}_${flow.period.to}`, scope, field);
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
      for (const fixed of fixedClasses) add(resultCode(fixed.code), fixed.amount);
    }
    add(resultCode(code), requireField(resultAmounts, code));
  }

  for (const day of flow.days) {
    if (day.projectedBalance === null) {
      throw new Error("financial_complements_incomplete");
    }
    for (const { field, key } of manifest.cashFlow) add(flowCode(`${day.date}.${field}`), day[key]);
    add(flowCode(`${day.date}.${manifest.cashFlowBalance}`), day.projectedBalance);
  }
  for (const { field, key } of manifest.cashFlow) add(flowCode(`total.${field}`), flow.totals[key]);

  if (sourceCents.size !== targetCents.size) throw new Error("financial_complements_fields_mismatch");
  const existingCodes = new Set(snapshot.parity.map(({ reportCode }) => reportCode));
  if ([...cells.keys()].some((code) => !targetCents.has(code))) throw new Error("financial_complements_fields_mismatch");
  const parity = [...targetCents].map(([reportCode, target]) => {
    if (existingCodes.has(reportCode)) throw new Error("financial_complements_duplicate_field");
    const source = requireField(sourceCents, reportCode);
    if (!/^-?\d+$/.test(source)) throw new Error("financial_complements_invalid_cents");
    const composition = cells.get(reportCode);
    return { reportCode, sourceCents: BigInt(source).toString(), targetCents: target, ...(composition ? { cells: composition } : {}) };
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
