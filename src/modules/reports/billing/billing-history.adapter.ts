/** Unknown historical schemas must never be silently included in financial totals. */
export function projectHistoricalBillingRecord(_record: {
  sourceTable: string;
  payload: unknown;
  recordClass: string;
  periodState: string;
}): { kind: "pending_review" } {
  return { kind: "pending_review" };
}
