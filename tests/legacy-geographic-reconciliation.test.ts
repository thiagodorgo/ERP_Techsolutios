import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import test from "node:test";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";

test("geografia divergente bloqueia e não divulga valores", () => {
  const report = reconcileLegacySnapshot({
    batchId: "00000000-0000-4000-8000-000000000001",
    tables: [], money: [], fiscal: [], media: [], parity: [],
    geography: [{ sourceTable: "cidades", sourceKey: "chave-privada", field: "cid_nome", sourceValue: "origem-privada", targetValue: "destino-privado" }],
  } as never);
  assert.equal(report.version, "legacy_reconciliation@2");
  assert.equal(report.status, "blocked");
  assert.ok(report.blockers.some((blocker) => blocker.code === "GEOGRAPHY_FIELD_MISMATCH"));
  assert.doesNotMatch(JSON.stringify(report), /chave-privada|origem-privada|destino-privado/);
});

test("geografia íntegra não bloqueia e mantém apenas agregados", () => {
  const report = reconcileLegacySnapshot({
    batchId: "00000000-0000-4000-8000-000000000001",
    tables: [], money: [], fiscal: [], media: [], parity: [],
    geography: [{ sourceTable: "cidades", sourceKey: "chave-privada", field: "cid_nome", sourceValue: "valor-privado", targetValue: "valor-privado" }],
  } as never);
  assert.equal(report.version, "legacy_reconciliation@2");
  assert.equal(report.status, "ready");
  assert.deepEqual(report.geography, {});
  assert.doesNotMatch(JSON.stringify(report), /chave-privada|valor-privado/);
});

test("o relatório bloqueado agrega divergências sem guardar chaves de origem", () => {
  const report = reconcileLegacySnapshot({
    batchId: "00000000-0000-4000-8000-000000000001",
    tables: [], money: [], fiscal: [], media: [], parity: [],
    geography: [
      { sourceTable: "cidades", sourceKey: "segredo-1", field: "cid_nome", sourceValue: "A", targetValue: "B" },
      { sourceTable: "cidades", sourceKey: "segredo-2", field: "cid_nome", sourceValue: "C", targetValue: "D" },
    ],
  } as never);
  assert.equal(report.geography?.["geography.cidades.cid_nome"], 2);
  assert.doesNotMatch(JSON.stringify(report), /segredo/);
});

test("agrega bloqueadores geográficos sem repetição", () => {
  const report = reconcileLegacySnapshot({
    batchId: "00000000-0000-4000-8000-000000000001", tables: [], money: [], fiscal: [], media: [], parity: [],
    geography: [
      { sourceTable: "cidades", sourceKey: "1", field: "cid_nome", sourceValue: "A", targetValue: "B" },
      { sourceTable: "cidades", sourceKey: "2", field: "cid_nome", sourceValue: "C", targetValue: "D" },
    ],
  } as never);
  assert.equal(report.blockers.length, 1);
  const { sourceRef, ...aggregate } = report.blockers[0]!;
  assert.deepEqual(aggregate, { code: "GEOGRAPHY_FIELD_MISMATCH", dimension: "geography.cidades.cid_nome", differenceCount: 2 });
  assert.match(sourceRef!, /^[a-f0-9]{64}$/);
});

test("relatório geográfico mantém integridade determinística", () => {
  const snapshot = { batchId: "00000000-0000-4000-8000-000000000001", tables: [], money: [], fiscal: [], media: [], parity: [], geography: [
    { sourceTable: "cidades", sourceKey: "1", field: "cid_nome", sourceValue: "A", targetValue: "B" },
    { sourceTable: "cidades", sourceKey: "2", field: "cid_uf", sourceValue: "C", targetValue: "D" },
  ] };
  assert.equal(reconcileLegacySnapshot(snapshot).integritySha256, reconcileLegacySnapshot({ ...snapshot, geography: [...snapshot.geography].reverse() }).integritySha256);
});

