import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { m08Input } from "./helpers/legacy-m08-input.js";
import type { LegacyM01LinkPlan } from "../src/modules/legacy-import/legacy-import.types.js";

import type { HistoricalRecord, LegacyImportBatch, LegacyRecordMap } from "@prisma/client";

import { env } from "../src/config/env.js";
import { loadLegacyCutover, loadLegacySnapshot } from "../scripts/legacy-import/load.mjs";
import { LEGACY_M02_TABLE_SPECS } from "../src/modules/legacy-import/importers/m02.js";
import type { ApplyLegacyM02MediaInput } from "../src/modules/legacy-import/importers/m02-media.import.js";
import { LegacyImportBatchRunner } from "../src/modules/legacy-import/import-batch.runner.js";
import { compileLegacyColumnPlan, type LegacyColumnInventoryRow } from "../src/modules/legacy-import/legacy-column-plan.js";
import { LegacyImportService } from "../src/modules/legacy-import/legacy-import.service.js";
import type {
  CommitLegacyImportTableInput,
  CreateLegacyImportBatchInput,
  LegacyImportRepository,
  ProjectLegacyM01ProcessesInput,
  PutLegacyRecordMapInput,
  ProjectLegacyM02InspectionsInput,
  ResumeLegacyImportBatchInput,
} from "../src/modules/legacy-import/legacy-import.types.js";

const tenantId = randomUUID();
const identity = { sourceSnapshot: "synthetic-sha256", extractorVersion: "v1", transformerVersion: "v1", dictionaryVersion: "v1", scope: "archive" as const };

test("B-LEG-M14-05 C1/C2/C3: contagem fecha, replay não duplica e retomada pula tabela commitada", async () => {
  const repository = new MemoryRepository();
  repository.failOnTable = "situacoes";
  const runner = new LegacyImportBatchRunner(repository);
  const input = syntheticInput();
  await assert.rejects(runner.run(input), /synthetic_interruption/);
  const batchId = repository.batch!.id;
  assert.deepEqual(repository.batch!.checkpoint, { nextTableIndex: 1, lastTable: "status_veiculos" });
  assert.equal(repository.records.size, 1);

  repository.failOnTable = undefined;
  const resumed = await runner.run({ ...input, existingBatchId: batchId });
  assert.equal(resumed.state, "done");
  assert.equal(resumed.rows_read, 21n);
  assert.equal(resumed.rows_written, 21n);
  assert.equal(repository.records.size, 21);

  const replay = await runner.run({ ...input, existingBatchId: batchId });
  assert.equal(replay.rows_written, 21n);
  assert.equal(repository.records.size, 21);
});

test("B-LEG-M14-05 C1 guarda: lote que omite tabelas do manifesto não fecha", async () => {
  const repository = new MemoryRepository();
  const runner = new LegacyImportBatchRunner(repository);
  const input = syntheticInput();
  await assert.rejects(
    runner.run({ ...input, tables: input.tables.slice(0, 2) }),
    /legacy_manifest_tables/,
  );
  assert.equal(repository.commits.length, 0);
});

test("M02 D2: vistoria com coluna fora do catálogo é recusada antes de gravar o lote", async () => {
  const repository = Object.assign(new MemoryRepository(), {
    async projectM02Inspections() {
      throw new Error("projetor chamado antes da validação");
    },
  });
  const runner = new LegacyImportBatchRunner(repository);
  await assert.rejects(runner.run({
    ...syntheticInput(),
    m02Projection: {
      snapshotDate: "2026-11-18",
      tables: [{ name: "vistoria", rows: [{ vev_id: 1, coluna_inesperada: true }] }],
    },
  }), /legacy_row_unexpected_columns/);
  assert.equal(repository.batch, undefined);
  assert.deepEqual(repository.commits, []);
});

test("M02 D9: lote de vistorias com repositório sem projetor não fecha nem grava", async () => {
  const repository = new MemoryRepository();
  Object.assign(repository, { projectM02Inspections: undefined });
  const runner = new LegacyImportBatchRunner(repository);
  await assert.rejects(runner.run({
    ...syntheticInput(),
    m02Projection: { snapshotDate: "2026-11-18", tables: [{ name: "vistoria", rows: [] }] },
  }), /legacy_m02_projector_unavailable/);
  assert.equal(repository.batch, undefined);
  assert.deepEqual(repository.commits, []);
});

