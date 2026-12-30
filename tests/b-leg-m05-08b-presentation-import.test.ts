// B-LEG-M05-08b — projeção do arquivo M14 (veiculos_apresentar) e reconciliação das apresentações antigas.
// Suíte sem banco: o planejador puro é exercitado contra um alvo em memória que registra TODAS as escritas.
// Partição obrigatória: lidas = projetadas + repetidas + somente_histórico + em_espera.
import assert from "node:assert/strict";
import test from "node:test";
import { LegacyImportBatchRunner } from "../src/modules/legacy-import/import-batch.runner.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import type { LegacyImportRepository, ProjectLegacyM05PresentationsInput } from "../src/modules/legacy-import/legacy-import.types.js";
import { transformLegacyRow } from "../src/modules/legacy-import/legacy-row.transformer.js";

import {
  LEGACY_M05_PRESENTATION_ORIGIN_LABEL,
  LEGACY_M05_PRESENTATION_SOURCE_TABLE,
  projectLegacyM05Presentations,
  type LegacyM05PresentationProjection,
  type LegacyM05PresentationSourceRecord,
  type LegacyM05PresentationTarget,
  type M05PresentationCandidate,
} from "../src/modules/legacy-import/importers/m05.presentations.js";
import type { LegacyImportIssueDraft } from "../src/modules/legacy-import/legacy-import-issues.types.js";

const PAYLOAD_29_KEYS = [
  "ve_id", "ve_veic_placa", "ve_veic_chassi", "ve_veic_renavan", "ve_veic_marca",
  "ve_veic_modelo", "ve_veic_cor", "ve_prop_nome", "ve_prop_cpfcnpj", "ve_prop_cnh",
  "ve_prop_end", "ve_prop_end_num", "ve_prop_end_compl", "ve_prop_bairro", "ve_prop_cidade",
  "ve_prop_uf", "ve_prop_cep", "ve_prop_fone", "ve_data_saida", "ve_data_apresentacao",
  "ve_empresa", "ve_apagado", "ve_reparo", "ve_confirmado", "ve_status",
  "ve_obs", "ve_data_baixa", "ve_usuario", "ve_notificado",
] as const;

function payload29(overrides: Partial<Record<(typeof PAYLOAD_29_KEYS)[number], string | null>> = {}): Record<string, string | null> {
  const base: Record<string, string | null> = {};
  for (const key of PAYLOAD_29_KEYS) base[key] = null;
  return {
    ...base,
    ve_id: "1001",
    ve_veic_placa: "ABC1D23",
    ve_empresa: "1",
    ve_apagado: "N",
    ve_status: "Aberto",
    ve_data_saida: "2020-03-01",
    ...overrides,
  };
}

function record(sourceKey: string, payload: Record<string, string | null>, payloadHash = `sha-${sourceKey}`): LegacyM05PresentationSourceRecord {
  return { id: `archive-${sourceKey}`, sourceKey, payloadHash, payload };
}

type FakeTargetState = {
  readonly persisted: LegacyM05PresentationProjection[];
  readonly maps: Array<{ sourceKey: string; targetId: string; relationType: string }>;
  readonly issues: LegacyImportIssueDraft[];
  readonly candidatesByKey: Map<string, readonly M05PresentationCandidate[]>;
  readonly existingBySourceKey: Map<string, { presentationId: string; payloadHash: string | null }>;
  persistCalls: number;
};

