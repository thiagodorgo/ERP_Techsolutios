import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { HistoricalRecord, LegacyImportBatch, LegacyRecordMap } from "@prisma/client";

import { LegacyImportBatchRunner } from "../src/modules/legacy-import/import-batch.runner.js";
import { compileLegacyColumnPlan, type LegacyColumnInventoryRow } from "../src/modules/legacy-import/legacy-column-plan.js";
import { LegacyImportService } from "../src/modules/legacy-import/legacy-import.service.js";
import type {
  CommitLegacyImportTableInput,
  CreateLegacyImportBatchInput,
  LegacyImportRepository,
  PutLegacyRecordMapInput,
  ResumeLegacyImportBatchInput,
} from "../src/modules/legacy-import/legacy-import.types.js";

const tenantId = randomUUID();
const identity = { sourceSnapshot: "synthetic-sha256", extractorVersion: "v1", transformerVersion: "v1", scope: "archive" as const };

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
  assert.equal(resumed.rows_read, 2n);
  assert.equal(resumed.rows_written, 2n);
  assert.equal(repository.records.size, 2);

  const replay = await runner.run({ ...input, existingBatchId: batchId });
  assert.equal(replay.rows_written, 2n);
  assert.equal(repository.records.size, 2);
});

test("B-LEG-M14-05 C5/parada: coluna empresa exige versão aprovada do de-para D-M14-05", async () => {
  const repository = new MemoryRepository();
  const runner = new LegacyImportBatchRunner(repository);
  const input = syntheticInput();
  await assert.rejects(
    runner.run({
      ...input,
      sourceOrganizationMapVersion: undefined,
      tables: [{ ...input.tables[0]!, rows: [{ sv_id: "5", sv_descricao: "Em Pátio", sv_empresa: "2", sv_apagado: "N" }] }],
    }),
    /legacy_import_decision_required:D-M14-05/,
  );
  assert.equal(repository.commits.length, 0);
});

test("B-LEG-M12-09: runner de produção projeta departamentos e usuários depois de arquivar as tabelas", async () => {
  const repository = new MemoryRepository();
  const runner = new LegacyImportBatchRunner(repository);
  const input = syntheticInput();

  await runner.run({
    ...input,
    columns: [
      ...input.columns,
      { table: "departamentos", column: "dt_id", action: "archive" as const },
      { table: "departamentos", column: "dt_descricao", action: "archive" as const },
      { table: "usuarios", column: "us_id", action: "archive" as const },
      { table: "usuarios", column: "us_id_depto", action: "archive" as const },
    ],
    tables: [
      { name: "departamentos", expectedRows: 1, keyColumns: ["dt_id"], rows: [{ dt_id: "7", dt_descricao: "Administrativo" }] },
      { name: "usuarios", expectedRows: 1, keyColumns: ["us_id"], rows: [{ us_id: "41", us_id_depto: "7" }] },
    ],
  });

  assert.equal(repository.departmentProjectionCalls.length, 1);
  assert.deepEqual(repository.departmentProjectionCalls[0]?.departmentRows, [{ dt_id: "7", dt_descricao: "Administrativo" }]);
  assert.deepEqual(repository.departmentProjectionCalls[0]?.userRows, [{ us_id: "41", us_id_depto: "7" }]);
});

test("B-LEG-M14-05 permissão: papel de organização e plataforma sem chave recebem 403", () => {
  const service = new LegacyImportService(new LegacyImportBatchRunner(new MemoryRepository()));
  const input = syntheticInput();
  assert.throws(() => service.run(actor(["tenant_admin"], ["platform:legacy-import:run"]), input), has403);
  assert.throws(() => service.run(actor(["platform_admin"], []), input), has403);
});

