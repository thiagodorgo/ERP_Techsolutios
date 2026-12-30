// B-PADRAO-TRAVA — regra única das linhas de cards KPI (plano-B-PADRAO-TRAVA-a §C-13).
// Toda linha de cards usa a classe `.pat-kpi-row`, e o número de colunas entra como modificador
// literal `.pat-kpi-row--{2..7}`, decidido pelo CSS responsivo de `app.css`. Aqui fica o ÚNICO modo
// TIPADO de variar o modificador: `kpiRowClass(columns)`. Template `pat-kpi-row--${…}` é proibido
// (a guarda `tests/padrao-cards-census.test.ts` reprova com `montado`).

export type KpiRowColumns = 2 | 3 | 4 | 5 | 6 | 7;

const ROTULOS: Record<KpiRowColumns, string> = {
  2: "pat-kpi-row pat-kpi-row--2",
  3: "pat-kpi-row pat-kpi-row--3",
  4: "pat-kpi-row pat-kpi-row--4",
  5: "pat-kpi-row pat-kpi-row--5",
  6: "pat-kpi-row pat-kpi-row--6",
  7: "pat-kpi-row pat-kpi-row--7",
};

export function kpiRowClass(columns: KpiRowColumns): string {
  return ROTULOS[columns];
}