function fakeTarget(state?: Partial<FakeTargetState>): FakeTargetState & { target: LegacyM05PresentationTarget } {
  const full: FakeTargetState = {
    persisted: [],
    maps: [],
    issues: [],
    candidatesByKey: new Map(),
    existingBySourceKey: new Map(),
    persistCalls: 0,
    ...state,
  };
  const target: LegacyM05PresentationTarget = {
    findExistingProjection: async (sourceKey) => full.existingBySourceKey.get(sourceKey) ?? null,
    resolveCandidates: async (input) =>
      full.candidatesByKey.get(`${input.empresa}|${input.placa}|${input.dataSaida ?? ""}`) ?? [],
    persist: async (projection) => {
      full.persistCalls += 1;
      full.persisted.push(projection);
      const presentationId = `pres-${projection.sourceKey}`;
      full.existingBySourceKey.set(projection.sourceKey, { presentationId, payloadHash: projection.payloadHash });
      full.maps.push({ sourceKey: projection.sourceKey, targetId: presentationId, relationType: "1:1" });
      return { presentationId };
    },
    hold: async (issue) => {
      full.issues.push(issue);
    },
  };
  return Object.assign(full, { target });
}

const CANDIDATE: M05PresentationCandidate = {
  processId: "11111111-1111-4111-8111-111111111111",
  releaseId: "22222222-2222-4222-8222-222222222222",
  dueAt: new Date("2020-04-30T00:00:00.000Z"),
};

function withCandidate(fake: ReturnType<typeof fakeTarget>, placa = "ABC1D23", empresa = "1", dataSaida = "2020-03-01"): void {
  fake.candidatesByKey.set(`${empresa}|${placa}|${dataSaida}`, [CANDIDATE]);
}

const INPUT = { sourceSystem: "legacy-erp", importBatchId: "33333333-3333-4333-8333-333333333333", actorUserId: null };

test("M05-08b A14.2: a retomada do runner recupera as identidades do manifesto após o checkpoint", async () => {
  const table = LEGACY_M05_PRESENTATION_SOURCE_TABLE;
  const sourceSystem = "legacy-erp";
  const row = payload29({ ve_id: "A/1", ve_empresa: null });
  const names = [table, ...Array.from({ length: 26 }, (_, index) => `vazia_${index}`)];
  const tables = names.map((name) => ({ name, keyColumns: ["ve_id"], rows: name === table ? [row] : [] }));
  const columns = names.flatMap((name) => (name === table ? PAYLOAD_29_KEYS : ["ve_id"]).map((column) => ({
    table: name, column, itemId: `${name}.${column}`, description: "", usage: "", destination: "historical_record" as const,
  })));
  let batch = {
    id: "00000000-0000-4000-8000-000000000002", checkpoint: {} as Record<string, unknown>,
    rows_read: 0n, rows_written: 0n, rows_held: 0n, rows_skipped_structure_only: 0n,
    target_yard_legacy_id: null, source_organization_map_version: "1",
    scope: "archive", source_snapshot: "synthetic", extractor_version: "1", transformer_version: "1", dictionary_version: "1",
  };
  const received: ProjectLegacyM05PresentationsInput[] = [];
  let commits = 0;
  let finishes = 0;
  const runner = new LegacyImportBatchRunner({
    findBatch: async () => batch,
    commitTable: async (_tenant: string, input: { nextTableIndex: number; m05PresentationDigest?: string; records: unknown[] }) => {
      commits++;
      batch = { ...batch, rows_written: batch.rows_written + BigInt(input.records.length),
        rows_read: batch.rows_read + BigInt(input.records.length),
        checkpoint: { ...batch.checkpoint, nextTableIndex: input.nextTableIndex,
          ...(input.m05PresentationDigest ? { m05PresentationDigest: input.m05PresentationDigest } : {}) } };
      return { batch, records: [] };
    },
    resumeBatch: async () => { finishes++; return batch; },
    countOpenBlockingIssues: async () => 0,
    projectM05Presentations: async (_tenantId: string, input: ProjectLegacyM05PresentationsInput) => {
      received.push(input);
    },
  } as unknown as LegacyImportRepository);
  const run = (rows: typeof row[], repeatTable = false) => runner.run({
    tenantId: "00000000-0000-4000-8000-000000000001", existingBatchId: batch.id, sourceSystem,
    scope: "archive", sourceSnapshot: "synthetic", extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1",
    sourceOrganizationMapVersion: "1", sourceOrganizationMap: {},
    columns, tables: [{ ...tables[0]!, rows }, ...tables.slice(1), ...(repeatTable ? [tables[0]!] : [])],
    manifest: { ...Object.fromEntries(names.map(name => [name, 0])), [table]: rows.length },
    m05PresentationsProjection: {},
  });
  await run([row]);
  assert.equal(batch.rows_written, 1n);
  for (const rows of [[], [row, row], [{ ...row, ve_id: "B" }], [{ ...row, ve_id: "A/1", ve_veic_placa: "XYZ9A99" }]]) {
    await assert.rejects(run(rows), /legacy_m05_presentation_source_mismatch/);
    assert.equal(finishes, 1);
    assert.equal(received.length, 1);
    assert.equal(commits, tables.length);
  }
  await assert.rejects(run([row], true), /legacy_m05_presentation_source_mismatch/);
  assert.equal(commits, tables.length);
  assert.equal(received.length, 1);
  assert.equal(finishes, 1);
  await run([row]);
  assert.equal(finishes, 2);
  assert.equal(received.length, 2);
  assert.deepEqual(received[1], received[0]);
  const expected = transformLegacyRow({
    table, sourceSystem, keyColumns: ["ve_id"], columns: columns.filter((column) => column.table === table),
  }, row).record;
  assert.equal(received[0]!.importBatchId, batch.id);
  assert.deepEqual(received[0]!.sourceRecords, [{ sourceKey: "A%2F1", integritySha256: expected.integritySha256 }]);
});

