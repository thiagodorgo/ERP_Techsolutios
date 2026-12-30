import assert from "node:assert/strict";
import test from "node:test";

import { kpiRowClass, KpiRowColumns } from "../src/components/patterns/kpiRow";

// B-PADRAO-TRAVA — T-08. `kpiRowClass` é o ÚNICO ponto que fabrica a classe de linha de cards KPI;
// a guarda `tests/padrao-cards-census.test.ts` reprova qualquer outra forma de modificador variável.
// Este teste prende a saída literal de 2 a 7 colunas.

test("kpiRowClass devolve a classe literal de 2 a 7 colunas", () => {
  for (const n of [2, 3, 4, 5, 6, 7] as const) {
    assert.equal(kpiRowClass(n), `pat-kpi-row pat-kpi-row--${n}`);
  }
});

test("kpiRowClass não aceita fora de 2 a 7 no tempo de compilação (tipo KpiRowColumns)", () => {
  // O tipo é uma união literal: só garante os valores aceitos na checagem de tipo (tsc), que roda no
  // `npm --prefix frontend run check`. Aqui fica a âncora do tipo importado.
  const colunas: KpiRowColumns[] = [2, 3, 4, 5, 6, 7];
  assert.deepEqual(colunas, [2, 3, 4, 5, 6, 7]);
});