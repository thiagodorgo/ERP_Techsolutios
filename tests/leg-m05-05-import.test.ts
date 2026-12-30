import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { LegacyImportBatchRunner } from "../src/modules/legacy-import/import-batch.runner.js";
import type { LegacyImportRepository } from "../src/modules/legacy-import/legacy-import.types.js";

import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS, assertLegacyArchiveProjection } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { toLegacyArchiveRecordDto } from "../src/modules/legacy-archive/legacy-archive.dto.js";
import { transformLegacyRow } from "../src/modules/legacy-import/legacy-row.transformer.js";
import type { LegacyColumnPlan } from "../src/modules/legacy-import/legacy-column-plan.js";
import { archiveLegacyM05, type M05ArchiveTarget } from "../src/modules/legacy-import/importers/m05.import.js";
import { LEGACY_M05_TABLES } from "../src/modules/legacy-import/importers/m05.js";
import type { LegacyHistoricalRecordInput } from "../src/modules/legacy-import/legacy-import.types.js";
import type { LegacyImportIssueDraft } from "../src/modules/legacy-import/legacy-import-issues.types.js";
import { FINANCIAL_LEGACY_SOURCES, parseLegacyArchiveFilters } from "../src/modules/legacy-archive/legacy-archive.validators.js";
import { LEGACY_FINANCIAL_SOURCES, LEGACY_SCREEN_SOURCES } from "../frontend/src/modules/legacy-archive/legacy-archive.types.js";
import { legacyHoldIssueLabel } from "../frontend/src/modules/legacy-archive/legacy-archive.labels.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import { InMemoryLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation.repository.js";
import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";
import { InMemoryPayoutRepository } from "../src/modules/payouts/payout.repository.js";
import { PayoutService } from "../src/modules/payouts/payout.service.js";
import { syntheticReconciliationSnapshot } from "./legacy-reconcile-test-support.js";

const SOURCES = ["patios", "patio_split", "itens_planilha_setor_split", "pessoas"] as const;
const COUNTS = { patios: 40, patio_split: 9, itens_planilha_setor_split: 9, pessoas: 40 } as const;
const KEY_COLUMNS = { patios: "pa_id", patio_split: "ps_id", itens_planilha_setor_split: "ips_id", pessoas: "pe_id" } as const;

// A-01: as quatro entradas do sistema antigo que gravavam rateio, e a fonte de cada uma. Nenhuma tem linha na cópia.
const ABSENT_STRUCTURES = {
  "E-003": "perc_rateio_contas",
  "E-084": "rateio_contas",
  "E-090": "rateio_contas",
  "E-096": "rateio_contas",
} as const;

test("B-LEG-M05-05 A-01: E-003, E-084, E-090 e E-096 constam só como estrutura e não admitem linha", () => {
  for (const [item, source] of Object.entries(ABSENT_STRUCTURES)) {
    const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[source]!;
    assert.ok(schema, `${item}: ${source} registrada`);
    assert.equal(schema.structureOnly, true, item);
    assert.deepEqual([schema.payloadFields, schema.attachmentFields, schema.redactedFields, schema.structureFields], [[], [], [], []], item);
    assert.ok(!(LEGACY_M05_TABLES as readonly string[]).includes(source), `${item}: fora das tabelas com carga`);
    assert.throws(() => assertLegacyArchiveProjection(source, { valor: "1" }), undefined, `${item}: coluna inventada é recusada`);
  }
  // Nenhuma outra fonte do módulo é só estrutura: as com linhas seguem com carga integral.
  for (const source of SOURCES) assert.equal(LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[source]!.structureOnly, false, source);
});