test("B-LEG-M14-05 permissão: Admin Plataforma com chave executa o runner", async () => {
  const service = new LegacyImportService(new LegacyImportBatchRunner(new MemoryRepository()));
  const result = await service.run(actor(["platform_admin"], ["platform:legacy-import:run"]), syntheticInput());
  assert.equal(result.state, "done");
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

function syntheticInput() {
  const plan = compileLegacyColumnPlan(readInventory());
  return {
    tenantId,
    sourceSystem: "legacy-synthetic",
    columns: plan,
    tables: [
      { name: "status_veiculos", expectedRows: 1, keyColumns: ["sv_id"], rows: [{ sv_id: "5", sv_descricao: "Em Pátio", sv_empresa: "", sv_apagado: "N" }] },
      { name: "situacoes", expectedRows: 1, keyColumns: ["st_id"], rows: [{ st_id: "1", st_descricao: "Sintética" }] },
    ],
    ...identity,
    sourceOrganizationMapVersion: "synthetic-approved-map-v1",
  };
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

function has403(error: unknown): boolean {
  return typeof error === "object" && error !== null && "statusCode" in error && error.statusCode === 403;
}

class MemoryRepository implements LegacyImportRepository {
  batch?: LegacyImportBatch;
  failOnTable?: string;
  readonly records = new Map<string, HistoricalRecord>();
  readonly commits: string[] = [];
  readonly departmentProjectionCalls: Array<{ departmentRows: readonly Record<string, unknown>[]; userRows: readonly Record<string, unknown>[] }> = [];

  async createBatch(_tenantId: string, input: CreateLegacyImportBatchInput): Promise<LegacyImportBatch> {
    this.batch = batch(input);
    return this.batch;
  }
  async findBatch(): Promise<LegacyImportBatch | null> { return this.batch ?? null; }
  async resumeBatch(_tenantId: string, _batchId: string, input: ResumeLegacyImportBatchInput): Promise<LegacyImportBatch> {
    this.batch = { ...this.batch!, checkpoint: input.checkpoint, rows_read: input.counters.rowsRead, rows_written: input.counters.rowsWritten, rows_held: input.counters.rowsHeld, rows_skipped_structure_only: input.counters.rowsSkippedStructureOnly, state: input.state };
    return this.batch;
  }
  async putRecordMap(_tenantId: string, _input: PutLegacyRecordMapInput): Promise<LegacyRecordMap> { throw new Error("not_used"); }
  async listRecordMapsBySource(): Promise<readonly LegacyRecordMap[]> { return []; }
  async projectDepartmentTeams(
    _tenantId: string,
    input: { departmentRows: readonly Record<string, unknown>[]; userRows: readonly Record<string, unknown>[] },
  ): Promise<void> {
    this.departmentProjectionCalls.push(input);
  }
  async commitTable(_tenantId: string, input: CommitLegacyImportTableInput) {
    if (this.failOnTable === input.table) throw new Error("synthetic_interruption");
    this.commits.push(input.table);
    const records = input.records.map((record) => {
      const key = `${record.sourceTable}:${record.sourceKey}`;
      const saved = this.records.get(key) ?? ({ id: randomUUID(), ...record } as never);
      this.records.set(key, saved);
      return saved;
    });
    this.batch = { ...this.batch!, checkpoint: { nextTableIndex: input.nextTableIndex, lastTable: input.table }, rows_read: input.counters.rowsRead, rows_written: input.counters.rowsWritten, rows_held: input.counters.rowsHeld, rows_skipped_structure_only: input.counters.rowsSkippedStructureOnly, state: "running" };
    return { batch: this.batch, records };
  }
}

function batch(input: CreateLegacyImportBatchInput): LegacyImportBatch {
  const now = new Date();
  return { id: randomUUID(), tenant_id: tenantId, source_snapshot: input.sourceSnapshot, extractor_version: input.extractorVersion, transformer_version: input.transformerVersion, scope: input.scope, state: "planned", checkpoint: null, rows_read: 0n, rows_written: 0n, rows_held: 0n, rows_skipped_structure_only: 0n, started_at: null, finished_at: null, operator_id: null, created_by: null, updated_by: null, created_at: now, updated_at: now };
}