test("valor ausente difere de valor nulo", () => {
  const report = reconcileLegacySnapshot({ batchId: "00000000-0000-4000-8000-000000000001", tables: [], money: [], fiscal: [], media: [], parity: [], geography: [
    { sourceTable: "cidades", sourceKey: "1", field: "cid_nome", sourceValue: undefined, targetValue: null },
  ] });
  assert.equal(report.status, "blocked");
});

// A leitura rejeita relatórios com versões ou hashes inconsistentes.

// F11a: a leitura exige leitor de alcance e a organização inteira; sem ele a resposta é 503.
const organizationScope = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] } as never;

test("serviço rejeita grupos incompletos quando duas versões são lidas no mesmo lote", async () => {
  const { LegacyReconciliationService, LegacyReconciliationHttpError } = await import("../src/modules/legacy-import/reconciliation.service.js");
  const batchId = "00000000-0000-4000-8000-000000000001";
  const row = { report_version: "legacy_reconciliation@1", integrity_sha256: "hash", status: "ready", dimension: "counts", result: {}, updated_at: new Date(0) };
  const repository = { save: async () => {}, list: async () => [row, { ...row, report_version: "legacy_reconciliation@2", dimension: "geography" }] };
  const actor = { tenantId: "tenant-synthetic", userId: "user-synthetic", permissions: ["legacy_import:read", "legacy_import:read_reconciliation"] };
  const service = new LegacyReconciliationService(repository as never, organizationScope);
  await assert.rejects(service.get(actor as never, batchId), (error: unknown) => error instanceof LegacyReconciliationHttpError && error.statusCode === 409 && error.reason === "reconciliation_integrity_mismatch");
});

test("serviço rejeita dimensões com integridade divergente", async () => {
  const { LegacyReconciliationService, LegacyReconciliationHttpError } = await import("../src/modules/legacy-import/reconciliation.service.js");
  const batchId = "00000000-0000-4000-8000-000000000001";
  const row = { report_version: "legacy_reconciliation@2", integrity_sha256: "hash-a", status: "ready", dimension: "counts", result: {}, updated_at: new Date(0) };
  const repository = { save: async () => {}, list: async () => [row, { ...row, integrity_sha256: "hash-b", dimension: "geography" }] };
  const actor = { tenantId: "tenant-synthetic", userId: "user-synthetic", permissions: ["legacy_import:read", "legacy_import:read_reconciliation"] };
  const service = new LegacyReconciliationService(repository as never, organizationScope);
  await assert.rejects(service.get(actor as never, batchId), (error: unknown) => error instanceof LegacyReconciliationHttpError && error.statusCode === 409 && error.reason === "reconciliation_integrity_mismatch");
});

test("relatório legado sem geografia preserva a versão anterior", () => {
  const report = reconcileLegacySnapshot({ batchId: "00000000-0000-4000-8000-000000000001", tables: [], money: [], fiscal: [], media: [], parity: [] });
  assert.equal(report.version, "legacy_reconciliation@1");
  assert.equal(Object.hasOwn(report, "geography"), false);
});

test("geografia vazia produz relatório da versão 2 sem bloqueios", () => {
  const report = reconcileLegacySnapshot({ batchId: "00000000-0000-4000-8000-000000000001", tables: [], money: [], fiscal: [], media: [], parity: [], geography: [] });
  assert.equal(report.version, "legacy_reconciliation@2");
  assert.equal(report.status, "ready");
  assert.deepEqual(report.geography, {});
});

test("geografia rejeita nome de tabela inválido", () => {
  assert.throws(() => reconcileLegacySnapshot({ batchId: "00000000-0000-4000-8000-000000000001", tables: [], money: [], fiscal: [], media: [], parity: [], geography: [{ sourceTable: "inválida espaço", sourceKey: "1", field: "cid_nome", sourceValue: 1, targetValue: 2 }] }));
});