test("B-LEG-M05-05 T-16: duas fontes ausentes constam só como estrutura com zero linhas", async () => {
  for (const source of ["perc_rateio_contas", "rateio_contas"] as const) {
    const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[source];
    assert.equal(schema.version, `${source}@1`);
    assert.equal(schema.structureOnly, true);
    assert.deepEqual([schema.payloadFields, schema.attachmentFields, schema.redactedFields, schema.structureFields], [[], [], [], []]);
  }
  const target: M05ArchiveTarget = {
    archive: async () => { throw new Error("linha inexistente não pode ser arquivada"); },
    hold: async () => { throw new Error("linha inexistente não gera issue"); },
    hasMap: async () => { throw new Error("linha inexistente não cria mapa"); },
    resolveYardId: async () => { throw new Error("linha inexistente não resolve pátio"); },
    findActiveYardPayoutProfile: async () => { throw new Error("linha inexistente não lê perfil"); },
    loadFiscalProfile: async () => { throw new Error("linha inexistente não lê perfil fiscal"); },
  };
  const result = await archiveLegacyM05({
    sourceSystem: "patio_legacy", importBatchId: "00000000-0000-4000-8000-000000000001",
    inventory: m05Inventory(), rows: {},
  }, target);
  assert.deepEqual({ archived: result.archived, held: result.held }, { archived: 0, held: 0 });
  const report = reconcileLegacySnapshot({
    batchId: "00000000-0000-4000-8000-000000000001",
    tables: result.tables, money: [], fiscal: [], media: [], parity: [],
  });
  for (const source of ["perc_rateio_contas", "rateio_contas"]) {
    assert.deepEqual(report.counts.tables.find((table) => table.sourceTable === source), {
      sourceTable: source, sourceCount: 0, preservedCount: 0, heldCount: 0,
      structureOnlyCount: 0, missingCount: 0, unexpectedCount: 0, closed: true,
    });
  }
});

test("B-LEG-M05-05 T-18: sete códigos de espera têm rótulos financeiros exatos", () => {
  const expected = {
    M05_E01: "Repasse sem percentual definido",
    M05_E02: "Recebedor de teste",
    M05_E03: "Soma do repasse diferente de 100%",
    M05_E04: "Correspondência não encontrada",
    M05_E05: "Percentual de pessoa só no histórico",
    M05_E06: "Percentual ou conta de repasse inválidos",
    M05_E07: "Recebedor do repasse não definido",
  } as const;
  for (const [code, label] of Object.entries(expected)) {
    assert.equal(legacyHoldIssueLabel(code), label, code);
    assert.notEqual(legacyHoldIssueLabel(code), "Outra ocorrência");
  }
});

test("B-LEG-M05-05 T-13: 98 colunas M05 têm classificação exata sem duplicata", () => {
  const inventory = readFileSync("docs/migracao-legado/esquema-esperado.csv", "utf8")
    .trim().split(/\r?\n/).slice(1).map((line) => line.split(";"));
  for (const source of SOURCES) {
    assert.doesNotThrow(() => assertLegacyArchiveProjection(source, {}), `${source}: projeção real aceita a origem`);
    const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[source];
    const actual = [
      ...schema.payloadFields, ...schema.attachmentFields, ...schema.redactedFields, ...schema.structureFields,
    ];
    const expected = inventory.filter(([table]) => table === source).map(([, column]) => column!);
    assert.equal(expected.length, COUNTS[source], source);
    assert.equal(new Set(actual).size, actual.length, `${source}: classificação duplicada`);
    assert.deepEqual([...actual].sort(), expected.sort(), `${source}: classificação incompleta`);
    assert.equal(schema.version, `${source}@1`);
    assert.equal(schema.structureOnly, false);
  }
  assert.deepEqual(
    [...LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.patios.redactedFields].sort(),
    ["pa_url_cameras", "pa_s2p_token", "pa_s2p_secretkey", "pa_s2p_tokensandbox", "pa_s2p_secretkeysandbox"].sort(),
  );
});

test("B-LEG-M05-05 T-13: transformador e DTO aceitam as quatro origens e barram segredo", () => {
  for (const source of SOURCES) {
    const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[source];
    const columns: LegacyColumnPlan[] = [
      ...schema.payloadFields.map((column) => ({
        itemId: `${source}.${column}`, description: "historico → HistoricalRecord", usage: "", table: source,
        column, destination: "historical_record" as const,
      })),
      ...schema.redactedFields.map((column) => ({
        itemId: `${source}.${column}`, description: "credencial removida (cofre segregado)", usage: "", table: source,
        column, destination: "credential_removed" as const,
      })),
    ];
    const row = Object.fromEntries(columns.map(({ column }) => [column, null])) as Record<string, unknown>;
    row[KEY_COLUMNS[source]] = "501";
    const result = transformLegacyRow({
      sourceSystem: "patio_legacy", table: source, keyColumns: [KEY_COLUMNS[source]], columns,
    }, row);
    assert.equal(result.record.sourceTable, source);
    assert.equal(result.record.payloadSchemaVersion, `${source}@1`);
    assert.match(result.record.integritySha256, /^[a-f0-9]{64}$/);
    assertLegacyArchiveProjection(source, result.record.payload);
    const dto = toLegacyArchiveRecordDto({
      id: "00000000-0000-4000-8000-000000000001", source_table: source,
      record_class: result.record.recordClass, period_state: result.record.periodState,
      business_date: null, payload: result.record.payload,
      payload_schema_version: result.record.payloadSchemaVersion, imported_at: new Date("2026-01-01T00:00:00Z"),
    });
    assert.equal(dto.sourceTable, source);
    assert.equal(dto.payloadSchemaVersion, `${source}@1`);
    for (const field of schema.redactedFields) {
      assert.equal(Object.hasOwn(result.record.payload, field), false, `${source}.${field} entrou no acervo consultável`);
      assert.equal(dto.payload[field], "credencial removida");
    }
    assert.throws(() => assertLegacyArchiveProjection(source, { ...result.record.payload, unknown_field: "x" }));
    if (schema.redactedFields.length > 0) {
      assert.throws(() => assertLegacyArchiveProjection(source, { ...result.record.payload, [schema.redactedFields[0]!]: "segredo" }));
    }
  }
});

