// B-PADRAO-TRAVA — regra única das linhas de cards KPI (plano-B-PADRAO-TRAVA-a.md §C-13).
// Toda linha de cards usa a mesma classe `.pat-kpi-row`, e o número de colunas entra como
// modificador literal `.pat-kpi-row--{2..6}`, decidido pelo CSS responsivo do app.css (§3.1).
// Aqui fica o único modo TIPADO de variar o modificador: `kpiRowClass(columns)`. Template
// string `pat-kpi-row--${…}` é proibido (G2 do censo guarda em tests/padrao-cards-linha.test.ts).

export type KpiRowColumns = 2 | 3 | 4 | 5 | 6;

const ROTULOS: Record<KpiRowColumns, string> = {
  2: "pat-kpi-row pat-kpi-row--2",
  3: "pat-kpi-row pat-kpi-row--3",
  4: "pat-kpi-row pat-kpi-row--4",
  5: "pat-kpi-row pat-kpi-row--5",
  6: "pat-kpi-row pat-kpi-row--6",
};

export function kpiRowClass(columns: KpiRowColumns): string {
  return ROTULOS[columns];
}