import assert from "node:assert/strict";
import test from "node:test";

import { planLegacyDepartmentTeams } from "../src/modules/legacy-import/importers/departments.js";

// B-LEG-M12-09 — teste do importador de departamentos → Equipes administrativas.
// Regra medida (F3v2/mapa-usuarios-cadastros.csv): dt_descricao → Team.name; dt_apagado=S → inativa;
// dt_descricao vazia → área de espera (hold), nunca Team, nunca descartada (o original fica no acervo M14).

test("departamentos: descrição presente vira Team administrativa ativa", () => {
  const plan = planLegacyDepartmentTeams([
    { dt_id: 1, dt_descricao: "Operações", dt_apagado: null },
    { dt_id: 2, dt_descricao: "Financeiro", dt_apagado: "" },
  ]);

  assert.equal(plan.teams.length, 2);
  assert.equal(plan.held.length, 0);
  assert.deepEqual(plan.teams[0], { sourceKey: "1", name: "Operações", type: "administrative", isActive: true });
  assert.deepEqual(plan.teams[1], { sourceKey: "2", name: "Financeiro", type: "administrative", isActive: true });
});

test("departamentos: descrição vazia vai para a área de espera e não vira Team", () => {
  const plan = planLegacyDepartmentTeams([
    { dt_id: 7, dt_descricao: "Operações", dt_apagado: null },
    { dt_id: 8, dt_descricao: "", dt_apagado: null },
    { dt_id: 9, dt_descricao: "   ", dt_apagado: null },
  ]);

  assert.equal(plan.teams.length, 1);
  assert.equal(plan.held.length, 2);
  assert.deepEqual(plan.held.map((item) => item.sourceKey), ["8", "9"]);
  assert.ok(plan.held.every((item) => item.reason === "empty_description"));
});

test("departamentos: dt_apagado=S vira Team inativa (exclusão lógica)", () => {
  const plan = planLegacyDepartmentTeams([
    { dt_id: 10, dt_descricao: "Ativa", dt_apagado: null },
    { dt_id: 11, dt_descricao: "Apagada", dt_apagado: "S" },
  ]);

  assert.equal(plan.teams.length, 2);
  assert.equal(plan.teams.find((team) => team.sourceKey === "11")?.isActive, false);
  assert.equal(plan.teams.find((team) => team.sourceKey === "10")?.isActive, true);
});

test("departamentos: chave de origem vazia é recusada", () => {
  assert.throws(
    () => planLegacyDepartmentTeams([{ dt_id: "", dt_descricao: "Sem chave" }]),
    /legacy_department_source_key_missing/,
  );
});