test("B-LEG-M05-05 T-09: diferença de uma linha bloqueia fecho; manifesto correto fecha", async () => {
  const archivedRows: string[] = [];
  const target: M05ArchiveTarget = {
    archive: async (record) => { archivedRows.push(`${record.sourceTable}:${record.sourceKey}`); },
    hold: async () => {},
    hasMap: async () => true,
    resolveYardId: async () => "00000000-0000-4000-8000-0000000000aa",
    findActiveYardPayoutProfile: async () => ({
      id: "00000000-0000-4000-8000-0000000000bb",
      tenantId: "00000000-0000-4000-8000-0000000000cc",
      yardId: "00000000-0000-4000-8000-0000000000aa",
      receiptMode: "CARD_MACHINE_MANUAL",
      version: 1,
      status: "ACTIVE",
      shares: [],
    }),
    loadFiscalProfile: async () => { throw new Error("maquininha não lê perfil fiscal"); },
  };
  const result = await archiveLegacyM05({
    sourceSystem: "patio_legacy", importBatchId: "00000000-0000-4000-8000-000000000009",
    inventory: m05Inventory(),
    rows: {
      patios: [m05Row("patios", "1", { pa_perc: "75,25" })],
      patio_split: [m05Row("patio_split", "2", { ps_patio: "1", ps_nome_pessoa: "Teste", ps_perc: "40" })],
    },
  }, target);
  assert.equal(result.archived, 2);
  assert.equal(archivedRows.length, 2);
  assert.ok(archivedRows.includes("patio_split:2"), "E02 original preservado no acervo");
  const manifestBatchId = "00000000-0000-4000-8000-000000000009";
  const correct = reconcileLegacySnapshot({ batchId: manifestBatchId, tables: result.tables, money: [], fiscal: [], media: [], parity: [] });
  assert.equal(correct.status, "ready");
  assert.equal(correct.counts.closedTables, result.tables.length);
  const oneShort = result.tables.map((table) => table.sourceTable === "patios"
    ? { ...table, preservedKeys: table.preservedKeys.slice(0, -1) }
    : table);
  const blocked = reconcileLegacySnapshot({ batchId: manifestBatchId, tables: oneShort, money: [], fiscal: [], media: [], parity: [] });
  const patios = blocked.counts.tables.find((table) => table.sourceTable === "patios")!;
  assert.equal(patios.closed, false);
  assert.equal(patios.missingCount, 1);
  assert.equal(blocked.status, "blocked");
});