test("M02-M14: carga autenticada encaminha seis tabelas e a copia privada; replay mantem a particao", async () => {
  const input = syntheticInput();
  const tables = LEGACY_M02_TABLE_SPECS.map(({ name, keyColumn, columns }) => ({
    name,
    rows: ["125", "126"].map((key) =>
      Object.fromEntries(columns.map((column) => [column, column === keyColumn ? key : null]))),
  }));
  const manifest = syntheticManifest(tables);
  const actor = { tenantId, userId: randomUUID(), roles: ["tenant_admin"], permissions: ["legacy_import:run"] } as never;
  const snapshots: ProjectLegacyM02InspectionsInput[] = [];
  const mediaInputs: ApplyLegacyM02MediaInput[] = [];
  const pieces: ApplyLegacyM02MediaInput["pieces"] = [{
    sourceRef: "piece-1", sourceTable: "veiculos_fotos", sourceKey: "125", sourceColumn: "vef_foto",
    kind: "photo", stage: "ENTRY", position: "FRONT", custody: { kind: "unresolved" },
    eventAt: "2026-01-01T12:00:00.000Z",
    episode: { sourceKey: "passagem-1", vehicleSourceKey: "125", enteredAt: null, exitedAt: null },
  }];
  const copy = { async readPiece() { throw new Error("arquivo privado indisponivel"); } };
  const objects = { async storeVerified(): Promise<never> { throw new Error("sem escrita"); } };
  const media = { pieces, copy, objects };
  const repository = Object.assign(new MemoryRepository(), {
    async projectM02Inspections(tenant: string, projection: ProjectLegacyM02InspectionsInput) {
      assert.equal(tenant, tenantId);
      snapshots.push(projection);
      const total = projection.tables.reduce((count, table) => count + table.rows.length, 0);
      return { total, held: total, projected: 0, excluded: 0 };
    },
    async projectM02Media(tenant: string, projection: ApplyLegacyM02MediaInput) {
      assert.equal(tenant, tenantId);
      mediaInputs.push(projection);
      return { total: 1, held: 1, stored: 0, absent: 0 };
    },
  });
  const service = new LegacyImportService(new LegacyImportBatchRunner(repository));
  const m02 = { tenantId, sourceSnapshot: input.sourceSnapshot, snapshotDate: "2026-11-18", tables, manifest, media };
  await assert.rejects(loadLegacyCutover(undefined, actor, input), /legacy_m02_cutover_source_required/);
  await assert.rejects(loadLegacyCutover(undefined, { tenantId, roles: [], permissions: [] }, input, undefined, { m02 }),
    { code: "platform_permission_required" });
  await assert.rejects(
    loadLegacySnapshot(service, actor, input, undefined, { m02: { ...m02, sourceSnapshot: "other-snapshot" } }),
    /legacy_m02_cutover_source_mismatch/,
  );
  await assert.rejects(
    loadLegacySnapshot(service, actor, input, undefined, { m02: { ...m02, media: undefined } }),
    /legacy_m02_private_media_manifest_required/,
  );
  await assert.rejects(
    loadLegacySnapshot(service, actor, input, undefined, { m02: { ...m02, media: { ...media, pieces: [...pieces, ...pieces] } } }),
    { message: "legacy_m02_media_duplicate_source_ref" },
  );
  const missing = tables.filter(({ name }) => name !== "vistoriamoto");
  await assert.rejects(
    loadLegacySnapshot(service, actor, input, undefined, { m02: { ...m02, tables: missing } }),
    /legacy_m02_manifest_table_required:vistoriamoto/,
  );
  await assert.rejects(
    loadLegacySnapshot(service, actor, input, undefined, { m02: { ...m02, manifest: { ...manifest, vistoriamoto: 3 } } }),
    /legacy_m02_manifest_count_mismatch:vistoriamoto/,
  );
  assert.equal(repository.batch, undefined);
  const first = await loadLegacySnapshot(service, actor, input, undefined, { m02 });
  const rows = Object.values(input.manifest).reduce((sum, count) => sum + BigInt(count), 0n);
  assert.equal(first.rows_read, rows + 12n);
  assert.equal(first.rows_held, 12n);
  assert.equal(repository.commits.some((name) => Object.hasOwn(manifest, name)), false);
  assert.deepEqual(snapshots[0]?.tables, tables);
  assert.equal(snapshots[0]?.requireProvenYard, true);
  assert.equal(snapshots[0]?.snapshotDate, m02.snapshotDate);
  assert.equal(mediaInputs[0]?.importBatchId, first.id);
  assert.equal(mediaInputs[0]?.requireProvenYard, true);
  assert.deepEqual(mediaInputs[0]?.pieces, pieces);
  assert.deepEqual(first.checkpoint.m02Media, { total: 1, held: 1, stored: 0, absent: 0 });
  await assert.rejects(mediaInputs[0]!.copy.readPiece({ sourceRef: "piece-1" }), { message: "legacy_m02_private_copy_unavailable" });

  const resumed = { ...input, existingBatchId: first.id };
  await assert.rejects(
    loadLegacySnapshot(service, actor, resumed, undefined, { m02: { ...m02, media: { ...media, pieces: [] } } }),
    /legacy_import_checkpoint_identity_mismatch:m02_media_manifest/,
  );
  assert.equal(mediaInputs.length, 1);
  await assert.rejects(
    loadLegacySnapshot(service, actor, resumed, undefined, { m02: { ...m02, snapshotDate: "2026-11-19" } }),
    /legacy_import_checkpoint_identity_mismatch:m02_snapshot_date/,
  );
  assert.deepEqual(Object.keys(first.checkpoint.m02InspectionManifest).sort(), tables.map(({ name }) => name).sort());
  for (const { name, keyColumn, dateColumn } of LEGACY_M02_TABLE_SPECS) {
    const table = tables.find((entry) => entry.name === name)!;
    assert.equal(first.checkpoint.m02InspectionManifest[name].count, 2);
    assert.match(first.checkpoint.m02InspectionManifest[name].digest, /^[a-f0-9]{64}$/);
    const changedRow = { ...table.rows[0], [keyColumn]: "127" };
    const changes = {
      vazia: [],
      menor: table.rows.slice(0, 1),
      maior: [...table.rows, changedRow],
      conteúdo: [{ ...table.rows[0], [dateColumn]: "2026-11-17" }, table.rows[1]!],
    };
    for (const [kind, changedRows] of Object.entries(changes)) {
      const changedTables = tables.map((entry) => entry.name === name ? { name, rows: changedRows } : entry);
      await assert.rejects(
        loadLegacySnapshot(service, actor, resumed, undefined, {
          m02: { ...m02, tables: changedTables, manifest: syntheticManifest(changedTables) },
        }),
        { message: "legacy_import_checkpoint_identity_mismatch:m02_inspection_manifest" },
        `${name}: ${kind}`,
      );
      assert.deepEqual(repository.batch, first);
    }
  }
  assert.equal(snapshots.length, 1);
  assert.equal(mediaInputs.length, 1);

  const classifiedPieces: ApplyLegacyM02MediaInput["pieces"] = [
    { ...pieces[0]!, custody: { kind: "open", processId: randomUUID() } },
  ];
  const replay = await loadLegacySnapshot(service, actor, resumed, undefined, {
    m02: {
      ...m02,
      tables: tables.map(({ name, rows }) => ({
        name,
        rows: [...rows].reverse().map((row) => Object.fromEntries(Object.entries(row).reverse())),
      })),
      media: { ...media, pieces: classifiedPieces },
    },
  });
  assert.equal(replay.id, first.id);
  assert.equal(replay.rows_read, first.rows_read);
  assert.equal(replay.rows_held, first.rows_held);
  assert.deepEqual(replay.checkpoint, first.checkpoint);
  assert.equal(snapshots.length, 2);
  assert.equal(mediaInputs.length, 2);

  const newInput = { ...input, sourceSnapshot: "other-snapshot" };
  const newTables = tables.map(({ name, rows }) => ({ name, rows: rows.slice(0, 1) }));
  const next = await loadLegacySnapshot(service, actor, newInput, undefined, {
    m02: { ...m02, sourceSnapshot: newInput.sourceSnapshot, tables: newTables, manifest: syntheticManifest(newTables) },
  });
  assert.notEqual(next.id, first.id);
  assert.equal(next.state, "done");
  assert.equal(next.rows_held, 6n);
});

