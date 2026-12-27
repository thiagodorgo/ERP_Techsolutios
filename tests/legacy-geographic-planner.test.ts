import assert from "node:assert/strict";
import test from "node:test";

import {
  GEOGRAPHIC_FIELD_DESTINATIONS,
  GEOGRAPHIC_SOURCE_TABLES,
  GEOGRAPHIC_UF_CATALOG,
  assertGeographicPartition,
  planLegacyGeography,
  type LegacyGeographyProjection,
  type PlanLegacyGeographyInput,
} from "../src/modules/legacy-import/importers/geographic.js";

// B-LEG-M12-01 — fonte autorizada pelo dono (D-DONO-1312 / Q-R1854-01): nomes oficiais
// com acento e códigos IBGE das 27 UFs. Este é o contrato audível do catálogo embutido.
const UF_IBGE: readonly (readonly [code: string, name: string, sigla: string])[] = [
  ["11", "Rondônia", "RO"],
  ["12", "Acre", "AC"],
  ["13", "Amazonas", "AM"],
  ["14", "Roraima", "RR"],
  ["15", "Pará", "PA"],
  ["16", "Amapá", "AP"],
  ["17", "Tocantins", "TO"],
  ["21", "Maranhão", "MA"],
  ["22", "Piauí", "PI"],
  ["23", "Ceará", "CE"],
  ["24", "Rio Grande do Norte", "RN"],
  ["25", "Paraíba", "PB"],
  ["26", "Pernambuco", "PE"],
  ["27", "Alagoas", "AL"],
  ["28", "Sergipe", "SE"],
  ["29", "Bahia", "BA"],
  ["31", "Minas Gerais", "MG"],
  ["32", "Espírito Santo", "ES"],
  ["33", "Rio de Janeiro", "RJ"],
  ["35", "São Paulo", "SP"],
  ["41", "Paraná", "PR"],
  ["42", "Santa Catarina", "SC"],
  ["43", "Rio Grande do Sul", "RS"],
  ["50", "Mato Grosso do Sul", "MS"],
  ["51", "Mato Grosso", "MT"],
  ["52", "Goiás", "GO"],
  ["53", "Distrito Federal", "DF"],
];

const SOURCE_SYSTEM = "legacy-patios";
const VERSION = "2026";

// --- Geração sintética determinística (nunca dump real; cardinalidades do aceite). ---
function syntheticMunicipalities(count: number, uf = "SP") {
  return Array.from({ length: count }, (_, i) => ({
    cid_cod: String(1000000 + i),
    cid_nome: `Municipio ${String(i + 1).padStart(5, "0")}`,
    cid_uf: uf,
  }));
}

function unidFedRows() {
  return UF_IBGE.map(([code, , sigla]) => ({ uf_uf: sigla, uf_cod_ibge: code }));
}

function ufAtendidaRows() {
  return UF_IBGE.map(([, , sigla], i) => ({ uf_id: String(i + 1), uf_sigla: sigla, uf_apagado: "N" }));
}

function planFor(overrides: Partial<PlanLegacyGeographyInput>): LegacyGeographyProjection {
  return planLegacyGeography({
    sourceSystem: SOURCE_SYSTEM,
    version: VERSION,
    cidades: [],
    cidadesIbge: [],
    ufAtendida: [],
    unidFed: [],
    tabelaServicos: [],
    ...overrides,
  });
}

test("catálogo das 27 UFs é o IBGE oficial, com acento e sem duplicata de sigla", () => {
  assert.equal(GEOGRAPHIC_UF_CATALOG.length, 27);
  assert.deepEqual(
    GEOGRAPHIC_UF_CATALOG.map(({ code, name, uf }) => [code, name, uf]),
    UF_IBGE.map(([code, name, sigla]) => [code, name, sigla]),
  );
  assert.equal(new Set(GEOGRAPHIC_UF_CATALOG.map((uf) => uf.uf)).size, 27);
  assert.equal(new Set(GEOGRAPHIC_UF_CATALOG.map((uf) => uf.code)).size, 27);
});