test("reconciliação geográfica exige referência opaca por divergência", () => {
  const report = reconcileLegacySnapshot({ batchId: "00000000-0000-4000-8000-000000000001", tables: [], money: [], fiscal: [], media: [], parity: [], geography: [
    { sourceTable: "cidades", sourceKey: "chave-privada", field: "cid_nome", sourceValue: "origem", targetValue: "destino" },
  ] });
  const blocker = report.blockers.find((item) => item.code === "GEOGRAPHY_FIELD_MISMATCH");
  assert.ok(blocker && "sourceRef" in blocker && typeof blocker.sourceRef === "string");
  assert.notEqual(blocker.sourceRef, "chave-privada");
});

// A referência deve continuar opaca ao agregar divergências.

test("serviço rejeita relatório com dimensão ausente", async () => {
  const { LegacyReconciliationService, LegacyReconciliationHttpError } = await import("../src/modules/legacy-import/reconciliation.service.js");
  const row = { report_version: "legacy_reconciliation@2", integrity_sha256: "hash", status: "ready", dimension: "counts", result: {}, updated_at: new Date(0) };
  const service = new LegacyReconciliationService({ save: async () => {}, list: async () => [row] } as never, organizationScope);
  const actor = { tenantId: "tenant-synthetic", userId: "user-synthetic", permissions: ["legacy_import:read", "legacy_import:read_reconciliation"] };
  await assert.rejects(service.get(actor as never, "00000000-0000-4000-8000-000000000001"), (error: unknown) => error instanceof LegacyReconciliationHttpError && error.reason === "reconciliation_integrity_mismatch");
});

// A reconciliação deve receber comparações derivadas da projeção e do estado persistido.
test("comparações geográficas identificam alteração no catálogo persistido", async () => {
  const { compareLegacyGeographicProjection } = await import("../src/modules/legacy-import/importers/geographic.import.js");
  const projection = { codes: [{ kind: "MUNICIPIO" as const, code: "3550308", name: "São Paulo", uf: "SP", version: "v1", isAttended: true }], historicalRecords: [], mapIntents: [], issues: [], structureOnlyTables: [], counters: { total: 0, projected: 0, held: 0, structureOnly: 0 }, sourceAccounting: [] };
  const comparisons = compareLegacyGeographicProjection(projection, { codes: [{ ...projection.codes[0], name: "Outro" }], historicalRecords: [], maps: [], issues: [], structureOnlyTables: [] });
  assert.ok(comparisons.some((row) => row.field === "name" && row.sourceValue !== row.targetValue));
});

test("comparações identificam histórico divergente", async () => {
  const { compareLegacyGeographicProjection } = await import("../src/modules/legacy-import/importers/geographic.import.js");
  const projection = { codes: [], historicalRecords: [{ sourceTable: "cidades", sourceKey: "1", payload: { cid_nome: "Origem" } }], mapIntents: [], issues: [], structureOnlyTables: [], counters: { total: 0, projected: 0, held: 0, structureOnly: 0 }, sourceAccounting: [] };
  const rows = compareLegacyGeographicProjection(projection as never, { codes: [], historicalRecords: [{ sourceTable: "cidades", sourceKey: "1", payload: { cid_nome: "Alterado" } }], maps: [], issues: [], structureOnlyTables: [] });
  assert.ok(rows.some((row) => row.sourceTable === "cidades" && row.field === "cid_nome" && row.sourceValue !== row.targetValue));
});