test("M05-08b A14.2: só a origem do lote entra na leitura, inclusive em replay", async () => {
  const tenantId = "00000000-0000-4000-8000-000000000001";
  const batchA = "00000000-0000-4000-8000-000000000002";
  const batchB = "00000000-0000-4000-8000-000000000003";
  const origin = { tenant_id: tenantId, source_system: "legacy-erp", source_table: LEGACY_M05_PRESENTATION_SOURCE_TABLE };
  const archive = [
    { ...origin, import_batch_id: batchB, source_key: "1001", integrity_sha256: "a".repeat(64), payload: payload29() },
    { ...origin, import_batch_id: batchB, source_key: "1002", integrity_sha256: "b".repeat(64), payload: payload29({ ve_id: "1002" }) },
  ];
  const tx = {
    $executeRaw: async () => 1,
    historicalRecord: {
      findMany: async ({ where }: { where: {
        tenant_id: string;
        source_system?: string;
        source_table: string;
        source_key?: { in: string[] };
      } }) => archive.filter((row) =>
        row.tenant_id === where.tenant_id && row.source_table === where.source_table
        && (!where.source_system || row.source_system === where.source_system)
        && (!where.source_key || where.source_key.in.includes(row.source_key))),
    },
    legacyRecordMap: {
      findFirst: async ({ where }: { where: { source_key: string } }) => ({ target_id: where.source_key }),
    },
    impoundPresentation: {
      findFirst: async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        legacy_payload_hash: archive.find((row) => row.source_key === where.id)!.integrity_sha256,
      }),
    },
  };
  const repository = new PrismaLegacyImportRepository({
    $transaction: async (work: (client: typeof tx) => Promise<unknown>) => work(tx),
  } as never);
  const input = {
    sourceSystem: origin.source_system,
    importBatchId: batchA,
    sourceRecords: [{ sourceKey: "1001", integritySha256: archive[0]!.integrity_sha256 }],
    saveReconciliation: false,
  };
  const result = await repository.projectM05Presentations(tenantId, input);
  assert.deepEqual(result.tables[0]!.sourceKeys, ["1001"]);
  assert.equal(result.read, 1);
  assert.equal(result.replayed, 1);
  assert.equal(result.projected, 0);
  await assert.rejects(repository.projectM05Presentations(tenantId, {
    ...input, sourceRecords: [{ sourceKey: "1001", integritySha256: "c".repeat(64) }],
  }), /legacy_m05_presentation_projection_failed/);
  const empty = await repository.projectM05Presentations(tenantId, { ...input, sourceRecords: [] });
  assert.equal(empty.read, 0);
});