test("5.564 municípios + 27 UFs + 11 cidades + 27 UFs atendidas fecham o plano", () => {
  const municipalities = syntheticMunicipalities(5564);
  const cidades = municipalities.slice(0, 11).map((m, i) => ({
    cid_id: String(i + 1),
    cid_cod: "",
    cid_nome: m.cid_nome,
    cid_id_uf: "SP",
    cid_uf: m.cid_uf,
    cid_apagao: "N",
    cid_apagado: "N",
  }));

  const plan = planFor({
    cidades,
    cidadesIbge: municipalities,
    ufAtendida: ufAtendidaRows(),
    unidFed: unidFedRows(),
  });

  // 5.591 globais (5.564 + 27) e 38 atendidas (11 + 27).
  const global = plan.codes.filter((row) => !row.isAttended);
  const attended = plan.codes.filter((row) => row.isAttended);
  assert.equal(global.length, 5591);
  assert.equal(global.filter((row) => row.kind === "MUNICIPIO").length, 5564);
  assert.equal(global.filter((row) => row.kind === "UF").length, 27);
  assert.equal(attended.length, 38);
  assert.equal(attended.filter((row) => row.kind === "MUNICIPIO").length, 11);
  assert.equal(attended.filter((row) => row.kind === "UF").length, 27);
  for (const row of global) assert.equal(row.tenantId, undefined);

  // Preservação integral: cidades_ibge + cidades + uf_atendida (sem unid_fed, sem tabela_servicos).
  assert.equal(plan.historicalRecords.length, 5602);
  assert.equal(plan.historicalRecords.filter((r) => r.sourceTable === "cidades_ibge").length, 5564);
  assert.equal(plan.historicalRecords.filter((r) => r.sourceTable === "cidades").length, 11);
  assert.equal(plan.historicalRecords.filter((r) => r.sourceTable === "uf_atendida").length, 27);
  assert.equal(plan.historicalRecords.filter((r) => r.sourceTable === "unid_fed").length, 0);
  assert.equal(plan.historicalRecords.filter((r) => r.sourceTable === "tabela_servicos").length, 0);

  // Um de-para por linha preservável (chave natural até existir UUID).
  assert.equal(plan.mapIntents.length, 5602);
  assert.equal(plan.issues.length, 0);

  // Abraço: lidas = projetadas + em_espera + structure_only, por origem e no agregado.
  assertGeographicPartition(plan.sourceAccounting);
  assert.deepEqual(plan.counters, { total: 5629, projected: 5629, held: 0, structureOnly: 0 });
  assert.deepEqual(plan.sourceAccounting, [
    { sourceTable: "cidades_ibge", total: 5564, projected: 5564, held: 0, structureOnly: 0 },
    { sourceTable: "unid_fed", total: 27, projected: 27, held: 0, structureOnly: 0 },
    { sourceTable: "cidades", total: 11, projected: 11, held: 0, structureOnly: 0 },
    { sourceTable: "uf_atendida", total: 27, projected: 27, held: 0, structureOnly: 0 },
    { sourceTable: "tabela_servicos", total: 0, projected: 0, held: 0, structureOnly: 0 },
  ]);

  // Contrato do acervo: versão de payload e integridade determinística.
  const sample = plan.historicalRecords.find((r) => r.sourceTable === "cidades_ibge")!;
  assert.equal(sample.payloadSchemaVersion, "geography@1");
  assert.match(sample.integritySha256, /^[0-9a-f]{64}$/);
  assert.equal(sample.recordClass, "historical");
  assert.equal(sample.periodState, "historical");

  // Amostra de de-para: código IBGE atravessa cidades_ibge; cidade atendida cruza pelo cid_id.
  assert.deepEqual(plan.mapIntents[0], {
    sourceTable: "cidades_ibge",
    sourceColumn: "cid_cod",
    sourceKey: "1000000",
    targetModel: "GeographicCode",
    targetCode: "1000000",
    targetKind: "MUNICIPIO",
    isAttended: false,
  });
  const cidadeIntent = plan.mapIntents.find((m) => m.sourceTable === "cidades")!;
  assert.equal(cidadeIntent.sourceColumn, "cid_id");
  assert.equal(cidadeIntent.sourceKey, "1");
  assert.equal(cidadeIntent.targetCode, "1000000");
  assert.equal(cidadeIntent.isAttended, true);
});