test("B-LEG-M05-05 T-09: resumo divergente bloqueia a conferência publicada em qualquer versão", async () => {
  const tenantId = randomUUID();
  const snapshot = syntheticReconciliationSnapshot();
  const summaries = new Map<string, unknown>();
  const repository = new InMemoryLegacyReconciliationRepository();
  const service = new LegacyReconciliationService({
    list: repository.list.bind(repository),
    save: repository.save.bind(repository),
    payoutSummary: async (_tenantId, batchId) => summaries.get(batchId),
  }, { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] });
  const actor = { tenantId, userId: randomUUID(), roles: [], explicitPermissions: true,
    permissions: ["legacy_import:read", "legacy_import:read_reconciliation"] as const };
  const original = await service.generate(tenantId, null, snapshot);
  const geography = await service.generate(tenantId, null, { ...snapshot, geography: [] });
  const blockedSnapshot = { ...snapshot, batchId: randomUUID(), media: [{ ...snapshot.media[0]!, objectPresent: false }] };
  await service.generate(tenantId, null, blockedSnapshot);

  const versions = [undefined, original.version, geography.version];
  for (const version of versions) {
    const report = await service.get(actor, snapshot.batchId, version);
    assert.equal(report.status, "ready", `lote anterior sem resumo, versão ${version}`);
    assert.equal(Object.hasOwn(report, "m05PayoutSummary"), false);
  }
  const summary = { version: 1, rowsRead: 8, rowsArchived: 8, draftsCreated: 3,
    issuesByCode: { M05_E01: 1, M05_E02: 2, M05_E03: 3, M05_E04: 4, M05_E05: 5, M05_E06: 6 } };
  summaries.set(blockedSnapshot.batchId, summary);
  assert.equal((await service.get(actor, blockedSnapshot.batchId)).status, "blocked", "a mídia segue bloqueando");
  summaries.set(snapshot.batchId, { ...summary, version: 2, rowsArchived: 7 });
  const invalid = await service.get(actor, snapshot.batchId);
  assert.equal(invalid.status, "blocked", "resumo de versão desconhecida não libera a conferência");
  assert.equal(Object.hasOwn(invalid, "m05PayoutSummary"), false);

  for (const rowsArchived of [8, 7, 9]) {
    const expected = { ...summary, rowsArchived };
    summaries.set(snapshot.batchId, expected);
    for (const version of versions) {
      const report = await service.get(actor, snapshot.batchId, version);
      assert.deepEqual(report.m05PayoutSummary, expected);
      assert.equal(report.status, rowsArchived === 8 ? "ready" : "blocked", `8 lidas, ${rowsArchived} arquivadas, versão ${version}`);
    }
  }
});

function m05Row(source: typeof SOURCES[number], key: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[source];
  return {
    ...Object.fromEntries([...schema.payloadFields, ...schema.redactedFields].map((field) => [field, null])),
    [KEY_COLUMNS[source]]: key,
    ...overrides,
  };
}

function m05Inventory() {
  return LEGACY_M05_TABLES.flatMap((source) => {
    const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[source];
    return [...schema.payloadFields, ...schema.redactedFields].map((column) => ({
      itemId: `${source}.${column}`, description: "historico → HistoricalRecord", usage: "",
    }));
  });
}

test("T-46 E02: lote só com teste pode encerrar, preserva o original e zera os totais", async () => {
  const records: LegacyHistoricalRecordInput[] = [];
  const issues: LegacyImportIssueDraft[] = [];
  const snapshot = syntheticReconciliationSnapshot();
  const result = await archiveLegacyM05({
    sourceSystem: "patio_legacy", importBatchId: snapshot.batchId, inventory: m05Inventory(),
    rows: { patio_split: [m05Row("patio_split", "46", { ps_nome_pessoa: "Teste", ps_perc: "40" })] },
  }, {
    archive: async (record) => { records.push(record); },
    hold: async (issue) => { issues.push(issue); },
    hasMap: async () => true,
    resolveYardId: async () => null,
    findActiveYardPayoutProfile: async () => null,
    loadFiscalProfile: async () => { throw new Error("teste não gera regra de repasse"); },
  });
  assert.equal(result.archived, 1);
  assert.deepEqual(result.payoutDecisions, []);
  assert.equal(records[0]?.sourceKey, "46");
  assert.equal(records[0]?.recordClass, "test");
  assert.equal(records[0]?.payload.ps_nome_pessoa, "Teste");
  assert.equal(records[0]?.payload.ps_perc, "40");
  assert.deepEqual(issues.map(({ issueCode }) => issueCode), ["M05_E02"]);
  assert.equal(issues[0]!.severity, "info", "E02 isolada deve permitir o fechamento do lote");
  assert.match(issues[0]!.reason, /fora dos totais financeiros/);

  const report = reconcileLegacySnapshot({
    ...snapshot, tables: result.tables,
    money: [{ ...snapshot.money[0]!, recordClass: records[0]!.recordClass }],
  });
  assert.equal(report.status, "ready");
  assert.equal(report.money.excludedTestRows, 1);
  assert.deepEqual(report.money.groups, []);
  for (const total of Object.values(report.money.totals)) {
    assert.deepEqual(total, { sourceCents: "0", targetCents: "0", differenceCents: "0" });
  }
});