test("reconciliação compara geografia entregue pelo repositório", async () => {
  const { LegacyReconciliationService } = await import("../src/modules/legacy-import/reconciliation.service.js");
  const snapshot = { batchId: "00000000-0000-4000-8000-000000000001", geographicProjection: { codes: [], historicalRecords: [], mapIntents: [], issues: [], structureOnlyTables: [], counters: { total: 0, projected: 0, held: 0, structureOnly: 0 }, sourceAccounting: [] }, tables: [], money: [], fiscal: [], media: [], parity: [] };
  const comparisons = [{ sourceTable: "cidades", sourceKey: "1", field: "cid_nome", sourceValue: "Origem", targetValue: "Alterado" }];
  let saved: unknown;
  const service = new LegacyReconciliationService({ save: async (_tenant: string, _actor: string | null, report: unknown) => { saved = report; }, list: async () => [], geographicComparisons: async () => comparisons } as never);
  const report = await service.generate("tenant", null, snapshot);
  assert.equal(report.status, "blocked");
  assert.equal(report.version, "legacy_reconciliation@2");
  assert.equal(saved, report);
  // Quem monta a evidência recebe a mesma comparação, sem ler de novo.
  const measured = await service.record("tenant", null, snapshot);
  assert.deepEqual(measured, { report, snapshot: { ...snapshot, geography: comparisons } });
});

test("comparações detectam mapa, espera e descritor ausentes", async () => {
  const { compareLegacyGeographicProjection } = await import("../src/modules/legacy-import/importers/geographic.import.js");
  const projection = {
    codes: [], historicalRecords: [],
    mapIntents: [{ sourceTable: "cidades", sourceColumn: "cid_id", sourceKey: "1", targetModel: "GeographicCode", targetCode: "3550308", targetKind: "MUNICIPIO", isAttended: true }],
    issues: [{ sourceTable: "cidades", sourceKeyRef: "ref", issueCode: "GEOGRAPHIC_NAME_MISMATCH" }],
    structureOnlyTables: [{ sourceTable: "tabela_servicos", sourceColumn: "ts_cidade", destination: "structure_only", observedRows: 0 }],
    counters: { total: 0, projected: 0, held: 0, structureOnly: 0 }, sourceAccounting: [],
  };
  const rows = compareLegacyGeographicProjection(projection as never, { codes: [], historicalRecords: [], maps: [], issues: [], structureOnlyTables: [] });
  for (const field of ["map", "issue", "structure_only"]) {
    assert.ok(rows.some((row) => row.field === field && row.sourceValue !== row.targetValue), field);
  }
});

test("comparações detectam histórico ausente mesmo com payload vazio", async () => {
  const { compareLegacyGeographicProjection } = await import("../src/modules/legacy-import/importers/geographic.import.js");
  const projection = { codes: [], historicalRecords: [{ sourceTable: "cidades", sourceKey: "1", payload: {} }], mapIntents: [], issues: [], structureOnlyTables: [], counters: { total: 0, projected: 0, held: 0, structureOnly: 0 }, sourceAccounting: [] };
  const rows = compareLegacyGeographicProjection(projection as never, { codes: [], historicalRecords: [], maps: [], issues: [], structureOnlyTables: [] });
  assert.ok(rows.some((row) => row.sourceTable === "cidades" && row.sourceKey === "1" && row.sourceValue !== row.targetValue));
});

test("comparações identificam mapa divergente mesmo com outros mapas presentes", async () => {
  const { compareLegacyGeographicProjection } = await import("../src/modules/legacy-import/importers/geographic.import.js");
  const map = { sourceTable: "cidades", sourceColumn: "cid_id", sourceKey: "1", targetModel: "GeographicCode", targetCode: "3550308", targetKind: "MUNICIPIO", isAttended: true };
  const projection = { codes: [], historicalRecords: [], mapIntents: [map], issues: [], structureOnlyTables: [], counters: { total: 0, projected: 0, held: 0, structureOnly: 0 }, sourceAccounting: [] };
  const rows = compareLegacyGeographicProjection(projection as never, { codes: [], historicalRecords: [], maps: [{ ...map, targetCode: "9999999" }], issues: [], structureOnlyTables: [] });
  assert.ok(rows.some((row) => row.field === "map" && row.sourceValue !== row.targetValue));
});

// --- Cenário íntegro: projeção e estado persistido casam por chave natural. ---

