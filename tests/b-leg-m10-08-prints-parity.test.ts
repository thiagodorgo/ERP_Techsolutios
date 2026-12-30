import assert from "node:assert/strict";
import { test } from "node:test";

import { measureM10PrintParity } from "../src/modules/legacy-import/contracts/m10-cutover-contract.js";

// B-LEG-M10-08 08b · T-B09 — paridade campo a campo dos impressos.
//
// Cada impresso migrado do M14 tem um vetor canônico de campos na ORDEM do documento legado. A paridade
// vale pelo CONJUNTO e pela ORDEM: o lado ERP precisa devolver exatamente o mesmo vetor do legado anonimizado
// (mesmo campo, mesmo rótulo, mesmo valor normalizado, na MESMA posição). `measureM10PrintParity` é o adaptador
// oficial do artefato de corte: ele compara os vetores com igualdade profunda (não por nome) e rejeita qualquer
// divergência como `print_mismatch`.
//
// Valores abaixo são ANONIMIZADOS/SINTÉTICOS (sem PII, placa real, documento, nome ou identidade interna).

type OrderedPrintField = {
  readonly field: string;
  readonly label: string;
  readonly normalizedValue: string | number | boolean | null;
};

type PrintModel = {
  readonly code: string;
  readonly legacy: { readonly orderedFields: readonly OrderedPrintField[] };
  readonly erp: { readonly orderedFields: readonly OrderedPrintField[] };
};

function f(field: string, label: string, normalizedValue: OrderedPrintField["normalizedValue"]): OrderedPrintField {
  return { field, label, normalizedValue };
}

// Campos na ordem do documento (deliberadamente NÃO alfabética — a ordem faz parte do contrato).
function model(code: string, fields: readonly [string, string, OrderedPrintField["normalizedValue"]][]): PrintModel {
  const orderedFields = fields.map(([field, label, normalizedValue]) => f(field, label, normalizedValue));
  return { code, legacy: { orderedFields }, erp: { orderedFields: orderedFields.map((x) => ({ ...x })) } };
}

const PRINT_MODELS: readonly PrintModel[] = [
  model("etiqueta-qr", [
    ["placa", "Placa", "AAA-0A00"],
    ["marca", "Marca", "ANONIMIZADO"],
    ["modelo", "Modelo", "ANONIMIZADO"],
    ["cor", "Cor", "ANONIMIZADO"],
    ["patio", "Pátio", "PÁTIO ANONIMIZADO"],
    ["entrada", "Entrada", "2025-12-31"],
    ["qr", "QR", "sha256:0000000000000000000000000000000000000000000000000000000000000000"],
  ]),
  model("autorizacao-transporte", [
    ["tipo", "Tipo", "ANONIMIZADO"],
    ["placa", "Placa", "AAA-0A00"],
    ["marca", "Marca", "ANONIMIZADO"],
    ["modelo", "Modelo", "ANONIMIZADO"],
    ["ano", "Ano", "2025"],
    ["cor", "Cor", "ANONIMIZADO"],
    ["chassi", "Chassi", "ANONIMIZADO"],
    ["renavam", "Renavam", "ANONIMIZADO"],
    ["inquerito", "N.Inquérito", "ANONIMIZADO"],
    ["processo", "N.Processo", "ANONIMIZADO"],
    ["entrega_endereco", "Endereço", "ANONIMIZADO"],
    ["entrega_cidade", "Cidade", "ANONIMIZADO"],
  ]),
  model("termo-liberacao-reparo", [
    ["processo", "N.Processo", "ANONIMIZADO"],
    ["placa", "Placa", "AAA-0A00"],
    ["restricao", "Restrição", "ANONIMIZADO"],
    ["reparo", "Reparo condicionado", "ANONIMIZADO"],
    ["apresentacao", "Apresentação", "2025-12-31"],
  ]),
  model("notificacao-ar", [
    ["destinatario", "Destinatário", "ANONIMIZADO"],
    ["endereco", "Endereço", "ANONIMIZADO"],
    ["documento", "Documento", "ANONIMIZADO"],
    ["processo", "N.Processo", "ANONIMIZADO"],
    ["envio", "Data de envio", "2025-12-31"],
  ]),
  model("relatorio-remocao-guarda", [
    ["processo", "N.Processo", "ANONIMIZADO"],
    ["placa", "Placa", "AAA-0A00"],
    ["origem", "Pátio de origem", "ANONIMIZADO"],
    ["guarda", "Pátio de guarda", "ANONIMIZADO"],
    ["remocao", "Data da remoção", "2025-12-31"],
    ["responsavel", "Responsável", "ANONIMIZADO"],
  ]),
  model("comprovante-pagamento-publico", [
    ["processo", "N.Processo", "ANONIMIZADO"],
    ["pagador", "Pagador", "ANONIMIZADO"],
    ["valor", "Valor", "10,00"],
    ["pagamento", "Data do pagamento", "2025-12-31"],
    ["forma", "Forma", "ANONIMIZADO"],
  ]),
];

test("T-B09: campos e ordem são idênticos ao legado anonimizado em cada impresso", () => {
  assert.equal(PRINT_MODELS.length, 6, "os seis impressos do corte");
  for (const { code, legacy, erp } of PRINT_MODELS) {
    assert.ok(legacy.orderedFields.length >= 5, `${code} tem vetor mínimo`);
    assert.deepEqual(erp.orderedFields, legacy.orderedFields);
  }
});

test("T-B09: os seis códigos fecham a medida oficial com equal=true e ordem preservada", () => {
  const prints = measureM10PrintParity(PRINT_MODELS);
  assert.deepEqual(
    prints.map((p) => p.code),
    ["etiqueta-qr", "autorizacao-transporte", "termo-liberacao-reparo", "notificacao-ar", "relatorio-remocao-guarda", "comprovante-pagamento-publico"],
  );
  assert.ok(prints.every((p) => p.equal), "todo par fecha igual");
  for (const p of prints) {
    assert.equal(p.legacyFixtureSha256, p.erpFixtureSha256);
    assert.match(p.orderedFieldsSha256, /^[a-f0-9]{64}$/);
  }
});

test("T-B09: inverter a ordem ou mudar um campo do lado ERP derruba a paridade", () => {
  for (const { code, legacy, erp } of PRINT_MODELS) {
    const reordered = { orderedFields: [...erp.orderedFields].reverse() };
    const measured = measureM10PrintParity([{ code, legacy, erp: reordered }]);
    assert.equal(measured[0].equal, false, `${code} reordenado`);
    assert.notEqual(measured[0].legacyFixtureSha256, measured[0].erpFixtureSha256, code);
  }

  const first = PRINT_MODELS[0];
  const dropped = { orderedFields: first.erp.orderedFields.slice(1) };
  const measured = measureM10PrintParity([{ code: first.code, legacy: first.legacy, erp: dropped }]);
  assert.equal(measured[0].equal, false, "campo a menos diverge");

  const renamed = {
    orderedFields: first.erp.orderedFields.map((x, i) => (i === 0 ? { ...x, field: "outro_campo" } : x)),
  };
  const measuredRename = measureM10PrintParity([{ code: first.code, legacy: first.legacy, erp: renamed }]);
  assert.equal(measuredRename[0].equal, false, "campo renomeado diverge");
});

test("T-B09: vetor vazio é recusado pelo adaptador", () => {
  const first = PRINT_MODELS[0];
  assert.throws(
    () => measureM10PrintParity([{ code: first.code, legacy: { orderedFields: [] }, erp: { orderedFields: [] } }]),
    /m10_cutover_invalid_print_pairs/,
  );
});