import assert from "node:assert/strict";
import { test } from "node:test";

import { projectYardCompletion } from "../src/modules/legacy-import/importers/yard-completion.js";
import { projectYardCreation } from "../src/modules/legacy-import/importers/yard-creation.js";

const branchId = "00000000-0000-4000-8000-000000000001";
const yardGroupId = "00000000-0000-4000-8000-000000000002";
const financialAccountId = "00000000-0000-4000-8000-000000000003";

const first = Object.freeze({
  pa_id: "007",
  pa_empresa: "10",
  pa_descricao: "Pátio Norte",
  pa_endereco: null,
  pa_uf: "SP",
  pa_apagado: "N",
});
const second = Object.freeze({
  ...first,
  pa_id: 8,
  pa_empresa: "20",
  pa_descricao: "Pátio Sul",
  pa_uf: "PR",
  pa_apagado: "S",
});
const criteria = Object.freeze({ yardGroupId, financialAccountId, cityIbgeCode: "3550308", zipCode: "01001-000" });
const secondCriteria = Object.freeze({ ...criteria, cityIbgeCode: "4106902", zipCode: "80010-000" });
const secondBranchId = "00000000-0000-4000-8000-000000000004";
const context = {
  validatedBranchByCompany: new Map([["10", branchId], ["20", secondBranchId]]),
  criteriaByCompany: new Map([["10", criteria], ["20", secondCriteria]]),
};

test("T-17 parcial: mesma resposta gera destinos individuais e preserva o original apagado", () => {
  const answers = Object.freeze({ timezone: "America/Sao_Paulo", address: "Rua do Pátio" });
  const completed = [first, second].map(row => projectYardCompletion({ ...context, row, answers }));

  assert.deepEqual(completed, [
    {
      kind: "create", sourceTable: "patios", sourceKey: "007",
      payload: {
        ...criteria, zipCode: "01001000", timezone: answers.timezone, branchId,
        name: "Pátio Norte", address: answers.address, street: answers.address, addressState: "SP", active: true,
        addressNumber: undefined, addressComplement: undefined, addressNeighborhood: undefined, addressCity: undefined,
      },
    },
    {
      kind: "create", sourceTable: "patios", sourceKey: "8",
      payload: {
        ...secondCriteria, zipCode: "80010000", timezone: answers.timezone, branchId: secondBranchId,
        name: "Pátio Sul", address: answers.address, street: answers.address, addressState: "PR", active: false,
        addressNumber: undefined, addressComplement: undefined, addressNeighborhood: undefined, addressCity: undefined,
      },
    },
  ]);
  assert.deepEqual([...context.criteriaByCompany], [["10", criteria], ["20", secondCriteria]]);
  assert.deepEqual([...context.validatedBranchByCompany], [["10", branchId], ["20", secondBranchId]]);
  assert.deepEqual(projectYardCreation({ ...context, patios: [first, second] }).map(decision => decision.kind),
    ["hold_missing_criteria", "hold_missing_criteria"]);
});

test("T-17 parcial: após preencher o fuso, a falta de endereço mantém o original na espera", () => {
  assert.deepEqual(projectYardCompletion({ ...context, row: second, answers: { timezone: "America/Sao_Paulo" } }), {
    kind: "hold_missing_criteria", severity: "review", field: "address", sourceTable: "patios", sourceKey: "8",
  });
  assert.deepEqual(projectYardCompletion({ ...context, row: second, answers: {} }), {
    kind: "hold_missing_criteria", severity: "review", field: "timezone", sourceTable: "patios", sourceKey: "8",
  });
});

test("T-17 parcial: responde pelo nome do critério sem modificar a descrição original", () => {
  const row = Object.freeze({ ...first, pa_descricao: "", pa_endereco: "Rua Original" });
  const decision = projectYardCompletion({
    ...context, row, answers: { name: "Pátio Recuperado", timezone: "America/Sao_Paulo" },
  });
  assert.equal(decision.kind, "create");
  assert.equal(decision.payload.name, "Pátio Recuperado");
  assert.equal(decision.payload.address, "Rua Original");
  assert.equal(row.pa_descricao, "");
});

test("T-17 parcial: recusa sobreposição de valor preenchido e alterações de origem, estado e filial", () => {
  const row = { ...first, pa_endereco: "Rua Original" };
  for (const answers of [
    { address: "Outra Rua" }, { name: "Outro nome" }, { zip_code: "99999999" },
    { pa_id: "009" }, { pa_empresa: "20" }, { address_state: "RJ" }, { active: true }, { branch_id: secondBranchId },
  ]) {
    assert.throws(() => projectYardCompletion({ ...context, row, answers }),
      { code: "legacy_yard_completion_field_not_allowed" }, Object.keys(answers).join());
  }
});

test("T-17 parcial: filial recusada continua na espera mesmo com os outros critérios completos", () => {
  assert.deepEqual(projectYardCompletion({
    ...context, row: first, validatedBranchByCompany: new Map([["10", null]]),
    answers: { address: "Rua do Pátio", timezone: "America/Sao_Paulo" },
  }), { kind: "hold_missing_criteria", severity: "review", field: "branch_id", sourceTable: "patios", sourceKey: "007" });
});

test("T-17 parcial: recusa resposta vazia e reaplica validadores de criação", () => {
  for (const [answers, reason] of [
    [{ address: "Rua do Pátio", timezone: "   " }, "required_field"],
    [{ address: "Rua do Pátio", timezone: true }, "invalid_type"],
    [{ address: "Rua do Pátio", timezone: "??" }, "invalid_timezone"],
    [{ address: "a".repeat(241), timezone: "America/Sao_Paulo" }, "field_too_long"],
  ] as const) {
    assert.throws(() => projectYardCompletion({ ...context, row: first, answers }), { reason });
  }
});
