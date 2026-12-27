import assert from "node:assert/strict";
import test from "node:test";

import * as m03 from "../src/modules/legacy-import/importers/m03.js";

const open = { periodState: "open", issues: [] } as const;

test("T-11B-02 provider cost and legacy split never become owner charge or active split", () => {
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "veiculos_adicional" }), "charge");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "veiculos_custo" }), "archive");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "plataforma" }), "archive");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "plataforma_pessoa" }), "archive");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "plataforma_valores" }), "archive");

  const removed = { severity: "info", issueCode: "CREDENTIAL_REMOVED" } as const;
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "plataforma", issues: [removed] }), "removed-secret");
  assert.equal(m03.classifyM03WorkRow({
    ...open,
    sourceTable: "plataforma_valores",
    issues: [{ severity: "review", issueCode: "UNKNOWN_CODE" }],
  }), "hold");
});

test("T-11B-03 closed and held M03 rows never create operational charges", () => {
  const blocking = { severity: "blocking", issueCode: "MONEY_UNEXPLAINED" } as const;
  const charge = { ...open, sourceTable: "veiculos_adicional" } as const;
  assert.equal(m03.classifyM03WorkRow(charge), "charge");
  assert.equal(m03.classifyM03WorkRow({ ...charge, periodState: "closed" }), "archive");
  assert.equal(m03.classifyM03WorkRow({ ...charge, issues: [blocking] }), "hold");
  assert.equal(m03.classifyM03WorkRow({
    ...charge,
    periodState: "closed",
    issues: [{ severity: "info", issueCode: "CREDENTIAL_REMOVED" }, blocking],
  }), "hold");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "veiculos_custo", issues: [blocking] }), "hold");
});

test("F11b open rows follow the source matrix and leave payments and vehicle mappings in the archive", () => {
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "itens_planilha" }), "catalog");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "auto_socorro_planilha" }), "tariff");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "itens_planilha_setor" }), "tariff");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "patios_planilha" }), "tariff-scope");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "veiculos_itens" }), "ledger");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "conta_corrente" }), "archive");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "contas" }), "archive");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "veiculos" }), "archive");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "tipo_veiculo" }), "archive");
});