function intactProjection() {
  return {
    codes: [{ kind: "MUNICIPIO", code: "3550308", name: "São Paulo", uf: "SP", version: "v1", isAttended: true }],
    historicalRecords: [{ sourceTable: "cidades", sourceKey: "1", payload: { cid_id: "1", cid_nome: "São Paulo", cid_uf: "SP", cid_cod: "3550308" } }],
    mapIntents: [{ sourceTable: "cidades", sourceColumn: "cid_id", sourceKey: "1", targetModel: "GeographicCode", targetCode: "3550308", targetKind: "MUNICIPIO", isAttended: true }],
    issues: [],
    structureOnlyTables: [{ sourceTable: "tabela_servicos", sourceColumn: "ts_cidade", destination: "structure_only", observedRows: 0 }],
    counters: { total: 0, projected: 0, held: 0, structureOnly: 0 },
    sourceAccounting: [],
  };
}

function intactPersisted() {
  return {
    codes: [{ kind: "MUNICIPIO", code: "3550308", name: "São Paulo", uf: "SP", version: "v1", isAttended: true }],
    historicalRecords: [{ sourceTable: "cidades", sourceKey: "1", payload: { cid_id: "1", cid_nome: "São Paulo", cid_uf: "SP", cid_cod: "3550308" } }],
    maps: [{ sourceTable: "cidades", sourceKey: "1", targetModel: "GeographicCode", targetKind: "MUNICIPIO", targetCode: "3550308", isAttended: true }],
    issues: [],
    structureOnlyTables: [{ sourceTable: "tabela_servicos", sourceColumn: "ts_cidade", destination: "structure_only", observedRows: 0 }],
  };
}

const INTEGRO_BATCH = "00000000-0000-4000-8000-000000000001";

test("T-R-01 reconciliação fecha todos os campos no cenário íntegro", async () => {
  const { compareLegacyGeographicProjection } = await import("../src/modules/legacy-import/importers/geographic.import.js");
  const rows = compareLegacyGeographicProjection(intactProjection() as never, intactPersisted());
  assert.ok(rows.length > 0, "o cenário íntegro produz comparações");
  const divergent = rows.filter((row) => !isDeepStrictEqual(row.sourceValue, row.targetValue));
  assert.deepEqual(divergent, []);
  const report = reconcileLegacySnapshot({ batchId: INTEGRO_BATCH, tables: [], money: [], fiscal: [], media: [], parity: [], geography: rows });
  assert.equal(report.version, "legacy_reconciliation@2");
  assert.equal(report.status, "ready");
  assert.deepEqual(report.geography, {});
});

test("T-R-02 mutação de cada campo do catálogo vira GEOGRAPHY_FIELD_MISMATCH", async () => {
  const { compareLegacyGeographicProjection } = await import("../src/modules/legacy-import/importers/geographic.import.js");
  const fieldMutations = {
    name: "Outro",
    uf: "RJ",
    version: "v2",
    isAttended: false,
  } as const;
  for (const [field, value] of Object.entries(fieldMutations)) {
    const persisted = {
      ...intactPersisted(),
      codes: intactPersisted().codes.map((code) => ({ ...code, [field]: value })),
    };
    const rows = compareLegacyGeographicProjection(intactProjection() as never, persisted);
    assert.ok(rows.some((row) => !isDeepStrictEqual(row.sourceValue, row.targetValue)), field);
    const report = reconcileLegacySnapshot({ batchId: INTEGRO_BATCH, tables: [], money: [], fiscal: [], media: [], parity: [], geography: rows });
    assert.equal(report.status, "blocked", field);
    assert.ok(report.blockers.some((blocker) => blocker.code === "GEOGRAPHY_FIELD_MISMATCH"), field);
  }
});