test("M05-08b A14.2/A14.3: vínculos separam aviso, fechamento e obrigação aberta", async () => {
  const dueAt = CANDIDATE.dueAt;
  const cases = [
    { key: "1", plate: "ABC1D21", payload: { ve_status: "Notificado" }, closure: null, notified: true },
    { key: "2", plate: "ABC1D22", payload: { ve_status: "Apresentado", ve_data_apresentacao: "2020-03-05" }, closure: "PRESENTED", notified: false },
    { key: "3", plate: "ABC1D23", payload: { ve_status: "Aberto" }, closure: null, notified: false },
    { key: "4", plate: "ABC1D24", payload: { ve_apagado: "S", ve_data_baixa: "2020-03-07", ve_notificado: "S" }, closure: "VOIDED", notified: true },
  ] as const;
  const archive = cases.map(({ key, plate, payload }) => ({
    id: `archive-${key}`, source_key: key, integrity_sha256: `hash-${key}`,
    payload: payload29({ ve_id: key, ve_veic_placa: plate, ...payload }),
  }));
  const masters: Array<Record<string, unknown>> = [];
  const versions: Array<Record<string, unknown>> = [];
  const links: Array<Record<string, unknown>> = [];
  const tx = {
    $executeRaw: async () => 1,
    historicalRecord: { findMany: async () => archive },
    impoundRelease: {
      findMany: async ({ where }: { where: { process: { vehicle_plate: { equals: string } } } }) => {
        const { key } = cases.find((row) => row.plate === where.process.vehicle_plate.equals)!;
        return [{ id: `release-${key}`, process_id: `process-${key}`, repair_deadline: dueAt }];
      },
    },
    legacyRecordMap: { findFirst: async () => null, upsert: async () => ({}) },
    impoundPresentation: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        masters.push(data);
        return { id: `presentation-${data.legacy_source_key}` };
      },
      update: async ({ data }: { data: Record<string, unknown> }) => { links.push(data); },
    },
    impoundPresentationVersion: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        versions.push(data);
        return { id: `version-${data.presentation_id}` };
      },
    },
  };
  const repository = new PrismaLegacyImportRepository({
    $transaction: async (work: (client: typeof tx) => Promise<unknown>) => work(tx),
  } as never);
  const result = await repository.projectM05Presentations("tenant", {
    ...INPUT,
    actorUserId: "batch-actor",
    sourceRecords: archive.map((row) => ({ sourceKey: row.source_key, integritySha256: row.integrity_sha256 })),
    saveReconciliation: false,
  });
  assert.equal(result.projected, 4);
  assert.deepEqual(masters.map(({ presented_at, voided_at }) => [presented_at ?? null, voided_at ?? null]),
    [[null, null], [null, null], [null, null], [null, null]], "o mestre nasce aberto");
  assert.equal(versions.length, 4);
  for (const [index, expected] of cases.entries()) {
    const version = versions[index]!;
    const snapshot = version.snapshot as Record<string, unknown>;
    assert.equal(version.kind, "LEGACY_IMPORT");
    assert.equal(version.recorded_by ?? null, null);
    assert.equal(snapshot.historicalRecordId, `archive-${expected.key}`);
    assert.equal(snapshot.originLabel, "importado do sistema antigo");
    assert.equal(snapshot.closure, expected.closure);
    assert.equal(snapshot.notified, expected.notified);
    assert.equal(snapshot.notifiedAt, null);
    assert.equal(snapshot.noticeProofId, null);
    assert.deepEqual(snapshot.payload, archive[index]!.payload);
  }
  const acts = ["version-presentation-1", "version-presentation-2", "version-presentation-4"];
  const expectedLinks = [[null, acts[0]], [acts[1], null], [acts[2], acts[2]]];
  const pairs = links.map(({ legacy_closure_version_id, legacy_notice_version_id }) =>
    [legacy_closure_version_id ?? null, legacy_notice_version_id ?? null]);
  assert.deepEqual(pairs, expectedLinks);
  assert.throws(() => assert.deepEqual(pairs.map(([closure, notice]) => [notice, closure]), expectedLinks),
    { code: "ERR_ASSERTION" }, "o controle rejeita a troca nas duas linhas com atos exclusivos");
});