test("as três divergências viram issues e sugestão nunca vira escrita", () => {
  const municipalities = [
    { cid_cod: "3550308", cid_nome: "São Paulo", cid_uf: "SP" },
    { cid_cod: "3304557", cid_nome: "Rio de Janeiro", cid_uf: "RJ" },
    { cid_cod: "4106902", cid_nome: "Curitiba", cid_uf: "PR" },
  ];
  const plan = planFor({
    cidades: [
      { cid_id: "1", cid_cod: "", cid_nome: "Sao Paulo", cid_uf: "SP", cid_id_uf: "SP", cid_apagao: "N", cid_apagado: "N" },
      { cid_id: "2", cid_cod: "9999999", cid_nome: "Rio de Janero", cid_uf: "RJ", cid_id_uf: "RJ", cid_apagao: "N", cid_apagado: "N" },
    ],
    cidadesIbge: municipalities,
    ufAtendida: [
      { uf_id: "1", uf_sigla: "SP", uf_apagado: "N" },
      { uf_id: "2", uf_sigla: "RJ", uf_apagado: "N" },
      { uf_id: "3", uf_sigla: "PR", uf_apagado: "N" },
      { uf_id: "4", uf_sigla: "XX", uf_apagado: "N" },
    ],
    unidFed: [
      { uf_uf: "SP", uf_cod_ibge: "35" },
      { uf_uf: "RJ", uf_cod_ibge: "33" },
      { uf_uf: "PR", uf_cod_ibge: "41" },
    ],
  });

  // Códigos fechados exatos, um por divergência, todos review com referência opaca.
  assert.deepEqual(
    plan.issues.map((i) => i.issueCode).sort(),
    ["GEOGRAPHIC_EMPTY_CODE", "GEOGRAPHIC_EXTRA_UF", "GEOGRAPHIC_NAME_MISMATCH"],
  );
  for (const issue of plan.issues) {
    assert.equal(issue.severity, "review");
    assert.match(issue.sourceKeyRef, /^[0-9a-f]{64}$/);
  }
  const empty = plan.issues.find((i) => i.issueCode === "GEOGRAPHIC_EMPTY_CODE")!;
  const mismatch = plan.issues.find((i) => i.issueCode === "GEOGRAPHIC_NAME_MISMATCH")!;
  const extra = plan.issues.find((i) => i.issueCode === "GEOGRAPHIC_EXTRA_UF")!;
  assert.equal(empty.sourceTable, "cidades");
  assert.equal(mismatch.sourceTable, "cidades");
  assert.equal(extra.sourceTable, "uf_atendida");

  // A sugestão nunca vira escrita: zero município atendido; as três UFs válidas são atendidas.
  assert.equal(plan.codes.filter((c) => c.kind === "MUNICIPIO" && c.isAttended).length, 0);
  assert.equal(plan.codes.filter((c) => c.kind === "UF" && c.isAttended).length, 3);

  // Preservação de 100%: até divergência e UF excedente continuam no acervo.
  assert.equal(plan.historicalRecords.length, 9);
  assert.equal(plan.mapIntents.length, 6);

  // Abraço com três pendências.
  assertGeographicPartition(plan.sourceAccounting);
  assert.deepEqual(plan.counters, { total: 12, projected: 9, held: 3, structureOnly: 0 });
});

test("cada campo do CSV tem destino ativo, histórico ou structure_only", () => {
  // Matriz completa: os 16 campos M12 de esquema-esperado.csv (linhas 172-181 e 844-881).
  const expectedFields: Readonly<Record<string, readonly string[]>> = {
    cidades: ["cid_id", "cid_cod", "cid_nome", "cid_id_uf", "cid_uf", "cid_apagao", "cid_apagado"],
    cidades_ibge: ["cid_cod", "cid_nome", "cid_uf"],
    uf_atendida: ["uf_id", "uf_sigla", "uf_apagado"],
    unid_fed: ["uf_uf", "uf_cod_ibge"],
    tabela_servicos: ["ts_cidade"],
  };
  assert.deepEqual(Object.keys(GEOGRAPHIC_SOURCE_TABLES).sort(), Object.keys(expectedFields).sort());
  assert.equal(
    Object.values(expectedFields).reduce((sum, fields) => sum + fields.length, 0),
    16,
  );
  const valid = new Set<string>(GEOGRAPHIC_FIELD_DESTINATIONS);
  for (const [table, fields] of Object.entries(expectedFields)) {
    const matrix = GEOGRAPHIC_SOURCE_TABLES[table]!;
    assert.deepEqual(Object.keys(matrix).sort(), [...fields].sort());
    for (const column of fields) {
      const destinations = matrix[column]!;
      assert.ok(destinations.length > 0, `${table}.${column} sem destino`);
      for (const destination of destinations) {
        assert.ok(valid.has(destination), `${table}.${column} destino inválido: ${destination}`);
      }
    }
  }
  assert.deepEqual(GEOGRAPHIC_SOURCE_TABLES.tabela_servicos!.ts_cidade, ["structure_only"]);

  // Descritor de ts_cidade para o caso vazio e artefato/contador zero por tabela vazia.
  const municipalities = [
    { cid_cod: "3550308", cid_nome: "São Paulo", cid_uf: "SP" },
    { cid_cod: "3304557", cid_nome: "Rio de Janeiro", cid_uf: "RJ" },
  ];
  const plan = planFor({
    cidadesIbge: municipalities,
    unidFed: [
      { uf_uf: "SP", uf_cod_ibge: "35" },
      { uf_uf: "RJ", uf_cod_ibge: "33" },
    ],
  });

  assert.deepEqual(plan.structureOnlyTables, [
    { sourceTable: "tabela_servicos", sourceColumn: "ts_cidade", destination: "structure_only", observedRows: 0 },
  ]);
  assert.equal(plan.counters.structureOnly, 0);
  assert.deepEqual(
    plan.sourceAccounting.find((r) => r.sourceTable === "tabela_servicos"),
    { sourceTable: "tabela_servicos", total: 0, projected: 0, held: 0, structureOnly: 0 },
  );
  assert.equal(plan.codes.some((c) => c.name === "tabela_servicos"), false);
  assert.equal(plan.historicalRecords.filter((r) => r.sourceTable === "tabela_servicos").length, 0);
  assert.equal(plan.mapIntents.filter((m) => m.sourceTable === "tabela_servicos").length, 0);
  assert.equal(plan.issues.filter((i) => i.sourceTable === "tabela_servicos").length, 0);
  assertGeographicPartition(plan.sourceAccounting);

  // Uma linha na virada é PARE: descritor structure_only não aceita dado.
  assert.throws(
    () => planFor({ tabelaServicos: [{ ts_cidade: "SP" }] }),
    /tabela_servicos/,
  );
});