test("T-R-02 mutação de histórico, mapa, issue e estrutura vira GEOGRAPHY_FIELD_MISMATCH", async () => {
  const { compareLegacyGeographicProjection } = await import("../src/modules/legacy-import/importers/geographic.import.js");
  const scenarios = [
    ["histórico", { ...intactPersisted(), historicalRecords: [{ sourceTable: "cidades", sourceKey: "1", payload: { cid_id: "1", cid_nome: "Outro", cid_uf: "SP", cid_cod: "3550308" } }] }],
    ["mapa", { ...intactPersisted(), maps: [{ sourceTable: "cidades", sourceKey: "1", targetModel: "GeographicCode", targetKind: "MUNICIPIO", targetCode: "9999999", isAttended: true }] }],
    ["issue", { ...intactPersisted(), issues: [] }],
    ["estrutura", { ...intactPersisted(), structureOnlyTables: [{ sourceTable: "tabela_servicos", sourceColumn: "ts_cidade", destination: "structure_only", observedRows: 5 }] }],
  ] as const;
  const projectionComIssue = { ...intactProjection(), issues: [{ sourceTable: "cidades", sourceKeyRef: "ref", issueCode: "GEOGRAPHIC_NAME_MISMATCH", severity: "review", reason: "grafia" }] };
  for (const [label, persisted] of scenarios) {
    const projection = label === "issue" ? projectionComIssue : intactProjection();
    const rows = compareLegacyGeographicProjection(projection as never, persisted);
    assert.ok(rows.some((row) => !isDeepStrictEqual(row.sourceValue, row.targetValue)), label);
    const report = reconcileLegacySnapshot({ batchId: INTEGRO_BATCH, tables: [], money: [], fiscal: [], media: [], parity: [], geography: rows });
    assert.equal(report.status, "blocked", label);
    assert.ok(report.blockers.some((blocker) => blocker.code === "GEOGRAPHY_FIELD_MISMATCH"), label);
  }
});

test("T-R-02 mutação de versão/UF do catálogo não deixa a comparação vazar chave", async () => {
  const { compareLegacyGeographicProjection } = await import("../src/modules/legacy-import/importers/geographic.import.js");
  const rows = compareLegacyGeographicProjection(intactProjection() as never, {
    ...intactPersisted(),
    codes: intactPersisted().codes.map((code) => ({ ...code, name: "chave-secreta" })),
  });
  const report = reconcileLegacySnapshot({ batchId: INTEGRO_BATCH, tables: [], money: [], fiscal: [], media: [], parity: [], geography: rows });
  assert.equal(report.status, "blocked");
  assert.doesNotMatch(JSON.stringify(report), /chave-secreta/);
});

test("T-R-05 endereço e saída preservam cidade, UF e IBGE campo a campo", async () => {
  const { planLegacyGeography } = await import("../src/modules/legacy-import/importers/geographic.js");
  const plan = planLegacyGeography({
    sourceSystem: "synthetic",
    version: "v1",
    cidades: [{ cid_id: "9", cid_nome: "São Paulo", cid_uf: "SP", cid_cod: "3550308" }],
    cidadesIbge: [{ cid_cod: "3550308", cid_nome: "São Paulo", cid_uf: "SP" }],
    ufAtendida: [],
    unidFed: [],
    tabelaServicos: [],
  });
  const attended = plan.codes.find((code) => code.isAttended && code.kind === "MUNICIPIO");
  assert.ok(attended, "cidade atendida projetada");
  assert.equal(attended.name, "São Paulo");
  assert.equal(attended.uf, "SP");
  assert.equal(attended.code, "3550308");
  const record = plan.historicalRecords.find((row) => row.sourceTable === "cidades" && row.sourceKey === "9");
  assert.ok(record, "acervo preserva a linha de cidades");
  const payload = record.payload as Record<string, unknown>;
  assert.equal(payload.cid_nome, "São Paulo");
  assert.equal(payload.cid_uf, "SP");
  assert.equal(payload.cid_cod, "3550308");
});