test("F10a: retomada recusa trocar o pátio ou reaproveitar checkpoint sem seleção comprovada", async () => {
  const repository = new MemoryRepository();
  const runner = new LegacyImportBatchRunner(repository);
  const input = syntheticInput();
  const scopedBatch = await repository.createBatch(tenantId, input);
  const checkpoint = { nextTableIndex: input.tables.length, lastTable: "webhook", complete: true };
  repository.batch = { ...scopedBatch, target_yard_legacy_id: "7", checkpoint, state: "done" };
  const original = repository.batch;

  let sourceReads = 0;
  let leaseAcquisitions = 0;
  Object.assign(repository, {
    async acquireLeaseForBatch(_tenantId: string, batchId: string) {
      leaseAcquisitions += 1;
      return { batchId, ownerToken: randomUUID(), generation: 1n };
    },
  });

  const resumeForYard = (targetYardLegacyId?: string) => runner.run({
    ...input,
    existingBatchId: scopedBatch.id,
    targetYardLegacyId,
    get tables() {
      sourceReads += 1;
      return input.tables;
    },
  });
  const mismatch = { message: "legacy_import_checkpoint_identity_mismatch:target_yard_legacy_id" };
  await assert.rejects(resumeForYard("8"), mismatch);
  await assert.rejects(resumeForYard(), mismatch);
  assert.equal(sourceReads, 0);
  assert.equal(leaseAcquisitions, 0);
  assert.equal(repository.commits.length, 0);
  assert.strictEqual(repository.batch, original);

  await assert.rejects(resumeForYard("7"), { message: "legacy_import_checkpoint_identity_mismatch:tables" });
  assert.strictEqual(repository.batch, original);
  assert.equal(leaseAcquisitions, 0);
  assert.equal(repository.commits.length, 0);

  const oldBatch = await repository.createBatch(tenantId, input);
  await assert.rejects(runner.run({ ...input, existingBatchId: oldBatch.id, targetYardLegacyId: "7" }), mismatch);
  assert.strictEqual(repository.batch, oldBatch);
  const oldReplay = await runner.run({ ...input, existingBatchId: oldBatch.id });
  assert.equal(oldReplay.target_yard_legacy_id, null);
});

test("B-LEG-M12-09: runner de produção projeta departamentos e usuários depois de arquivar as tabelas", async () => {
  const repository = new MemoryRepository();
  const runner = new LegacyImportBatchRunner(repository);
  const input = syntheticInput();

  await runner.run({
    ...input,
    departmentProjection: {
      departmentRows: [{ dt_id: "7", dt_descricao: "Administrativo" }],
      userRows: [{ us_id: "41", us_id_depto: "7" }],
    },
  });

  assert.equal(repository.departmentProjectionCalls.length, 1);
  assert.deepEqual(repository.departmentProjectionCalls[0]?.departmentRows, [{ dt_id: "7", dt_descricao: "Administrativo" }]);
  assert.deepEqual(repository.departmentProjectionCalls[0]?.userRows, [{ us_id: "41", us_id_depto: "7" }]);
});

test("F12: runner conta vínculos aplicados e retidos sem duplicar na retomada", async () => {
  const repository = new MemoryRepository();
  repository.departmentResult = { total: 2, created: 0, existing: 1, held: 1 };
  const runner = new LegacyImportBatchRunner(repository);
  const input = {
    ...syntheticInput(),
    departmentProjection: {
      departmentRows: [{ dt_id: "1", dt_descricao: "Equipe 1" }, { dt_id: "2", dt_descricao: "Equipe 2" }],
      userRows: [{ us_id: "10", us_id_depto: "1" }, { us_id: "10", us_id_depto: "2" }],
    },
  };
  const first = await runner.run(input);
  assert.equal(first.rows_read, 23n);
  assert.equal(first.rows_written, 22n);
  assert.equal(first.rows_held, 1n);
  assert.deepEqual((first.checkpoint as Record<string, unknown>).departments, repository.departmentResult);
  const replay = await runner.run({ ...input, existingBatchId: first.id });
  assert.equal(replay.rows_read, 23n);
  assert.equal(replay.rows_written, 22n);
  assert.equal(replay.rows_held, 1n);
});

test("F12: retomada desconta vínculo que deixou de esperar e preserva o checkpoint", async () => {
  const repository = new MemoryRepository();
  repository.departmentResult = { total: 2, created: 0, existing: 1, held: 1 };
  const runner = new LegacyImportBatchRunner(repository);
  const input = {
    ...syntheticInput(),
    departmentProjection: {
      departmentRows: [{ dt_id: "1", dt_descricao: "Equipe 1" }, { dt_id: "2", dt_descricao: "Equipe 2" }],
      userRows: [{ us_id: "10", us_id_depto: "1" }, { us_id: "10", us_id_depto: "2" }],
    },
  };
  const first = await runner.run(input);
  repository.departmentResult = { total: 2, created: 0, existing: 2, held: 0 };
  const resumed = await runner.run({ ...input, existingBatchId: first.id });
  assert.equal(resumed.rows_read, 23n);
  assert.equal(resumed.rows_written, 23n);
  assert.equal(resumed.rows_held, 0n);
  assert.deepEqual((resumed.checkpoint as Record<string, unknown>).departments, repository.departmentResult);
  const withoutProjection = await runner.run({ ...syntheticInput(), existingBatchId: first.id });
  assert.equal(withoutProjection.rows_read, 23n);
  assert.equal(withoutProjection.rows_written, 23n);
  assert.equal(withoutProjection.rows_held, 0n);
  assert.deepEqual((withoutProjection.checkpoint as Record<string, unknown>).departments, repository.departmentResult);
});

