import assert from "node:assert/strict";
import { test } from "node:test";

import {
  projectYardCreation,
  projectYardCreationPreview,
  type LegacyYardCreationInput,
} from "../src/modules/legacy-import/importers/yard-creation.js";

const patio = {
  pa_empresa: "10",
  pa_descricao: "Pátio do legado",
  pa_endereco: "Rua do Pátio",
};

const criteria = {
  yardGroupId: "grupo-validado",
  financialAccountId: "conta-validada",
  cityIbgeCode: "3550308",
  zipCode: "01001-000",
  timezone: "America/Sao_Paulo",
};

const input: LegacyYardCreationInput = {
  patios: [
    { ...patio, pa_id: "007", pa_apagado: "N" },
    { ...patio, pa_id: "008", pa_descricao: " ", pa_endereco: " " },
    { ...patio, pa_id: "009", pa_apagado: "S" },
    { ...patio, pa_id: "010", pa_empresa: "20" },
    { ...patio, pa_id: "011", pa_empresa: "30" },
  ],
  validatedBranchByCompany: new Map([["10", "filial-validada"], ["20", null], ["30", "filial-validada"]]),
  criteriaByCompany: new Map([["10", criteria], ["20", criteria], ["30", { ...criteria, zipCode: "" }]]),
};

test("T-19 parcial: ensaio de pátios reproduz o projetor em lote misto sem repositório nem dados brutos", () => {
  const decisions = projectYardCreation(input);
  const creations = decisions.filter((decision) => decision.kind === "create");
  const holds = decisions.filter((decision) => decision.kind === "hold_missing_criteria");
  const preview = projectYardCreationPreview(input);

  assert.deepEqual(creations.map(({ sourceKey, payload }) => [sourceKey, payload.active]), [
    ["007", true],
    ["009", false],
  ]);
  assert.deepEqual(preview, {
    sourceTable: "patios",
    sourceCount: decisions.length,
    wouldCreateCount: creations.length,
    holdCount: holds.length,
    holds: [
      { sourceTable: "patios", sourceKey: "008", field: "name", fields: ["name", "address"] },
      { sourceTable: "patios", sourceKey: "010", field: "branch_id", fields: ["branch_id"] },
      { sourceTable: "patios", sourceKey: "011", field: "zip_code", fields: ["zip_code"] },
    ],
  });
  assert.deepEqual(preview.holds.map(({ sourceTable, sourceKey, field }) => ({ sourceTable, sourceKey, field })),
    holds.map(({ sourceTable, sourceKey, field }) => ({ sourceTable, sourceKey, field })));
  assert.equal(preview.sourceCount, input.patios.length);
  assert.equal(preview.sourceCount, preview.wouldCreateCount + preview.holdCount);
});

test("T-19 parcial: recorte vazio produz contagens zeradas para pátios", () => {
  assert.deepEqual(projectYardCreationPreview({
    patios: [],
    validatedBranchByCompany: new Map(),
    criteriaByCompany: new Map(),
  }), {
    sourceTable: "patios",
    sourceCount: 0,
    wouldCreateCount: 0,
    holdCount: 0,
    holds: [],
  });
});
