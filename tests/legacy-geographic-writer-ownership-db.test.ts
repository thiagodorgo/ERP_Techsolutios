import assert from "node:assert/strict";
import test from "node:test";

import {
  planLegacyGeography,
  type LegacyGeographyProjection,
  type LegacyHistoricalRecordInput,
} from "../src/modules/legacy-import/importers/geographic.js";

// R-1854.3 · G3 — posse dos artefatos entre o acervo fiscal (M07) e o geográfico (M12).
//
// Esqueleto da fatia 01a: T-DB-OWN-01/02 nascem provando a metade PLANEJADOR, já entregue —
// `planLegacyGeography`/`historicalRecordsForGeography` não emitem histórico para `unid_fed`
// (M07) nem descritor/registro para `tabela_servicos` (M07), e cada chave natural resolve a
// exatamente UMA linha de acervo (sem segunda cópia, sem dobro de contador). A 01b completa a
// metade EXECUTOR real contra Postgres: rodar `LegacyFiscalArchiveRunner` (M07) e depois o
// runner M12 na mesma organização e com as mesmas chaves de origem, e provar por banco que não
// nasce segunda cópia de `unid_fed`/`tabela_servicos` nem contador fiscal dobrado (B1–B7).
//
// Mutações que morrem nestes guardas (matriz R-1854.3):
//   M-R1854-G3-01 · reintroduzir `unid_fed` em `historicalRecordsForGeography` → T-DB-OWN-01 vermelho.
//   M-R1854-N3-01 · somar o delta também dentro do projetor → T-DB-02/OWN-02 vermelhos (na 01a
//                   vale a metade projetor puro: o delta nasce UMA vez).

const SOURCE_SYSTEM = "legacy-patios";

function planFor(): LegacyGeographyProjection {
  return planLegacyGeography({
    sourceSystem: SOURCE_SYSTEM,
    version: "2026",
    cidadesIbge: [
      { cid_cod: "3550308", cid_nome: "São Paulo", cid_uf: "SP" },
      { cid_cod: "3304557", cid_nome: "Rio de Janeiro", cid_uf: "RJ" },
      { cid_cod: "4106902", cid_nome: "Curitiba", cid_uf: "PR" },
    ],
    cidades: [
      { cid_id: "1", cid_cod: "", cid_nome: "São Paulo", cid_uf: "SP", cid_id_uf: "SP", cid_apagao: "N", cid_apagado: "N" },
      { cid_id: "2", cid_cod: "", cid_nome: "Rio de Janeiro", cid_uf: "RJ", cid_id_uf: "RJ", cid_apagao: "N", cid_apagado: "N" },
    ],
    ufAtendida: [
      { uf_id: "1", uf_sigla: "SP", uf_apagado: "N" },
      { uf_id: "2", uf_sigla: "RJ", uf_apagado: "N" },
      { uf_id: "3", uf_sigla: "PR", uf_apagado: "N" },
    ],
    unidFed: [
      { uf_uf: "SP", uf_cod_ibge: "35" },
      { uf_uf: "RJ", uf_cod_ibge: "33" },
      { uf_uf: "PR", uf_cod_ibge: "41" },
    ],
    tabelaServicos: [],
  });
}

function sourceTableToRecords(records: readonly LegacyHistoricalRecordInput[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const record of records) counts.set(record.sourceTable, (counts.get(record.sourceTable) ?? 0) + 1);
  return counts;
}

test("T-DB-OWN-01 · M07 segue dono do histórico de unid_fed e do descritor de tabela_servicos após o M12", () => {
  const plan = planFor();

  // O planejador M12 lê unid_fed só para projetar a UF global; nunca emite histórico para ela.
  // M-R1854-G3-01 reintroduz unid_fed em historicalRecordsForGeography e este guarda fica vermelho.
  const byTable = sourceTableToRecords(plan.historicalRecords);
  assert.equal(byTable.get("unid_fed"), undefined, "M12 não pode emitir histórico de unid_fed (posse M07)");
  assert.equal(byTable.get("tabela_servicos"), undefined, "M12 não pode emitir registro de tabela_servicos (posse M07)");

  // As UFs lidas (3) entram como código global, sem linha de acervo própria no M12.
  assert.equal(plan.codes.filter((row) => row.kind === "UF" && !row.isAttended).length, 3);
  assert.deepEqual(
    [...byTable.keys()].sort(),
    ["cidades", "cidades_ibge", "uf_atendida"],
  );

  // Evidência estrutural do M07 é somente referenciada; nenhum descritor novo é criado pelo M12.
  assert.deepEqual(plan.structureOnlyTables, [
    { sourceTable: "tabela_servicos", sourceColumn: "ts_cidade", destination: "structure_only", observedRows: 0 },
  ]);
});

test("T-DB-OWN-02 · escrita do M12 não duplica histórico nem dobra contadores do M07", () => {
  const plan = planFor();

  // Uma linha por chave natural: a segunda execução não pode criar segunda cópia.
  const seen = new Set<string>();
  for (const record of plan.historicalRecords) {
    const naturalKey = `${record.sourceTable}\u0000${record.sourceKey}`;
    assert.equal(seen.has(naturalKey), false, `chave natural duplicada no acervo: ${naturalKey}`);
    seen.add(naturalKey);
  }

  // O delta nasce UMA vez: total é a soma das origens, e projetado = total − espera − estrutura,
  // sem dobro de contador (M-R1854-N3-01 soma o delta dentro do projetor e T-DB-OWN-02 fica vermelho).
  const totalBySource = plan.sourceAccounting.reduce((sum, row) => sum + row.total, 0);
  const heldBySource = plan.sourceAccounting.reduce((sum, row) => sum + row.held, 0);
  const structureBySource = plan.sourceAccounting.reduce((sum, row) => sum + row.structureOnly, 0);
  assert.equal(plan.counters.total, totalBySource);
  assert.equal(plan.counters.projected, totalBySource - heldBySource - structureBySource);
  assert.equal(plan.counters.held, heldBySource);
  assert.equal(plan.counters.structureOnly, structureBySource);

  // Origem a origem: as três do M12 emitem exatamente o lido; unid_fed e tabela_servicos emitem
  // zero de acervo no M12 (a posse é do M07) — sem linha fantasma em nenhuma origem.
  const byTable = sourceTableToRecords(plan.historicalRecords);
  assert.deepEqual(
    [...byTable.entries()].map(([table, count]) => [table, count]).sort(),
    [
      ["cidades", 2],
      ["cidades_ibge", 3],
      ["uf_atendida", 3],
    ],
  );
  const accounting = new Map(plan.sourceAccounting.map((row) => [row.sourceTable, row.total]));
  assert.equal(byTable.get("cidades"), accounting.get("cidades"));
  assert.equal(byTable.get("cidades_ibge"), accounting.get("cidades_ibge"));
  assert.equal(byTable.get("uf_atendida"), accounting.get("uf_atendida"));
  assert.equal(byTable.get("unid_fed") ?? 0, 0);
});