test("M05-08b T-B01: projetor lê HistoricalRecord e preserva as 29 colunas", async () => {
  const payload = payload29({ ve_prop_nome: "Pessoa Sintética", ve_prop_cep: null, ve_confirmado: "S" });
  const fake = fakeTarget();
  withCandidate(fake);
  const counters = await projectLegacyM05Presentations({ ...INPUT, records: [record("1001", payload)] }, fake.target);
  assert.equal(counters.read, 1);
  assert.equal(counters.projected, 1);
  assert.equal(fake.persisted.length, 1);
  const projection = fake.persisted[0]!;
  assert.equal(projection.sourceTable, LEGACY_M05_PRESENTATION_SOURCE_TABLE);
  assert.equal(projection.sourceTable, "veiculos_apresentar");
  assert.equal(projection.origin, "LEGACY_IMPORT");
  assert.equal(projection.originLabel, LEGACY_M05_PRESENTATION_ORIGIN_LABEL);
  assert.equal(projection.originLabel, "importado do sistema antigo");
  // As 29 colunas do arquivo chegam íntegras ao destino: null distinto de valor informado, sem acréscimo nem corte.
  assert.deepEqual(Object.keys(projection.payload).sort(), [...PAYLOAD_29_KEYS].sort());
  for (const key of PAYLOAD_29_KEYS) {
    assert.equal(projection.payload[key], payload[key], `coluna ${key} preservada`);
  }
  assert.equal(projection.payloadHash, "sha-1001");
});

test("M05-08b T-B02: vínculo inequívoco cria apresentação e LegacyRecordMap 1:1", async () => {
  const fake = fakeTarget();
  withCandidate(fake);
  const counters = await projectLegacyM05Presentations({ ...INPUT, records: [record("1001", payload29())] }, fake.target);
  assert.equal(counters.projected, 1);
  assert.equal(fake.persisted.length, 1);
  const projection = fake.persisted[0]!;
  assert.equal(projection.processId, CANDIDATE.processId);
  assert.equal(projection.releaseId, CANDIDATE.releaseId);
  assert.deepEqual(projection.dueAt, CANDIDATE.dueAt);
  assert.equal(projection.state, "open");
  assert.equal(projection.presentedAt, null);
  assert.equal(projection.voidedAt, null);
  assert.deepEqual(fake.maps, [{ sourceKey: "1001", targetId: "pres-1001", relationType: "1:1" }]);
});

test("M05-08b T-B03: replay idêntico não duplica e origem alterada falha fechado", async () => {
  const fake = fakeTarget();
  withCandidate(fake);
  const records = [record("1001", payload29())];
  await projectLegacyM05Presentations({ ...INPUT, records }, fake.target);
  assert.equal(fake.persistCalls, 1);

  // Replay idêntico: grava zero (nenhum persist novo, nenhum mapa novo), conta como repetida.
  const replay = await projectLegacyM05Presentations({ ...INPUT, records }, fake.target);
  assert.equal(replay.projected, 0);
  assert.equal(replay.replayed, 1);
  assert.equal(fake.persistCalls, 1, "replay não chama persist de novo");
  assert.equal(fake.maps.length, 1, "replay não duplica mapa");

  // Origem alterada (hash do arquivo mudou depois da projeção): falha fechada, sem confirmar parcial.
  const altered = [record("1001", payload29(), "sha-DIFERENTE")];
  await assert.rejects(
    () => projectLegacyM05Presentations({ ...INPUT, records: altered }, fake.target),
    /legacy_m05_presentation_projection_failed/,
  );
  assert.equal(fake.persistCalls, 1, "a divergência não confirma projeção parcial");
});