test("linha apagada é preservada e não fica atendida", () => {
  const municipalities = [
    { cid_cod: "3550308", cid_nome: "São Paulo", cid_uf: "SP" },
    { cid_cod: "3304557", cid_nome: "Rio de Janeiro", cid_uf: "RJ" },
  ];
  const plan = planFor({
    cidades: [
      { cid_id: "1", cid_cod: "", cid_nome: "São Paulo", cid_uf: "SP", cid_id_uf: "SP", cid_apagao: "N", cid_apagado: "N" },
      { cid_id: "2", cid_cod: "", cid_nome: "Rio de Janeiro", cid_uf: "RJ", cid_id_uf: "RJ", cid_apagao: "N", cid_apagado: "S" },
    ],
    cidadesIbge: municipalities,
    unidFed: [
      { uf_uf: "SP", uf_cod_ibge: "35" },
      { uf_uf: "RJ", uf_cod_ibge: "33" },
    ],
  });

  // Apagada não fica atendida: só a ativa vira código atendido.
  const attendedMunicipality = plan.codes.filter((c) => c.kind === "MUNICIPIO" && c.isAttended);
  assert.equal(attendedMunicipality.length, 1);
  assert.equal(attendedMunicipality[0]!.code, "3550308");

  // Sem descarte: a apagada segue preservada como registro histórico.
  const deleted = plan.historicalRecords.find(
    (r) => r.sourceTable === "cidades" && r.sourceKey === "2",
  )!;
  assert.ok(deleted, "linha apagada não foi preservada");
  assert.equal(deleted.recordClass, "historical");
  assert.equal(deleted.periodState, "historical");
  assert.deepEqual(deleted.payload.cid_apagado, "S");
  assert.deepEqual(deleted.payload.cid_nome, "Rio de Janeiro");
  assert.equal(plan.historicalRecords.filter((r) => r.sourceTable === "cidades").length, 2);

  // Escrita projetada: 6 linhas lidas; a apagada conta como projetada (preservada, não espera).
  assert.deepEqual(plan.counters, { total: 6, projected: 6, held: 0, structureOnly: 0 });
  assert.equal(plan.issues.length, 0);
  assert.equal(plan.mapIntents.filter((m) => m.sourceTable === "cidades").length, 1);
});
test("linhas geográficas repetidas sem correspondência geram esperas distintas", () => {
  const plan = planFor({ cidades: [
    { cid_id: "1", cid_nome: "Ausente", cid_uf: "SP", cid_cod: "", cid_apagado: "N" },
    { cid_id: "2", cid_nome: "Ausente", cid_uf: "SP", cid_cod: "", cid_apagado: "N" },
  ] });
  assert.equal(plan.issues.length, 2);
  assert.equal(new Set(plan.issues.map((issue) => issue.sourceKeyRef)).size, 2);
  assert.ok(plan.issues.every((issue) => issue.issueCode === "GEOGRAPHIC_EMPTY_CODE"));
});
