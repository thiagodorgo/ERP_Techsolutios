import assert from "node:assert/strict";
import test from "node:test";

import { planM04FinancialInstitutions } from "../src/modules/legacy-import/importers/m04.import.js";

const financeiras = [
  { fn_id: "001", fn_nome: "  Aurora  " },
  { fn_id: "002", fn_nome: " Horizonte " },
  { fn_id: "003", fn_nome: "HORIZONTE" },
  { fn_id: "004", fn_nome: "  " },
];

test("T-10-FINANCEIRAS planeja cadastros sem inferir nome ausente", () => {
  const plan = planM04FinancialInstitutions(financeiras);
  assert.deepEqual(plan.create, [{ sourceKey: "001", name: "Aurora" }]);
  assert.deepEqual(plan.hold, [
    { sourceKey: "002", motive: "conflito_de_cadastro" },
    { sourceKey: "003", motive: "conflito_de_cadastro" },
    { sourceKey: "004", motive: "par_incompleto" },
  ]);

  assert.deepEqual(planM04FinancialInstitutions([{ fn_id: 5, fn_nome: null }, { fn_id: 6 }]), {
    create: [],
    hold: [
      { sourceKey: "5", motive: "par_incompleto" },
      { sourceKey: "6", motive: "par_incompleto" },
    ],
  });
});

test("T-11 instituição reusa planejador e mantém as duas origens ambíguas em espera", () => {
  const plan = planM04FinancialInstitutions(financeiras);
  assert.deepEqual(plan.create.map(({ sourceKey }) => sourceKey), ["001"]);
  assert.deepEqual(plan.hold.map(({ sourceKey }) => sourceKey), ["002", "003", "004"]);
});

test("T-11 conserva fn_id textual com zeros, mesmo quando outro id tem a mesma forma numérica", () => {
  const plan = planM04FinancialInstitutions([
    { fn_id: "007", fn_nome: "Instituição Um" },
    { fn_id: 7, fn_nome: "Instituição Dois" },
  ]);
  assert.deepEqual(plan.create, [
    { sourceKey: "007", name: "Instituição Um" },
    { sourceKey: "7", name: "Instituição Dois" },
  ]);
  assert.deepEqual(plan.hold, []);
});
