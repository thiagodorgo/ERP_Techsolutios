import assert from "node:assert/strict";
import { test } from "node:test";

import { projectYardCreation } from "../src/modules/legacy-import/importers/yard-creation.js";

const patio = {
  pa_id: "007",
  pa_empresa: "10",
  pa_descricao: "Pátio do legado",
  pa_endereco: "Rua do Pátio",
  pa_end_num: 42,
  pa_end_comp: "Fundos",
  pa_bairro: "Centro",
  pa_cidade: "São Paulo",
  pa_uf: "SP",
  pa_cep: "99999-999",
  pa_apagado: "N",
};

const criteria = {
  yardGroupId: "grupo-explicito",
  financialAccountId: "conta-explicita",
  cityIbgeCode: "3550308",
  zipCode: "01001-000",
  timezone: "America/Sao_Paulo",
};

const input = {
  patios: [patio],
  validatedBranchByCompany: new Map([["10", "filial-validada"]]),
  criteriaByCompany: new Map([["10", criteria]]),
};

const expectedPayload = {
  ...criteria,
  branchId: "filial-validada",
  name: "Pátio do legado",
  address: "Rua do Pátio",
  street: "Rua do Pátio",
  addressNumber: "42",
  addressComplement: "Fundos",
  addressNeighborhood: "Centro",
  addressCity: "São Paulo",
  addressState: "SP",
  active: true,
};

const hold = (field: string, sourceKey = "007") => ({
  kind: "hold_missing_criteria",
  sourceTable: "patios",
  sourceKey,
  severity: "review",
  field,
});

test("T-16: pátio completo preserva pa_id, filial validada, dados do original e critérios da empresa", () => {
  assert.deepEqual(projectYardCreation(input), [{
    kind: "create",
    sourceTable: "patios",
    sourceKey: "007",
    payload: expectedPayload,
  }]);
});

for (const [property, field] of [
  ["yardGroupId", "yard_group_id"],
  ["financialAccountId", "financial_account_id"],
  ["cityIbgeCode", "city_ibge_code"],
  ["zipCode", "zip_code"],
  ["timezone", "timezone"],
] as const) {
  test(`T-16: falta de ${field} retém o pátio com o nome do campo`, () => {
    const incomplete: Partial<typeof criteria> = { ...criteria };
    delete incomplete[property];
    assert.deepEqual(projectYardCreation({
      ...input,
      criteriaByCompany: new Map([["10", incomplete]]),
    }), [hold(field)]);
  });
}

test("T-16: critérios são da empresa da linha, sem herdar grupo da mesma filial", () => {
  assert.deepEqual(projectYardCreation({
    ...input,
    patios: [{ ...patio, pa_id: 8, pa_empresa: "20" }],
    validatedBranchByCompany: new Map([["10", "filial-validada"], ["20", "filial-validada"]]),
  }), [hold("yard_group_id", "8")]);
});

test("T-16: filial ausente ou recusada no de-para retém pelo campo branch_id", () => {
  for (const validatedBranchByCompany of [new Map<string, string>(), new Map([["10", null]])]) {
    assert.deepEqual(projectYardCreation({ ...input, validatedBranchByCompany }), [hold("branch_id")]);
  }
});

test("T-16: nome e endereço vêm do original e a ausência retém pelo campo correspondente", () => {
  assert.deepEqual(projectYardCreation({
    ...input,
    patios: [
      { ...patio, pa_descricao: " " },
      { ...patio, pa_id: "008", pa_endereco: null },
    ],
  }), [hold("name"), hold("address", "008")]);
});

test("T-16: pa_apagado S projeta pátio desativado quando completo e retém o incompleto", () => {
  assert.deepEqual(projectYardCreation({
    ...input,
    patios: [
      { ...patio, pa_apagado: "S" },
      { ...patio, pa_id: "008", pa_apagado: "S", pa_endereco: "" },
    ],
  }), [{
    kind: "create",
    sourceTable: "patios",
    sourceKey: "007",
    payload: { ...expectedPayload, active: false },
  }, hold("address", "008")]);
});