test("M05-08b T-B04: reconciliação fecha lidas projetadas histórico e espera campo a campo", async () => {
  const fake = fakeTarget();
  withCandidate(fake, "ABC1D23", "1", "2020-03-01");
  // Linha 1002: ambígua (dois candidatos) → espera E09.
  fake.candidatesByKey.set("1|XYZ9K88|2020-03-02", [
    CANDIDATE,
    { processId: "44444444-4444-4444-8444-444444444444", releaseId: "55555555-5555-4555-8555-555555555555", dueAt: CANDIDATE.dueAt },
  ]);
  // Linha 1004: candidata própria (não disputa a liberação da 1001).
  fake.candidatesByKey.set("1|QQQ0Q04|2020-03-04", [{
    processId: "66666666-6666-4666-8666-666666666666",
    releaseId: "77777777-7777-4777-8777-777777777777",
    dueAt: new Date("2020-05-04T00:00:00.000Z"),
  }]);
  const records = [
    record("1001", payload29()), // projetada
    record("1002", payload29({ ve_id: "1002", ve_veic_placa: "XYZ9K88", ve_data_saida: "2020-03-02" })), // espera
    record("1003", payload29({ ve_id: "1003", ve_apagado: "S", ve_veic_placa: "SEM9M99", ve_data_saida: "2020-03-03" })), // histórica (apagada, fora do vivo)
    record("1004", payload29({ ve_id: "1004", ve_veic_placa: "QQQ0Q04", ve_data_saida: "2020-03-04", ve_status: "Apresentado", ve_data_apresentacao: "2020-03-20" })), // projetada apresentada
  ];
  const counters = await projectLegacyM05Presentations({ ...INPUT, records }, fake.target);
  assert.equal(counters.read, 4);
  assert.equal(counters.read, counters.projected + counters.replayed + counters.held + counters.historicalOnly, "partição fecha");
  assert.equal(counters.projected, 2);
  assert.equal(counters.held, 1);
  assert.equal(counters.historicalOnly, 1);
  assert.equal(counters.tables.length, 1);
  const table = counters.tables[0]!;
  assert.equal(table.sourceTable, "veiculos_apresentar");
  assert.deepEqual([...table.sourceKeys].sort(), ["1001", "1002", "1003", "1004"]);
  assert.deepEqual([...table.preservedKeys].sort(), ["1001", "1004"]);
  assert.deepEqual([...table.heldKeys].sort(), ["1002"]);
  assert.deepEqual([...table.structureOnlyKeys].sort(), ["1003"]);
  // campo a campo: cada chave lida aparece em exatamente uma partição.
  const union = [...table.preservedKeys, ...table.heldKeys, ...table.structureOnlyKeys];
  assert.equal(new Set(union).size, union.length);
  assert.deepEqual([...union].sort(), [...table.sourceKeys].sort());
});

