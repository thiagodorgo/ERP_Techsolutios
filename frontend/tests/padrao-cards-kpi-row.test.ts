import assert from "node:assert/strict";
import test from "node:test";

import { kpiRowClass } from "../src/components/patterns/kpiRow";

// B-PADRAO-TRAVA (fatia a) — T-08. `kpiRowClass` é o ÚNICO ponto que fabrica a classe de linha de
// cards KPI; o guard G2 (tests/padrao-cards-linha.test.ts) reprova qualquer outra forma de
// modificador variável. Este teste prende a saída literal de 2 a 6 colunas.

test("kpiRowClass devolve a classe literal de 2 a 6 colunas", () => {
  for (const n of [2, 3, 4, 5, 6] as const) {
    assert.equal(kpiRowClass(n), `pat-kpi-row pat-kpi-row--${n}`);
  }
});