test("B-LEG-M05-05 T-01/T-02/T-04/T-05/T-06: importa acervo e E01–E07 sem regra viva", async () => {
  const records: LegacyHistoricalRecordInput[] = [];
  const issues: LegacyImportIssueDraft[] = [];
  const events: string[] = [];
  const target: M05ArchiveTarget = {
    archive: async (record) => { records.push(record); events.push(`archive:${record.sourceTable}:${record.sourceKey}`); },
    hold: async (issue) => { issues.push(issue); events.push(`hold:${issue.sourceTable}:${issue.issueCode}`); },
    hasMap: async () => false,
    resolveYardId: async () => null,
    findActiveYardPayoutProfile: async () => { throw new Error("pátio sem mapa não lê perfil"); },
    loadFiscalProfile: async () => { throw new Error("pátio sem mapa não lê perfil fiscal"); },
  };
  const result = await archiveLegacyM05({
    sourceSystem: "patio_legacy", importBatchId: "00000000-0000-4000-8000-000000000001",
    inventory: m05Inventory(), paidYardSourceKeys: ["1"],
    rows: {
      patios: [
        m05Row("patios", "1", { pa_perc: "0", pa_s2p_id: "gateway-old" }),
        m05Row("patios", "2", { pa_perc: "101" }),
        m05Row("patios", "3", { pa_perc: "75,25", pa_apagado: "S" }),
        m05Row("patios", "7", { pa_perc: "", pa_s2p_id: "gateway-old" }),
      ],
      patio_split: [m05Row("patio_split", "4", { ps_patio: "1", ps_nome_pessoa: "Teste", ps_perc: "40" })],
      itens_planilha_setor_split: [m05Row("itens_planilha_setor_split", "5", { ips_patio: "1", ips_perc: "80" })],
      pessoas: [m05Row("pessoas", "6", { pe_percentual: "25" })],
    },
  }, target);
  assert.equal(result.archived, 7);
  assert.equal(records.length, 7);
  assert.deepEqual(new Set(issues.map((issue) => issue.issueCode)), new Set([
    "M05_E01", "M05_E02", "M05_E03", "M05_E04", "M05_E05", "M05_E06", "M05_E07",
  ]));
  assert.equal(issues.filter((issue) => issue.issueCode === "M05_E01").length, 1);
  assert.equal(records.find((record) => record.sourceTable === "patio_split")?.recordClass, "test");
  for (const record of records) {
    assert.equal(record.recordMaps[0]?.sourceTable, record.sourceTable);
    assert.equal(record.recordMaps[0]?.sourceKey, record.sourceKey);
    assert.match(record.integritySha256, /^[a-f0-9]{64}$/);
    const firstHold = events.findIndex((event) => event.startsWith(`hold:${record.sourceTable}:`));
    if (firstHold >= 0) assert.ok(events.findIndex((event) => event.startsWith(`archive:${record.sourceTable}:`)) < firstHold);
  }
  for (const issue of issues) {
    assert.match(issue.sourceKeyRef, /^[a-f0-9]{64}$/);
    assert.equal(JSON.stringify(issue).includes("gateway-old"), false);
  }
  assert.equal(Object.hasOwn(records[0]!.payload, "pa_s2p_token"), false);
  assert.equal(Object.hasOwn(records[0]!.payload, "pa_s2p_id"), true);
});

test("B-LEG-M05-05 T-15: quatro origens M05 espelhadas nas telas e no gate financeiro", () => {
  for (const source of SOURCES) {
    const screen = source === "pessoas" ? "people" : "yard";
    assert.ok(LEGACY_SCREEN_SOURCES[screen].includes(source), `${source}: tela frontend`);
    assert.equal(parseLegacyArchiveFilters({ screen, source_table: source }).sourceTable, source);
    assert.ok(LEGACY_FINANCIAL_SOURCES.includes(source), `${source}: gate frontend`);
    assert.ok(FINANCIAL_LEGACY_SOURCES.includes(source), `${source}: gate backend`);
  }
  // O contrato de paridade total do M11-08a é obrigatório assim que seu T-12 entrar na main.
  if (existsSync("tests/leg-m11-08-url-contract.test.ts")) {
    for (const screen of ["yard", "people", "access_log", "media"] as const) {
      const backend = Object.keys(LEGACY_ARCHIVE_PAYLOAD_SCHEMAS).filter((source) => {
        try { parseLegacyArchiveFilters({ screen, source_table: source }); return true; } catch { return false; }
      }).sort();
      assert.equal(new Set(LEGACY_SCREEN_SOURCES[screen]).size, LEGACY_SCREEN_SOURCES[screen].length);
      assert.deepEqual([...LEGACY_SCREEN_SOURCES[screen]].sort(), backend, screen);
    }
    assert.equal(new Set(LEGACY_FINANCIAL_SOURCES).size, LEGACY_FINANCIAL_SOURCES.length);
    assert.deepEqual([...LEGACY_FINANCIAL_SOURCES].sort(), [...FINANCIAL_LEGACY_SOURCES].sort());
  }
});