test("M05-08b T-B05: estados e datas antigas mapeiam sem reabrir custódia", async () => {
  const fake = fakeTarget();
  const distinctCandidate = (n: number): M05PresentationCandidate => ({
    processId: `aaaaaaaa-0000-4000-8000-00000000000${n}`,
    releaseId: `bbbbbbbb-0000-4000-8000-00000000000${n}`,
    dueAt: new Date(`2020-04-0${n}T00:00:00.000Z`),
  });
  fake.candidatesByKey.set("1|AAA0A01|2020-03-01", [distinctCandidate(1)]);
  fake.candidatesByKey.set("1|BBB0B02|2020-03-02", [distinctCandidate(2)]);
  fake.candidatesByKey.set("1|CCC0C03|2020-03-03", [distinctCandidate(3)]);
  fake.candidatesByKey.set("1|DDD0D04|2020-03-04", [distinctCandidate(4)]);
  const records = [
    record("2001", payload29({ ve_id: "2001", ve_veic_placa: "AAA0A01", ve_status: "Aberto", ve_data_saida: "2020-03-01" })),
    record("2002", payload29({ ve_id: "2002", ve_veic_placa: "BBB0B02", ve_status: "Notificado", ve_notificado: "S", ve_data_saida: "2020-03-02" })),
    record("2003", payload29({ ve_id: "2003", ve_veic_placa: "CCC0C03", ve_status: "Apresentado", ve_data_saida: "2020-03-03", ve_data_apresentacao: "2020-03-23", ve_data_baixa: "2020-03-23", ve_usuario: "op-legacy" })),
    record("2004", payload29({ ve_id: "2004", ve_veic_placa: "DDD0D04", ve_apagado: "S", ve_status: "Aberto", ve_data_saida: "2020-03-04", ve_data_baixa: "2020-04-04" })),
  ];
  const counters = await projectLegacyM05Presentations({ ...INPUT, records }, fake.target);
  assert.equal(counters.projected, 4);
  assert.equal(counters.held, 0);
  const byKey = new Map(fake.persisted.map((row) => [row.sourceKey, row]));
  // Aberto → obrigação aberta.
  assert.equal(byKey.get("2001")!.state, "open");
  // Notificado → fato histórico de notificação SEM simular emissão: obrigação aberta, contador próprio, nenhum canal de aviso no alvo.
  assert.equal(byKey.get("2002")!.state, "open");
  assert.equal(counters.states.notifiedHistorical, 1);
  // Apresentado → presentedAt histórico, autor ausente (importado), sem reabrir processo/custódia.
  const presented = byKey.get("2003")!;
  assert.equal(presented.state, "presented");
  assert.deepEqual(presented.presentedAt, new Date("2020-03-23T00:00:00.000Z"));
  assert.equal(presented.voidedAt, null);
  assert.equal("presentedBy" in presented, false, "autor não é inventado");
  // Apagado com vínculo → anulação importada com data histórica, sem motivo inventado.
  const voided = byKey.get("2004")!;
  assert.equal(voided.state, "voided");
  assert.deepEqual(voided.voidedAt, new Date("2020-04-04T00:00:00.000Z"));
  assert.equal("voidReason" in voided, false, "motivo não é inventado");
  // Sem reabrir custódia: o alvo não expõe canal de processo/liberação/evento; só obrigação, mapa e espera foram escritos.
  assert.equal(fake.persisted.length, 4);
  assert.equal(fake.maps.length, 4);
  assert.equal(fake.issues.length, 0);
});

