// B-61 — lançamento estornado e o contra-lançamento dele se anulam: somar os dois infla entradas E saídas do mês.
// Só sai o par do MESMO mês. Estorno feito em outro mês conta no mês em que aconteceu, para não mudar um mês já
// apurado. Estorno cujo original não veio na leitura também fica. O saldo da conta não passa por aqui.
export type ReversibleRow = { readonly id?: string; readonly reversalOf?: string | null; readonly competencia?: string };

export function withoutReversedPairs<T extends ReversibleRow>(rows: readonly T[]): T[] {
  const byId = new Map<string, T>();
  for (const row of rows) if (row.id !== undefined) byId.set(row.id, row);
  const cancelled = new Set<T>();
  for (const row of rows) {
    if (row.reversalOf == null) continue;
    const original = byId.get(row.reversalOf);
    if (original === undefined || original.competencia !== row.competencia) continue;
    cancelled.add(original);
    cancelled.add(row);
  }
  return cancelled.size === 0 ? [...rows] : rows.filter((row) => !cancelled.has(row));
}