// T-22 (importação, memória): o alvo lê o perfil pelo repositório de repasse real em memória. Pátio sem perfil, com
// dois recebedores soltos, não ganha DRAFT nem recebedor inventado: uma M05_E07 com a razão literal. Recarga repete a
// mesma decisão; depois que o Financeiro publica um perfil válido, a recarga decide DRAFT.
test("B-LEG-M05-05 T-22: sem perfil, dois recebedores soltos não viram DRAFT; recarga não duplica; perfil depois decide", async () => {
  const tenantId = "00000000-0000-4000-8000-0000000000e1";
  const yardId = "00000000-0000-4000-8000-0000000000e2";
  const actor = { tenantId, userId: "00000000-0000-4000-8000-0000000000e3" };
  const repository = new InMemoryPayoutRepository();
  const payouts = new PayoutService(repository, () => new Date("2026-12-18T15:00:00Z"), {
    async listByUserForTenant() { return [{ scope_type: "ORGANIZATION" }]; },
  });
  const first = await payouts.createRecipient(actor, { effectiveFrom: "2026-01-01T00:00:00Z", yardId, displayName: "Recebedor solto 1", paymentAccountRef: "conta-sintetica" });
  await payouts.createRecipient(actor, { effectiveFrom: "2026-01-01T00:00:00Z", yardId, displayName: "Recebedor solto 2", paymentAccountRef: "conta-sintetica" });
  const run = async () => {
    const issues: LegacyImportIssueDraft[] = [];
    const result = await archiveLegacyM05({
      sourceSystem: "patio_legacy", importBatchId: "00000000-0000-4000-8000-0000000000e4", inventory: m05Inventory(),
      rows: { patios: [m05Row("patios", "1", { pa_perc: "75,25" })] },
    }, {
      archive: async () => {},
      hold: async (issue) => { issues.push(issue); },
      hasMap: async () => true,
      resolveYardId: async () => yardId,
      findActiveYardPayoutProfile: (id) => repository.findActiveYardPayoutProfile(tenantId, id),
      loadFiscalProfile: async () => ({
        businessDate: "2026-12-18",
        taxRules: (["MUNICIPAL", "STATE"] as const).map((taxLevel, index) => ({
          id: `00000000-0000-4000-8000-0000000000f${index}`, tenantId, scopeType: taxLevel === "STATE" ? "GROUP" as const : "YARD" as const,
          yardId: taxLevel === "STATE" ? undefined : yardId, economicGroupId: taxLevel === "STATE" ? "00000000-0000-4000-8000-0000000000f9" : undefined,
          taxLevel, taxCode: taxLevel === "STATE" ? "ICMS" : "ISS", ratePercent: "5", regime: "1", status: "ACTIVE" as const,
          approvedBy: actor.userId, approvedAt: new Date("2026-01-01T00:00:00Z"), createdBy: actor.userId, createdAt: new Date("2026-01-01T00:00:00Z"),
        })),
      }),
    });
    return { result, issues };
  };
  for (const attempt of ["carga", "recarga"]) {
    const { result, issues } = await run();
    assert.deepEqual(result.payoutDecisions, [], attempt);
    assert.deepEqual(issues.map((issue) => [issue.issueCode, issue.severity, issue.reason]), [
      ["M05_E07", "blocking", "Falta definir recebedor: regra de repasse do pátio não cadastrada."],
    ], attempt);
  }
  assert.equal(repository.listRules(tenantId).length, 0);
  assert.equal(repository.listRecipients(tenantId).length, 2, "nenhum recebedor inventado");
  await payouts.confirmRecipientAccount(actor, first.id, "conta-opaca");
  const profile = await payouts.publishYardPayoutProfile(actor, {
    yardId, receiptMode: "PLATFORM_ACCOUNT", shares: [{ recipientId: first.id, percentage: "100" }],
  });
  const later = await run();
  assert.deepEqual(later.result.payoutDecisions, [{ kind: "draft", sourceKey: "1", yardId, profileId: profile.id }]);
  assert.deepEqual(later.issues, []);
});


