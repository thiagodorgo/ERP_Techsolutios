import { sumCanonicalMoney } from "./billing.money.js";

export interface MonthlyChargeFact {
  id: string;
  kind: string;
  refDate: string | null;
  processId: string;
  amount: string;
  currency: string;
  adjustmentOf: string | null;
}

/** Callers supply the daily facts needed to identify each adjustment's original charge. */
export function projectMonthlyDailies(facts: readonly MonthlyChargeFact[], competence: string) {
  if (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(competence)) throw new Error("INVALID_BILLING_QUERY");
  const ids = new Set<string>();
  const daily = new Set<string>();
  for (const fact of facts) {
    if (ids.has(fact.id)) throw new Error("DUPLICATE_BILLING_FACT");
    ids.add(fact.id);
    if (fact.kind === "DAILY") daily.add(`${fact.processId}\0${fact.id}`);
  }
  const included = facts.filter((fact) => {
    if (fact.refDate === null) return false;
    const parsed = new Date(`${fact.refDate}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fact.refDate) || Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== fact.refDate) throw new Error("INVALID_BILLING_DATE");
    if (!fact.refDate.startsWith(`${competence}-`)) return false;
    return fact.kind === "DAILY" || (fact.kind === "ADJUSTMENT" && fact.adjustmentOf !== null && daily.has(`${fact.processId}\0${fact.adjustmentOf}`));
  });
  return { days: included.filter((fact) => fact.kind === "DAILY").length, totals: sumCanonicalMoney(included), items: included };
}

export function buildMonthlySeries(competence: string, facts: readonly { competence: string; amount: string; currency: string }[]) {
  if (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(competence)) throw new Error("INVALID_BILLING_QUERY");
  const end = new Date(`${competence}-01T00:00:00.000Z`);
  const months: string[] = [];
  for (let offset = 11; offset >= 0; offset--) {
    const month = new Date(end);
    month.setUTCMonth(month.getUTCMonth() - offset);
    months.push(month.toISOString().slice(0, 7));
  }
  const accepted = facts.filter((fact) => months.includes(fact.competence));
  sumCanonicalMoney(accepted.map((fact) => ({ ...fact, processId: "series" })));
  // Cada mês leva a própria moeda; mês sem movimento não tem moeda (null), e a tela não inventa uma.
  return months.map((month) => {
    const { total, currency } = sumCanonicalMoney(accepted.filter((fact) => fact.competence === month).map((fact) => ({ ...fact, processId: "series" })));
    return { competence: month, total, currency };
  });
}