test("B-LEG-M12-04: runner projeta setores e UOPs depois de preservar as tabelas", async () => {
  const repository = new MemoryRepository();
  const runner = new LegacyImportBatchRunner(repository);
  const input = syntheticInput();
  await runner.run({
    ...input,
    branchProjection: {
      sectorRows: [{ st_id: "7", st_descricao: "Setor", st_empresa: "2" }],
      uopRows: [{ uop_id: "9", uop_nome: "UOP", uop_setor: "7", uop_patio: "4" }],
    },
  });
  assert.equal(repository.branchProjectionCalls.length, 1);
  assert.deepEqual(repository.branchProjectionCalls[0]?.sectorRows, [{ st_id: "7", st_descricao: "Setor", st_empresa: "2" }]);
  assert.deepEqual(repository.branchProjectionCalls[0]?.uopRows, [{ uop_id: "9", uop_nome: "UOP", uop_setor: "7", uop_patio: "4" }]);
});

test("B-LEG-M14-05 C5/parada: coluna empresa exige versão aprovada do de-para D-M14-05", async () => {
  const repository = new MemoryRepository();
  const runner = new LegacyImportBatchRunner(repository);
  const input = syntheticInput();
  await assert.rejects(
    runner.run({ ...input, sourceOrganizationMapVersion: undefined }),
    /legacy_import_decision_required:D-M14-05/,
  );
  assert.equal(repository.commits.length, 0);
});

test("B-LEG-M14-05 F4: empresa sem de-para aprovado interrompe o lote", async () => {
  const repository = new MemoryRepository();
  const runner = new LegacyImportBatchRunner(repository);
  const input = syntheticInput();
  const tables = input.tables.map((table) =>
    table.name === "status_veiculos"
      ? { ...table, rows: [{ sv_id: "5", sv_descricao: "Em Pátio", sv_empresa: "2", sv_apagado: "N" }] }
      : table,
  );
  await assert.rejects(
    runner.run({ ...input, tables, sourceOrganizationMap: {} }),
    /legacy_import_decision_required:D-M14-05:unmapped_empresa/,
  );
  assert.equal(repository.commits.length, 0);
});

test("B-LEG-M14-05 F4: empresa mapeada vira filial e o lote grava a versão do de-para", async () => {
  const repository = new MemoryRepository();
  const runner = new LegacyImportBatchRunner(repository);
  const branchId = randomUUID();
  repository.addBranch(tenantId, branchId);
  const input = syntheticInput();
  const tables = input.tables.map((table) =>
    table.name === "status_veiculos"
      ? { ...table, rows: [{ sv_id: "5", sv_descricao: "Em Pátio", sv_empresa: "2", sv_apagado: "N" }] }
      : table,
  );
  const batch = await runner.run({ ...input, tables, sourceOrganizationMap: { "2": branchId } });
  assert.equal(batch.source_organization_map_version, "synthetic-approved-map-v1");
  const saved = repository.records.get("status_veiculos:5") as unknown as { branchId?: string | null };
  assert.equal(saved.branchId, branchId);
});

test("M14-PROJ-M01 T-13a: executor exige papel E chave de cada caminho", async () => {
  const service = new LegacyImportService(new LegacyImportBatchRunner(new MemoryRepository()));
  const input = syntheticInput();
  const tenantResult = await service.run(actor(["tenant_admin"], ["legacy_import:run"]), input);
  assert.equal(tenantResult.state, "done");
  assert.throws(() => service.run(actor(["tenant_admin"], []), input), has403);
  assert.throws(() => service.run(actor(["tenant_admin"], ["platform:legacy-import:run"]), input), has403);
  assert.throws(() => service.run(actor(["operator"], ["legacy_import:run"]), input), has403);
  assert.throws(() => service.run(actor(["platform_admin"], ["legacy_import:run"]), input), has403);
  assert.throws(() => service.run(actor(["platform_admin"], []), input), has403);
  const platformResult = await service.run(actor(["platform_admin"], ["platform:legacy-import:run"]), input);
  assert.equal(platformResult.state, "done");
  const superResult = await service.run(actor(["super_admin"], ["platform:legacy-import:run"]), input);
  assert.equal(superResult.state, "done");
});

test("B-LEG-M14-05 permissão: Admin Plataforma com chave executa o runner", async () => {
  const service = new LegacyImportService(new LegacyImportBatchRunner(new MemoryRepository()));
  const result = await service.run(actor(["platform_admin"], ["platform:legacy-import:run"]), syntheticInput());
  assert.equal(result.state, "done");
});

test("M14-PROJ-M01 T-06: somente patios é exigido antes do lote e M01 roda antes do M02", async () => {
  const previous = env.LEGACY_M14_CUTOVER_DATE;
  try {
    // A fonte é a configuração: o leitor entregue ao runner lê `env.LEGACY_M14_CUTOVER_DATE` a cada carga.
    const fromConfig = () => env.LEGACY_M14_CUTOVER_DATE;
    Object.assign(env, { LEGACY_M14_CUTOVER_DATE: undefined });
    const noCutover = new MemoryRepository();
    await assert.rejects(
      new LegacyImportBatchRunner(noCutover, fromConfig).run({ ...syntheticM01Input(), m01Projection: emptyM01Projection() }, actor(["tenant_admin"], ["legacy_import:run"])),
      /legacy_m14_cutover_date_missing/,
    );
    assert.equal(noCutover.batch, undefined, "corte ausente recusa antes de criar lote");

    const noReader = new MemoryRepository();
    await assert.rejects(
      new LegacyImportBatchRunner(noReader).run({ ...syntheticM01Input(), m01Projection: emptyM01Projection() }, actor(["tenant_admin"], ["legacy_import:run"])),
      /legacy_m14_cutover_date_missing/,
    );
    assert.equal(noReader.batch, undefined, "runner sem leitor da configuração recusa antes de criar lote");

    Object.assign(env, { LEGACY_M14_CUTOVER_DATE: "2026-11-18" });
    const missing = new MemoryRepository();
    missing.modules = [];
    await assert.rejects(
      new LegacyImportBatchRunner(missing, fromConfig).run({ ...syntheticM01Input(), m01Projection: emptyM01Projection() }, actor(["tenant_admin"], ["legacy_import:run"])),
      /legacy_import_modules_missing:patios/,
    );
    assert.equal(missing.batch, undefined, "módulo faltante recusa antes de criar lote");

    const repository = new MemoryRepository();
    repository.modules = ["patios"];
    await new LegacyImportBatchRunner(repository, fromConfig).run({
      ...syntheticM01Input(),
      m01Projection: emptyM01Projection(),
      m02Projection: { snapshotDate: "2026-11-18", tables: [] },
    }, actor(["tenant_admin"], ["legacy_import:run"]));
    assert.deepEqual(repository.projectionOrder, ["m01", "m02"]);
    assert.deepEqual(repository.modules, ["patios"], "runner não liga Frota nem Telemetria");
    assert.equal(repository.m01CutoverDate, "2026-11-18", "a data que chega ao projetor é a da configuração");
  } finally {
    Object.assign(env, { LEGACY_M14_CUTOVER_DATE: previous });
  }
});

