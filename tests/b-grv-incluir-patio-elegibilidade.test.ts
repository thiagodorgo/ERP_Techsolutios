import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  decideM01InclusionEligibility,
  isIncludableDecision,
} from "../src/modules/legacy-archive/legacy-archive-inclusion-eligibility.js";
import {
  M01_STATUS_CSV_HEADER,
  compileM01StatusMap,
  parseM01Delimited,
  type M01DecisionContext,
  type M01VehicleRow,
} from "../src/modules/legacy-import/contracts/m01-load-contract.js";

const context: M01DecisionContext = {
  actorTenantId: "organizacao-sintetica",
  statusMap: compileM01StatusMap(parseM01Delimited(
    readFileSync(new URL("../docs/migracao-legado/m01/estados.csv", import.meta.url), "utf8"),
    M01_STATUS_CSV_HEADER,
  )),
  yardMap: new Map([["1", "patio-mapeado"]]),
  testYardKeys: new Set(["2"]),
  branchMap: new Map([["1", "filial-mapeada"]]),
  ceiling: "2026-12-27",
};

const archivedRow = {
  sourceKey: "ficha-sintetica",
  status: "9",
  deletionMark: "N",
  confirmed: "S",
  entryDate: "2026-12-01",
  yardKey: "1",
  companyKey: "1",
} satisfies M01VehicleRow;

test("T-17: excluído é elegível e mantém a classe recalculada", () => {
  const result = decideM01InclusionEligibility({ ...archivedRow, deletionMark: "S" }, context);
  assert.equal(result.eligible, true);
  assert.equal(result.decision.kind, "excluded");
  assert.equal(isIncludableDecision(result.decision), true);
});

const eligibleHolds = [
  ["saída registrada com situação aberta", { exitDate: "2026-12-03" }, "saida_registrada_com_situacao_aberta"],
  ["situação fora da lista Em pátio", { status: "20" }, "fora_da_lista_em_patio"],
  ["falta de saída física", { status: "6" }, "sem_data_saida_fisica"],
  ["saída inválida", { status: "6", exitDate: "inválida" }, "data_saida_invalida"],
  ["entrada inválida", { entryDate: null }, "data_entrada_invalida"],
  ["falta de confirmação", { confirmed: "N" }, "entrada_nao_confirmada"],
  ["pátio sem de-para", { yardKey: "3" }, "patio_nao_mapeado"],
  ["filial sem de-para", { companyKey: "3" }, "filial_nao_mapeada"],
  ["situação desconhecida", { status: "999" }, "status_desconhecido"],
  ["código sem ocorrência", { status: "2" }, "codigo_sem_ocorrencia"],
  ["marca de exclusão indefinida", { deletionMark: null }, "marca_exclusao_indefinida"],
] as const;

for (const [label, fields, reason] of eligibleHolds) {
  test(`T-17: espera por ${label} é elegível e mantém o motivo da carga`, () => {
    const result = decideM01InclusionEligibility({ ...archivedRow, ...fields }, context);
    assert.equal(result.eligible, true);
    assert.equal(result.decision.kind, "hold");
    assert.equal(result.decision.reason, reason);
    assert.equal(isIncludableDecision(result.decision), true);
  });
}

const ineligibleRows = [
  ["ficha de teste em espera", { yardKey: "2" }, "hold", "registro_de_teste"],
  ["ficha excluída de pátio de teste", { yardKey: "2", deletionMark: "S" }, "hold", "registro_de_teste"],
  ["leiloado com pendência de saída", { status: "008", exitDate: "2026-12-03" }, "hold", "leiloado_no_antigo_aguarda_ato_de_venda"],
  ["leiloado com marca de exclusão", { status: "8", deletionMark: "S" }, "excluded", "leiloado_no_antigo_aguarda_ato_de_venda"],
  ["leiloado sem ocorrência no levantamento", { status: "4" }, "hold", "leiloado_no_antigo_aguarda_ato_de_venda"],
  ["encerrado comum", { status: "6", exitDate: "2026-12-03" }, "history", "encerrado_comum"],
  ["veículo que a carga envia para trabalho", {}, "work", "registro_em_trabalho"],
] as const;

for (const [label, fields, kind, reason] of ineligibleRows) {
  test(`T-17: ${label} é recusado com motivo de domínio`, () => {
    const result = decideM01InclusionEligibility({ ...archivedRow, ...fields }, context);
    assert.equal(result.eligible, false);
    assert.equal(result.decision.kind, kind);
    assert.equal(result.reason, reason);
    assert.equal(isIncludableDecision(result.decision), false);
  });
}

test("T-17: identificadores e situação de pendência não substituem a decisão da carga", () => {
  const rowWithClientFields = {
    ...archivedRow,
    yardKey: "2",
    recordId: "identificador-arbitrario",
    pendingId: "pendencia-arbitraria",
    pendingStatus: "pending",
    pendingReason: "patio_nao_mapeado",
  };
  const result = decideM01InclusionEligibility(rowWithClientFields, context);
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "registro_de_teste");
  assert.equal(result.decision.sourceKey, archivedRow.sourceKey);
});