test("M05-08b T-B06: ambiguidade BLOB inválido e data impossível ficam em espera", async () => {
  const fake = fakeTarget();
  withCandidate(fake, "AMB0A01", "1", "2020-03-01");
  fake.candidatesByKey.set("1|AMB0A01|2020-03-01", [
    CANDIDATE,
    { processId: "44444444-4444-4444-8444-444444444444", releaseId: "55555555-5555-4555-8555-555555555555", dueAt: CANDIDATE.dueAt },
  ]);
  withCandidate(fake, "VAL0V06", "1", "2020-03-06");
  const records = [
    // E09 — mais de um candidato.
    record("3001", payload29({ ve_id: "3001", ve_veic_placa: "AMB0A01", ve_data_saida: "2020-03-01" })),
    // E08 — vínculo obrigatório ausente (zero candidatos).
    record("3002", payload29({ ve_id: "3002", ve_veic_placa: "NAO0N02", ve_data_saida: "2020-03-02" })),
    // E10 — data impossível (31 de fevereiro).
    record("3003", payload29({ ve_id: "3003", ve_veic_placa: "VAL0V06", ve_data_saida: "2020-03-06", ve_status: "Apresentado", ve_data_apresentacao: "31/02/2020" })),
    // E10 — apresentação anterior à saída.
    record("3004", payload29({ ve_id: "3004", ve_veic_placa: "VAL0V06", ve_data_saida: "2020-03-06", ve_status: "Apresentado", ve_data_apresentacao: "2020-03-01" })),
    // E11 — conteúdo de reparo ilegível (blob base64 no campo de texto).
    record("3005", payload29({
      ve_id: "3005", ve_veic_placa: "VAL0V06", ve_data_saida: "2020-03-06",
      ve_reparo: "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwc",
    })),
    // E12 — situação incompatível (estado fora do mapa).
    record("3006", payload29({ ve_id: "3006", ve_veic_placa: "VAL0V06", ve_data_saida: "2020-03-06", ve_status: "Teleportado" })),
    // E13 — divergência de origem/reconciliação (chave duplicada no lote).
    record("3007", payload29({ ve_id: "3007", ve_veic_placa: "VAL0V06", ve_data_saida: "2020-03-06" })),
    record("3007", payload29({ ve_id: "3007", ve_veic_placa: "VAL0V06", ve_data_saida: "2020-03-06" })),
  ];
  const counters = await projectLegacyM05Presentations({ ...INPUT, records }, fake.target);
  assert.equal(counters.read, 8);
  assert.equal(counters.read, counters.projected + counters.replayed + counters.held + counters.historicalOnly);
  assert.equal(counters.projected, 1, "só a linha 3007 (primeira ocorrência) projeta");
  assert.equal(counters.held, 7);
  const codes = (key: string) => fake.issues.filter((issue) => issue.sourceKeyRef === key).map((issue) => issue.issueCode);
  assert.deepEqual(codes("3001"), ["M05_E09"]);
  assert.deepEqual(codes("3002"), ["M05_E08"]);
  assert.deepEqual(codes("3003"), ["M05_E10"]);
  assert.deepEqual(codes("3004"), ["M05_E10"]);
  assert.deepEqual(codes("3005"), ["M05_E11"]);
  assert.deepEqual(codes("3006"), ["M05_E12"]);
  assert.deepEqual(codes("3007"), ["M05_E13"]);
  for (const issue of fake.issues) {
    assert.equal(issue.sourceTable, "veiculos_apresentar");
    assert.equal(issue.severity, "blocking");
    assert.ok(issue.reason.length > 0);
  }
});


test("M05-08b CA-09: data civil impossível com horário fica em espera sem criar obrigação", async (t) => {
  for (const field of ["ve_data_saida", "ve_data_apresentacao", "ve_data_baixa"] as const) {
    for (const date of ["2021-02-29T12:00:00Z", "2020-02-30 12:00:00", "2020-04-31T23:30:00-03:00"]) {
      await t.test(`${field}: ${date}`, async () => {
        const fake = fakeTarget();
        withCandidate(fake);
        // Se a data de saída for normalizada para março/maio, o alvo também encontra candidato:
        // a recusa precisa decorrer da data inválida, antes de tentar resolver o vínculo.
        withCandidate(fake, "ABC1D23", "1", new Date(date).toISOString().slice(0, 10));
        const source = record("data-impossivel", payload29({ [field]: date }));
        const result = await projectLegacyM05Presentations({ ...INPUT, records: [source] }, fake.target);
        assert.equal(result.projected, 0);
        assert.equal(fake.persistCalls, 0);
        assert.deepEqual(fake.issues.map(({ issueCode }) => issueCode), ["M05_E10"]);
        assert.equal(source.payload[field], date, "o original fica preservado");
        assert.equal(result.held, 1);
      });
    }
  }
  for (const date of ["2020-02-29T12:00:00Z", "2020-03-01T23:30:00-03:00"]) {
    await t.test(`controle válido: ${date}`, async () => {
      const fake = fakeTarget();
      withCandidate(fake, "ABC1D23", "1", new Date(date).toISOString().slice(0, 10));
      const result = await projectLegacyM05Presentations({ ...INPUT, records: [record("valida", payload29({ ve_data_saida: date }))] }, fake.target);
      assert.equal(result.projected, 1);
      assert.equal(result.held, 0);
      assert.equal(fake.persistCalls, 1);
    });
  }
});