test("B-LEG-M14-06 C4: executor preserva a carga, mas não fecha lote com bloqueio aberto", async () => {
  const repository = new MemoryRepository();
  repository.openBlockingIssues = 1;
  const runner = new LegacyImportBatchRunner(repository);
  const input = syntheticInput();
  await assert.rejects(runner.run(input), /legacy_import_blocking_issues_open/);
  assert.equal(repository.records.size, input.tables.reduce((total, table) => total + table.rows.length, 0));
  assert.equal(repository.batch?.state, "running");
});

test("B-LEG-M14-05 C2/C4: grafo do executor não importa gateway, fiscal, notificação nem jobs", () => {
  const files = [
    "../src/modules/legacy-import/import-batch.runner.ts",
    "../src/modules/legacy-import/legacy-import.service.ts",
    "../src/modules/legacy-import/legacy-row.transformer.ts",
    "../src/modules/legacy-import/legacy-import-prisma.repository.ts",
  ];
  const source = files.map((file) => readFileSync(new URL(file, import.meta.url), "utf8")).join("\n");
  assert.doesNotMatch(source, /from\s+["'][^"']*(gateway|fiscal|notification|\.jobs)[^"']*["']/i);
});

test("B-LEG-M14-05 A1: de-para apontando para filial de OUTRA organização é recusado antes de qualquer escrita", async () => {
  const repository = new MemoryRepository();
  const runner = new LegacyImportBatchRunner(repository);
  const ownBranch = randomUUID();
  const foreignBranch = randomUUID();
  repository.addBranch(tenantId, ownBranch);
  repository.addBranch(randomUUID(), foreignBranch);
  const input = syntheticInput();
  const tables = input.tables.map((table) =>
    table.name === "status_veiculos"
      ? { ...table, rows: [{ sv_id: "5", sv_descricao: "Em Pátio", sv_empresa: "2", sv_apagado: "N" }] }
      : table,
  );
  await assert.rejects(
    runner.run({ ...input, tables, sourceOrganizationMap: { "1": ownBranch, "2": foreignBranch } }),
    /legacy_import_branch_outside_tenant:2$/,
  );
  await assert.rejects(
    runner.run({ ...input, tables, sourceOrganizationMap: { "2": randomUUID() } }),
    /legacy_import_branch_outside_tenant:2$/,
    "filial inexistente também é recusada",
  );
  assert.equal(repository.batch, undefined, "nenhum lote é criado");
  assert.equal(repository.commits.length, 0);
});

test("B-LEG-M14-05 A2 (D-M14-03): data impossível não interrompe o lote; fica nula, com original, período indeterminado e pendência contada", async () => {
  const repository = new MemoryRepository();
  const runner = new LegacyImportBatchRunner(repository);
  const input = syntheticInput();
  const tables = input.tables.map((table) =>
    table.name === "log"
      ? { ...table, businessDateColumn: "lg_data", rows: table.rows.map((row) => ({ ...row, lg_data: "1434-99-99" })) }
      : table,
  );
  const batch = await runner.run({ ...input, tables });
  assert.equal(batch.state, "done");
  assert.equal(batch.rows_read, 21n);
  assert.equal(batch.rows_held, 1n, "a linha com data impossível é pendência");
  assert.equal(batch.rows_written, 20n, "lidas = escritas + em espera (+ structure_only)");
  const saved = [...repository.records.values()].find((record) => (record as unknown as { sourceTable: string }).sourceTable === "log") as unknown as {
    businessDate: Date | null; periodState: string; payload: Record<string, unknown>;
  };
  assert.equal(saved.businessDate, null);
  assert.equal(saved.periodState, "undetermined");
  assert.equal(saved.payload.lg_data, "1434-99-99", "o original é preservado");
});

test("B-LEG-M14-05 A3: toda coluna record_map com valor vira LegacyRecordMap apontando para o registro", async () => {
  const repository = new MemoryRepository();
  const runner = new LegacyImportBatchRunner(repository);
  const input = syntheticInput();
  await runner.run(input);
  const expected = new Set<string>();
  for (const table of input.tables) {
    for (const row of table.rows) {
      for (const column of input.columns.filter((item) => item.table === table.name && item.destination === "record_map")) {
        const value = (row as Record<string, unknown>)[column.column];
        if (value !== null && value !== "") expected.add(`${column.itemId}|${String(value)}`);
      }
    }
  }
  assert.ok(expected.size > 0, "o lote sintético exercita colunas record_map");
  const got = new Set([...repository.recordMaps.values()].map((map) => `${map.sourceTable}|${map.sourceKey}`));
  assert.deepEqual([...got].sort(), [...expected].sort());
  const recordIds = new Set([...repository.records.values()].map((record) => record.id));
  for (const map of repository.recordMaps.values()) assert.ok(recordIds.has(map.targetId), `alvo existe: ${map.sourceTable}`);
  const before = repository.recordMaps.size;
  await runner.run({ ...input, existingBatchId: repository.batch!.id });
  assert.equal(repository.recordMaps.size, before, "replay não duplica o mapa");
});

const LOAD_ORDER = [
  "status_veiculos", "situacoes", "bloqueios", "status_notificacao", "tipo_veiculo_empresa", "tipo_veiculo_fipe", "origem_veiculos_uf", "ramos",
  "perfil",
  "log", "log_navegacao", "mensagens", "duvidas", "teste", "notificacao", "veiculos_renajud",
  "conta_corrente", "itens_planilha", "itens_planilha_setor_antiga", "imobilizado_veiculos",
  "fotos", "webhook", "feriados_municipais", "marcas_fipe", "modelos_fipe", "config", "token",
] as const;

function syntheticInput() {
  const plan = compileLegacyColumnPlan(readInventory());
  const tables = syntheticTables(plan);
  return {
    tenantId,
    sourceSystem: "legacy-synthetic",
    columns: plan,
    tables,
    manifest: syntheticManifest(tables),
    ...identity,
    sourceOrganizationMapVersion: "synthetic-approved-map-v1",
    sourceOrganizationMap: {},
  };
}

function syntheticTables(plan: readonly ReturnType<typeof compileLegacyColumnPlan>[number][]): ReturnType<typeof compileLegacyColumnPlan>[number][] {
  const byTable = new Map<string, ReturnType<typeof compileLegacyColumnPlan>[number][]>();
  for (const column of plan) {
    byTable.set(column.table, [...(byTable.get(column.table) ?? []), column]);
  }
  const order = new Map(LOAD_ORDER.map((name, index) => [name, index]));
  return [...byTable.keys()]
    .sort((left, right) => (order.get(left) ?? Number.MAX_SAFE_INTEGER) - (order.get(right) ?? Number.MAX_SAFE_INTEGER))
    .map((name) => {
      const columns = byTable.get(name)!;
      const keyColumn = columns.find((column) => column.destination !== "structure_only" && column.destination !== "money_transport")?.column ?? columns[0]!.column;
      const hasUsableColumn = columns.some((column) => column.destination !== "structure_only" && column.destination !== "money_transport");
      const rows = hasUsableColumn ? [Object.fromEntries(columns.map((column) => [column.column, syntheticValue(column, keyColumn)]))] : [];
      return { name, keyColumns: [keyColumn], rows };
    });
}

function syntheticValue(column: ReturnType<typeof compileLegacyColumnPlan>[number], keyColumn: string): string {
  if (column.destination === "structure_only") return "";
  if (column.destination === "money_transport") return "";
  if (/(?:^|_)empresa$|(?:^|_)matriz$/.test(column.column)) return "";
  if (column.column === keyColumn) return "1";
  return `synthetic-${column.column}`;
}

function syntheticManifest(tables: readonly { name: string; rows: readonly unknown[] }[]): Record<string, number> {
  return Object.fromEntries(tables.map((table) => [table.name, table.rows.length]));
}

function readInventory(): readonly LegacyColumnInventoryRow[] {
  return readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m14.csv", import.meta.url), "utf8")
    .replaceAll("\r\n", "\n").trimEnd().split("\n").slice(1).map((line) => {
      const fields = line.split(";");
      return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
    });
}

function actor(roles: string[], permissions: string[]) {
  return { tenantId, userId: randomUUID(), roles, permissions } as never;
}

function syntheticM01Input() {
  return { ...syntheticInput(), sourceSystem: "patio_legacy", m08People: m08Input() };
}

function emptyM01Projection() {
  return {
    statusMap: new Map(),
    yardMap: new Map(),
    testYardKeys: new Set<string>(),
    branchMap: new Map(),
    profileByYardMap: new Map(),
    originAuthorityMap: new Map(),
    excludedSignals: new Map(),
  };
}

function has403(error: unknown): boolean {
  return typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 403;
}

class MemoryRepository implements LegacyImportRepository {
  departmentResult = { total: 0, created: 0, existing: 0, held: 0 };
  batch?: LegacyImportBatch;
  failOnTable?: string;
  readonly records = new Map<string, HistoricalRecord>();
  readonly recordMaps = new Map<string, { sourceTable: string; sourceKey: string; targetId: string; relationType: string }>();
  readonly commits: string[] = [];
  readonly departmentProjectionCalls: Array<{
    departmentRows: readonly Record<string, unknown>[];
    userRows: readonly Record<string, unknown>[];
  }> = [];
  readonly branchProjectionCalls: Array<{
    sectorRows: readonly Record<string, unknown>[];
    uopRows: readonly Record<string, unknown>[];
  }> = [];
  /** Filiais por organização (D-M02-7). Só elas podem ser destino do de-para empresa antiga → filial. */
  readonly branches = new Map<string, Set<string>>();
  modules: string[] = ["patios"];
  readonly projectionOrder: string[] = [];
  m01CutoverDate: string | undefined;

  addBranch(tenant: string, branchId: string): void {
    this.branches.set(tenant, new Set([...(this.branches.get(tenant) ?? []), branchId]));
  }
  async listTenantBranches(tenant: string, branchIds: readonly string[]) {
    const own = this.branches.get(tenant) ?? new Set<string>();
    return branchIds.filter((id) => own.has(id)).map((id) => ({ id, kind: "FILIAL", status: "active" }));
  }
  async readLegacyImportBranchBinding(): Promise<string | null> { return null; }
  async persistDictionaryEntry(): Promise<void> { throw new Error("not_used"); }
  async listRecordMapsByNormalizedSource(): Promise<readonly LegacyRecordMap[]> { return []; }
  openBlockingIssues = 0;

  async createBatch(tenantId: string, input: CreateLegacyImportBatchInput): Promise<LegacyImportBatch> {
    this.batch = batch(tenantId, input);
    return this.batch;
  }
  async createBatchAndAcquireLease(tenantId: string, input: CreateLegacyImportBatchInput) {
    this.batch = batch(tenantId, input);
    return {
      batch: this.batch,
      lease: { batchId: this.batch.id, ownerToken: randomUUID(), generation: 1n },
    };
  }
  async readTenantModules(): Promise<readonly string[]> { return [...this.modules]; }
  async projectM08People() {
    return {
      rowsRead: 0, archived: 0, held: 0, structureOnly: 0, partiesCreated: 0, partiesReused: 0, documents: 0, contacts: 0,
      kinds: 0, roles: 0, bankAccountHolds: 0, autoMerges: 0, suggestions: 0, byOrganization: {},
      awaitingOwnerDecision: 0, deletedInSource: {}, reconciliation: { rowsRead: 0, accounted: 0, closed: true },
    };
  }
  async linkM08ProcessRoles() {
    return { linked: 0, countedByReason: {} };
  }
  async projectM01Processes(
    _tenantId: string, input: ProjectLegacyM01ProcessesInput, _lease: unknown, onLinkPlan?: (plan: LegacyM01LinkPlan) => void,
  ) {
    onLinkPlan?.({ sourceSnapshot: this.batch.source_snapshot, steps: [], holds: new Map() });
    this.projectionOrder.push("m01");
    this.m01CutoverDate = input.cutoverDate;
    return {
      total: 0, projected: 0, held: 0, alreadyLoaded: 0, excluded: 0,
      pendingByReason: {}, excludedByReason: {}, noticesByReason: {},
    };
  }
  async projectM02Inspections() {
    this.projectionOrder.push("m02");
    return { total: 0, projected: 0, held: 0, excluded: 0 };
  }
  async findBatch(tenantId: string, batchId: string): Promise<LegacyImportBatch | null> {
    return this.batch?.tenant_id === tenantId && this.batch.id === batchId ? this.batch : null;
  }
  async resumeBatch(_tenantId: string, _batchId: string, input: ResumeLegacyImportBatchInput): Promise<LegacyImportBatch> {
    this.batch = { ...this.batch!, checkpoint: input.checkpoint, rows_read: input.counters.rowsRead, rows_written: input.counters.rowsWritten, rows_held: input.counters.rowsHeld, rows_skipped_structure_only: input.counters.rowsSkippedStructureOnly, state: input.state };
    return this.batch;
  }
  async putRecordMap(_tenantId: string, _input: PutLegacyRecordMapInput): Promise<LegacyRecordMap> { throw new Error("not_used"); }
  async listRecordMapsBySource(): Promise<readonly LegacyRecordMap[]> { return []; }
  async projectDepartmentTeams(
    _tenantId: string,
    input: { departmentRows: readonly Record<string, unknown>[]; userRows: readonly Record<string, unknown>[] },
  ) {
    this.departmentProjectionCalls.push(input);
    return this.departmentResult;
  }
  async projectBranches(
    _tenantId: string,
    input: { sectorRows: readonly Record<string, unknown>[]; uopRows: readonly Record<string, unknown>[] },
  ): Promise<void> {
    this.branchProjectionCalls.push(input);
  }
  async countOpenBlockingIssues(): Promise<number> { return this.openBlockingIssues; }
  async commitTable(_tenantId: string, input: CommitLegacyImportTableInput) {
    if (this.failOnTable === input.table) throw new Error("synthetic_interruption");
    this.commits.push(input.table);
    const records = input.records.map((record) => {
      const key = `${record.sourceTable}:${record.sourceKey}`;
      const saved = this.records.get(key) ?? ({ id: randomUUID(), ...record } as never);
      this.records.set(key, saved);
      for (const map of record.recordMaps) {
        const id = (saved as { id: string }).id;
        this.recordMaps.set(`${map.sourceTable}|${map.sourceKey}|${id}`, { ...map, targetId: id });
      }
      return saved;
    });
    this.batch = { ...this.batch!, checkpoint: { nextTableIndex: input.nextTableIndex, lastTable: input.table }, rows_read: input.counters.rowsRead, rows_written: input.counters.rowsWritten, rows_held: input.counters.rowsHeld, rows_skipped_structure_only: input.counters.rowsSkippedStructureOnly, state: "running" };
    return { batch: this.batch, records };
  }
}

function batch(tenantId: string, input: CreateLegacyImportBatchInput): LegacyImportBatch {
  const now = new Date();
  return { id: randomUUID(), tenant_id: tenantId, source_snapshot: input.sourceSnapshot, extractor_version: input.extractorVersion, transformer_version: input.transformerVersion, dictionary_version: input.dictionaryVersion, scope: input.scope, source_organization_map_version: input.sourceOrganizationMapVersion ?? null, target_yard_legacy_id: input.targetYardLegacyId ?? null, dry_run: false, state: "planned", checkpoint: null, rows_read: 0n, rows_written: 0n, rows_held: 0n, rows_skipped_structure_only: 0n, started_at: null, finished_at: null, operator_id: null, created_by: null, updated_by: null, created_at: now, updated_at: now };
}

test("M03 F6: runner encaminha as quatro fontes e o lote ao projetor", async () => {
  const seen: unknown[] = [];
  class EvidenceRepository extends MemoryRepository {
    async projectM03ConferenceEvidence(tenant: string, input: unknown): Promise<void> { seen.push({ tenant, input }); }
  }
  const repository = new EvidenceRepository();
  const sources = [{ source: "veiculos_itens", rows: [], completeness: { source: "veiculos_itens", packageSha256: "a".repeat(64), fileSha256: "b".repeat(64), declaredRows: 0 } }];
  await new LegacyImportBatchRunner(repository).run({ ...syntheticInput(), m03ConferenceProjection: { sources } } as never);
  assert.equal(seen.length, 1);
  const value = seen[0] as { tenant: string; input: { sources: unknown; importBatchId: string; sourceSystem: string } };
  assert.equal(value.tenant, tenantId);
  assert.equal(value.input.importBatchId, repository.batch!.id);
  assert.deepEqual(value.input.sources, sources);
  assert.equal(value.input.sourceSystem, syntheticInput().sourceSystem);
});

test("M03 screens every legacy row carrier before any repository call", async () => {
  const pan = ["4111", "1111", "1111", "1111"].join("");
  const raw = { ...syntheticInput(), sourceSystem: "synthetic-839-identifier" };
  const target = raw.tables.find((table) => table.name === "status_veiculos")!;
  const carrier = "sv_descricao";
  const tables = raw.tables.map((table) => table === target
    ? { ...table, rows: table.rows.map((row) => ({ ...row, [carrier]: pan })) } : table);
  const captures: unknown[][] = [];
  const m05 = async (...args: unknown[]) => {
    captures.push(args);
    assert.ok(base.batch && typeof base.batch.checkpoint === "object" && !Array.isArray(base.batch.checkpoint));
    base.batch = { ...base.batch, checkpoint: {
      ...base.batch.checkpoint,
      m05PayoutSummary: {
        version: 1, rowsRead: 1, rowsArchived: 1, draftsCreated: 0,
        issuesByCode: { M05_E01: 0, M05_E02: 0, M05_E03: 0, M05_E04: 0, M05_E05: 0, M05_E06: 0 },
      },
    } };
    return { archived: 1, held: 0, tables: [], payoutDecisions: [] };
  };
  const base = Object.assign(new MemoryRepository(), { projectM05Archive: m05 });
  const observed = new Proxy(base, {
    get(target, name) {
      const value = Reflect.get(target, name);
      if (typeof value !== "function" || name === "projectM05Archive") return value;
      return (...args: unknown[]) => {
        if (["createBatch", "commitTable", "resumeBatch", "projectDepartmentTeams"].includes(String(name))) captures.push(args);
        return Reflect.apply(value, target, args);
      };
    },
  });
  const runner = new LegacyImportBatchRunner(observed);
  await runner.run({
    ...raw, tables,
    departmentProjection: { departmentRows: [{ dt_id: "2", dt_descricao: pan }], userRows: [] },
    m05Projection: { inventory: [], rows: { patios: [{ pa_id: "1", pa_descricao: pan }] } },
  });
  const { compileLegacyFiscalColumnPlan, LEGACY_FISCAL_ARCHIVE_TABLES, LegacyFiscalArchiveRunner } =
    await import("../src/modules/legacy-import/importers/fiscal-documents.js");
  const fiscalRow = {
    ...Object.fromEntries(compileLegacyFiscalColumnPlan().filter(({ table }) => table === "documentos_fiscais")
      .map(({ column }) => [column, null])),
    df_id: "42", df_id_veic: "6", df_emissao: "2020-01-01", df_status: "confirmada",
    df_json: JSON.stringify({ note: pan, cvv: 839, nested: { cvc: "839" } }),
  };
  const fiscalTables = LEGACY_FISCAL_ARCHIVE_TABLES.map((name) => ({
    name, rows: name === "documentos_fiscais" ? [fiscalRow] : [],
  }));
  await new LegacyFiscalArchiveRunner(observed).run({
    ...identity, sourceSystem: raw.sourceSystem, tenantId: raw.tenantId,
    sourceOrganizationMapVersion: raw.sourceOrganizationMapVersion, sourceOrganizationMap: {},
    tables: fiscalTables, manifest: syntheticManifest(fiscalTables),
  });
  assert.ok(captures.length > 4);
  const encoded = JSON.stringify(captures, (_key, value) => typeof value === "bigint" ? value.toString() : value);
  assert.equal(encoded.includes(pan), false);
  const assertNoCardCode = (value: unknown): void => {
    if (typeof value === "string") {
      assert.notEqual(value, "839", "código de segurança em texto");
      try {
        const parsed: unknown = JSON.parse(value);
        if (parsed !== value) assertNoCardCode(parsed);
      } catch (error) {
        if (error instanceof assert.AssertionError) throw error;
      }
    } else if (typeof value === "number" || typeof value === "bigint") {
      assert.notEqual(String(value), "839", "código de segurança numérico");
    } else if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) {
        if (/^(cvv|cvc)$/i.test(key)) {
          assert.ok(child == null || child === "[REDACTED]", `${key} deve ser removido ou redigido`);
        }
        assertNoCardCode(child);
      }
    }
  };
  assert.throws(() => assertNoCardCode({ nested: '[{"cvv":839}]' }));
  assert.throws(() => assertNoCardCode({ nested: '{"cvc":"839"}' }));
  assert.doesNotThrow(() => assertNoCardCode({ id: "synthetic-839-identifier" }));
  assertNoCardCode(captures);
  assert.equal(encoded.includes("************1111"), true);
});