test("B-LEG-M05-05 T-09 / T-REP-RESUMO-REPLAY: resumo íntegro fecha, uma linha a menos impede finalização", async () => {
  const tenantId = randomUUID();
  const batchId = randomUUID();
  const summary = { version: 1, rowsRead: 8, rowsArchived: 8, draftsCreated: 3,
    issuesByCode: { M05_E01: 0, M05_E02: 2, M05_E03: 0, M05_E04: 1, M05_E05: 0, M05_E06: 0 } };
  let projectedSummary: unknown = summary;
  let finishes = 0;
  let batch: { id: string; source_organization_map_version: null; checkpoint: Record<string, unknown>;
    rows_read: bigint; rows_written: bigint; rows_held: bigint; rows_skipped_structure_only: bigint } = {
    id: batchId, source_organization_map_version: null, checkpoint: { nextTableIndex: 27, marker: 42 },
    rows_read: 0n, rows_written: 0n, rows_held: 0n, rows_skipped_structure_only: 0n };
  const repository = {
    findBatch: async () => ({ ...batch, target_yard_legacy_id: null, source_snapshot: "snapshot", extractor_version: "1",
      transformer_version: "1", dictionary_version: "1", scope: "archive" }),
    projectM05Archive: async () => {
      if (projectedSummary !== undefined) {
        batch = { ...batch, checkpoint: { ...batch.checkpoint, m05PayoutSummary: projectedSummary } };
      }
    },
    countOpenBlockingIssues: async () => 0,
    resumeBatch: async (_tenant: string, _batch: string, input: { checkpoint: typeof batch.checkpoint; state: string }) => {
      assert.equal(input.state, "done");
      finishes += 1;
      batch = { ...batch, checkpoint: input.checkpoint };
      return batch;
    },
  } as unknown as LegacyImportRepository;
  const tables = Array.from({ length: 27 }, (_, i) => ({ name: `table_${i}`, keyColumns: ["id"], rows: [] }));
  const columns = tables.map(({ name }) => ({ itemId: `${name}.id`, description: "historico", usage: "", table: name,
    column: "id", destination: "historical_record" as const }));
  const input = { tenantId, existingBatchId: batchId, sourceSystem: "synthetic", sourceSnapshot: "snapshot",
    extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: "archive" as const,
    tables, columns, manifest: Object.fromEntries(tables.map(({ name }) => [name, 0])),
    m05Projection: { inventory: [], rows: {} } };
  const runner = new LegacyImportBatchRunner(repository);
  const finished = await runner.run(input);
  assert.deepEqual(finished.checkpoint, { nextTableIndex: 27, marker: 42, m05PayoutSummary: summary, complete: true });
  const replay = await runner.run(input);
  assert.deepEqual(replay.checkpoint, finished.checkpoint);
  assert.equal(finishes, 2);

  projectedSummary = { ...summary, rowsArchived: 7 };
  batch = { ...batch, checkpoint: { nextTableIndex: 27, marker: 42 } };
  await assert.rejects(runner.run(input), /legacy_m05_archive_count_mismatch/);
  assert.equal(finishes, 2);
  assert.deepEqual(batch.checkpoint, { nextTableIndex: 27, marker: 42, m05PayoutSummary: projectedSummary });

  projectedSummary = { ...summary, rowsArchived: "8" };
  batch = { ...batch, checkpoint: { nextTableIndex: 27, marker: 42 } };
  await assert.rejects(runner.run(input), /legacy_m05_archive_count_mismatch/);
  assert.equal(finishes, 2);
  assert.deepEqual(batch.checkpoint, { nextTableIndex: 27, marker: 42, m05PayoutSummary: projectedSummary });

  projectedSummary = undefined;
  const checkpointWithoutPayoutEvidence = { nextTableIndex: 27, marker: 42 };
  batch = { ...batch, checkpoint: checkpointWithoutPayoutEvidence };
  await assert.rejects(runner.run(input), /legacy_m05_archive_count_mismatch/);
  assert.equal(finishes, 2);
  assert.deepEqual(batch.checkpoint, checkpointWithoutPayoutEvidence);
});
