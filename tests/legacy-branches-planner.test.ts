import assert from "node:assert/strict";
import test from "node:test";

import { planLegacyBranches } from "../src/modules/legacy-import/importers/branches.js";

test("B-LEG-M12-04: setores e UOPs viram filiais tipadas com vínculos de origem", () => {
  const plan = planLegacyBranches(
    [{ st_id: 7, st_descricao: "Setor Operacional", st_empresa: 2, st_apagado: null }],
    [{ uop_id: 9, uop_nome: "Unidade Operacional", uop_setor: 7, uop_patio: 4, uop_delegacia: 3 }],
  );

  assert.deepEqual(plan.held, []);
  assert.deepEqual(plan.branches, [
    {
      sourceTable: "setores",
      sourceKey: "7",
      name: "Setor Operacional",
      code: "SET-7",
      kind: "SETOR",
      status: "active",
      parentSourceTable: "empresas",
      parentSourceKey: "2",
    },
    {
      sourceTable: "uop",
      sourceKey: "9",
      name: "Unidade Operacional",
      code: "UOP-9",
      kind: "UOP",
      status: "active",
      parentSourceTable: "setores",
      parentSourceKey: "7",
      yardSourceKey: "4",
      authoritySourceKey: "3",
    },
  ]);
});

test("B-LEG-M12-04: registros incompletos vão para a área de espera e exclusão vira inativação", () => {
  const plan = planLegacyBranches(
    [
      { st_id: 1, st_descricao: "", st_empresa: 2 },
      { st_id: 2, st_descricao: "Sem empresa", st_empresa: null },
      { st_id: 3, st_descricao: "Inativo", st_empresa: 2, st_apagado: "S" },
    ],
    [
      { uop_id: 1, uop_nome: "Sem setor", uop_setor: null, uop_patio: 4 },
      { uop_id: 2, uop_nome: "Sem patio", uop_setor: 3, uop_patio: null },
    ],
  );

  assert.deepEqual(plan.held, [
    { sourceTable: "setores", sourceKey: "1", reason: "missing_name" },
    { sourceTable: "setores", sourceKey: "2", reason: "missing_company" },
    { sourceTable: "uop", sourceKey: "1", reason: "missing_sector" },
    { sourceTable: "uop", sourceKey: "2", reason: "missing_yard" },
  ]);
  assert.equal(plan.branches[0]?.status, "inactive");
});