test("M14 reserves a shared physical row for the M03 page and resumes from its confirmed cursor", async () => {
  const { M03_ARCHIVE_FINANCIAL_SOURCES } = await import("../src/modules/legacy-import/importers/m03.js");
  const raw = syntheticInput();
  const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m03.csv", import.meta.url), "utf8")
    .trim().split(/\r?\n/).slice(1).map((line) => {
      const [table, column, description, usage] = line.split(";");
      return { itemId: table + "." + column, description, usage };
    });
  const tables = raw.tables.map((table) => table.name === "itens_planilha" ? {
    ...table, keyColumns: ["it_id"], rows: [{ it_id: "10", it_franquia: "0.90", it_cobranca_max: null }],
  } : table);
  const manifest = Object.fromEntries(M03_ARCHIVE_FINANCIAL_SOURCES.map((table) => [table, table === "itens_planilha" ? 1 : 0])) as
    Record<(typeof M03_ARCHIVE_FINANCIAL_SOURCES)[number], number>;
  const repository = new MemoryRepository();
  const pages: Readonly<Record<string, unknown>>[] = [];
  const projectM03Archive: NonNullable<LegacyImportRepository["projectM03Archive"]> = async (_tenantId, input) => {
    const batch = repository.batch!;
    assert.equal(input.expected, null);
    assert.equal(input.page.length, 1);
    assert.equal(input.complete, true);
    for (const entry of input.page) pages.push(entry.record.payload);
    const totals = { read: 1, written: 1, held: 0, structureOnly: 0, work: 0 };
    const checkpoint = { ...batch.checkpoint as object, m03: {
      identity: input.identity, table: "itens_planilha", lastKey: "10", complete: true, totals, byTable: { itens_planilha: totals },
    } };
    return repository.batch = { ...batch, checkpoint, rows_read: batch.rows_read + 1n, rows_written: batch.rows_written + 1n };
  };
  const projectM03Work: NonNullable<LegacyImportRepository["projectM03Work"]> = async (_tenantId, input) => {
    const batch = repository.batch!;
    assert.equal(input.expected, null);
    assert.equal(input.row.record.sourceKey, "10");
    assert.equal(input.complete, true);
    const checkpoint = { ...batch.checkpoint as object, m03Work: {
      identity: input.identity, lastKey: input.row.record.sourceKey, created: 0, reused: 0, held: 1, complete: true,
    } };
    return repository.batch = { ...batch, checkpoint };
  };
  const runner = new LegacyImportBatchRunner(Object.assign(repository, { projectM03Archive, projectM03Work }));
  const input = {
    ...raw, tables, manifest: syntheticManifest(tables),
    m03Projection: { inventory, manifest, rows: { itens_planilha: [{ it_id: "10", it_descricao: "Item sintético", it_apagado: "N" }] } },
  };
  const result = await runner.run(input);
  const replay = await runner.run({ ...input, existingBatchId: result.id });
  assert.deepEqual(pages, [{ it_id: "10", it_franquia: "90", it_cobranca_max: null, it_descricao: "Item sintético", it_apagado: "N" }]);
  assert.equal([...repository.records.values()].some((record) => record.source_table === "itens_planilha"), false);
  assert.equal(replay.rows_read, result.rows_read);
  assert.deepEqual(replay.checkpoint, result.checkpoint);
});
