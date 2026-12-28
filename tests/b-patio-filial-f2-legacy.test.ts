// B-PATIO-FILIAL-OBRIGATORIA F2 — a carga do sistema antigo grava numa filial só. Tudo em memória.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { m08Input } from "./helpers/legacy-m08-input.js";

import type { LegacyImportBatch } from "@prisma/client";

import { legacyHoldIssueLabel } from "../frontend/src/modules/legacy-archive/legacy-archive.labels.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { compileM01StatusMap, decideM01VehicleRow, M01_STATUS_CSV_HEADER, parseM01Delimited } from "../src/modules/legacy-import/contracts/m01-load-contract.js";
import { LegacyFiscalArchiveRunner, LEGACY_FISCAL_ARCHIVE_TABLES, type RunLegacyFiscalArchiveInput } from "../src/modules/legacy-import/importers/fiscal-documents.js";
import { archiveLegacyM05, type M05ArchiveTarget } from "../src/modules/legacy-import/importers/m05.import.js";
import { LEGACY_M05_TABLES } from "../src/modules/legacy-import/importers/m05.js";
import { planLegacyYardBranchLinks } from "../src/modules/legacy-import/importers/yard-branch-links.js";
import { compileLegacyColumnPlan, type LegacyColumnInventoryRow } from "../src/modules/legacy-import/legacy-column-plan.js";
import type { LegacyImportIssueDraft } from "../src/modules/legacy-import/legacy-import-issues.types.js";
import type {
  CommitLegacyImportTableInput,
  CreateLegacyImportBatchInput,
  LegacyImportRepository,
} from "../src/modules/legacy-import/legacy-import.types.js";

const tenantId = randomUUID();
const m01Actor = { tenantId, userId: randomUUID(), roles: ["tenant_admin"], permissions: ["legacy_import:run"], explicitPermissions: true } as const;
const branchA = randomUUID();
const branchB = randomUUID();
const identity = { sourceSnapshot: "synthetic-sha256", extractorVersion: "v1", transformerVersion: "v1", dictionaryVersion: "v1", scope: "archive" as const };
const COMPANIES = Array.from({ length: 23 }, (_, index) => String(index + 1));

type FakeBranch = { readonly tenant: string; readonly kind: string; readonly status: string };

class BindingRepository {
  readonly branches = new Map<string, FakeBranch>();
  binding: string | null = null;
  batches = 0;
  writes = 0;
  openBlockingIssues = 0;
  batch?: LegacyImportBatch;

  add(id: string, over: Partial<FakeBranch> = {}): void {
    this.branches.set(id.toLowerCase(), { tenant: tenantId, kind: "FILIAL", status: "active", ...over });
  }
  async listTenantBranches(tenant: string, ids: readonly string[]) {
    return ids.flatMap((id) => {
      const found = this.branches.get(id.toLowerCase());
      return found && found.tenant === tenant ? [{ id: id.toLowerCase(), kind: found.kind, status: found.status }] : [];
    });
  }
  async readLegacyImportBranchBinding(): Promise<string | null> { return this.binding; }
  async createBatch(_tenant: string, input: CreateLegacyImportBatchInput): Promise<LegacyImportBatch> {
    this.batches += 1;
    this.batch = {
      id: randomUUID(), tenant_id: tenantId, source_organization_map_version: input.sourceOrganizationMapVersion ?? null,
      target_yard_legacy_id: input.targetYardLegacyId ?? null, source_snapshot: input.sourceSnapshot, extractor_version: input.extractorVersion,
      transformer_version: input.transformerVersion, dictionary_version: input.dictionaryVersion, scope: input.scope,
      state: "planned", checkpoint: null, rows_read: 0n, rows_written: 0n, rows_held: 0n, rows_skipped_structure_only: 0n,
    } as LegacyImportBatch;
    return this.batch;
  }
  async findBatch(): Promise<LegacyImportBatch | null> { return this.batch ?? null; }
  async resumeBatch(_tenant: string, _batchId: string, input: { readonly state: string }): Promise<LegacyImportBatch> {
    this.batch = { ...this.batch!, state: input.state } as LegacyImportBatch;
    return this.batch;
  }
  async countOpenBlockingIssues(): Promise<number> { return this.openBlockingIssues; }
  async commitTable(_tenant: string, input: CommitLegacyImportTableInput) {
    // Como o repositório real: só a gravação com filial vincula a organização.
    for (const record of input.records) {
      this.writes += 1;
      if (record.branchId) this.binding ??= record.branchId.toLowerCase();
    }
    return { batch: this.batch!, records: input.records.map((record) => ({ ...record, id: randomUUID() }) as never) };
  }
  as(): LegacyImportRepository { return this as unknown as LegacyImportRepository; }
}

function repositoryAB(): BindingRepository {
  const repository = new BindingRepository();
  repository.add(branchA);
  repository.add(branchB);
  return repository;
}

test("F2: correspondência com filial nula ou divergente fica fora do mapa", () => {
  const yard = () => randomUUID();
  const ok = yard();
  const result = planLegacyYardBranchLinks({
    patios: [
      { pa_id: "1", pa_empresa: "2" },
      { pa_id: "2", pa_empresa: "2" },
      { pa_id: "3", pa_empresa: "2" },
      { pa_id: "4", pa_empresa: "2" },
    ],
    sourceOrganizationMap: { "2": branchA },
    mappedYards: new Map([
      ["1", { yardId: ok, branchId: branchA }],
      ["2", { yardId: yard(), branchId: branchB }],
      ["3", { yardId: yard(), branchId: null }],
    ]),
  });
  assert.deepEqual([...result.yardMap], [["1", ok]]);
  assert.deepEqual(result.held, [
    { sourceKey: "2", reason: "filial_divergente" },
    { sourceKey: "3", reason: "filial_divergente" },
    { sourceKey: "4", reason: "patio_sem_correspondencia" },
  ]);
});

test("F2: identificador de filial em maiúsculas é a mesma filial no mapa de pátio e na carga", async () => {
  const yardId = randomUUID();
  const planned = planLegacyYardBranchLinks({
    patios: [{ pa_id: "1", pa_empresa: "2" }],
    sourceOrganizationMap: { "2": branchA.toUpperCase() },
    mappedYards: new Map([["1", { yardId, branchId: branchA }]]),
  });
  assert.deepEqual([...planned.yardMap], [["1", yardId]]);
  const repository = repositoryAB();
  repository.binding = branchA;
  await new LegacyImportBatchRunner(repository.as()).run(runnerInput({ "2": branchA.toUpperCase() }, "2"));
  assert.ok(repository.writes > 0);
});

test("F2: de-para com destino que não é Filial falha antes de criar o lote", async () => {
  const matriz = randomUUID();
  const inactive = randomUUID();
  const foreign = randomUUID();
  const repository = repositoryAB();
  repository.add(matriz, { kind: "MATRIZ" });
  repository.add(inactive, { status: "inactive" });
  repository.add(foreign, { tenant: randomUUID() });
  const runner = new LegacyImportBatchRunner(repository.as());
  await assert.rejects(runner.run(runnerInput({ "2": matriz }, "2")), /legacy_import_branch_not_filial:2$/);
  await assert.rejects(runner.run(runnerInput({ "2": inactive }, "2")), /legacy_import_branch_inactive:2$/);
  await assert.rejects(runner.run(runnerInput({ "2": "nao-e-uuid" }, "2")), /legacy_import_invalid_branch_id:2$/);
  await assert.rejects(runner.run(runnerInput({ "2": foreign }, "2")), /legacy_import_branch_outside_tenant:2$/);
  await assert.rejects(
    runner.run({ ...m01RunnerInput({ "2": branchA }, "2"), m01Projection: m01Source(new Map([["2", foreign]])) }, m01Actor),
    /legacy_import_branch_outside_tenant:2$/,
  );
  assert.deepEqual({ batches: repository.batches, writes: repository.writes }, { batches: 0, writes: 0 });
});

test("T-09b · CA-09 · recusa os 23 códigos repartidos entre duas filiais da organização antes de gravar", async () => {
  const repository = repositoryAB();
  const map = Object.fromEntries(COMPANIES.map((code) => [code, Number(code) > 12 ? branchB : branchA]));
  const runner = new LegacyImportBatchRunner(repository.as());
  await assert.rejects(runner.run(runnerInput(map, "2")), /^Error: legacy_import_branch_map_multiple_targets$/);
  await assert.rejects(
    runner.run({ ...m01RunnerInput({}, ""), m01Projection: m01Source(new Map([["1", branchA], ["2", branchB]])) }, m01Actor),
    /^Error: legacy_import_branch_map_multiple_targets$/,
  );
  await assert.rejects(
    runner.run({ ...m01RunnerInput({ "2": branchA }, "2"), m01Projection: m01Source(new Map([["2", branchB]])) }, m01Actor),
    /^Error: legacy_import_branch_binding_mismatch$/,
  );
  assert.deepEqual({ batches: repository.batches, writes: repository.writes, binding: repository.binding }, { batches: 0, writes: 0, binding: null });
});

test("T-09c · CA-09 · recusa retomada e lote novo da organização com filial diferente sem gravar", async () => {
  const repository = repositoryAB();
  const runner = new LegacyImportBatchRunner(repository.as());
  await runner.run(runnerInput({ "2": branchA }, "2"));
  assert.equal(repository.binding, branchA);
  const before = { batches: repository.batches, writes: repository.writes };
  await assert.rejects(runner.run(runnerInput({ "2": branchB }, "2")), /^Error: legacy_import_branch_binding_mismatch$/);
  await assert.rejects(
    runner.run({ ...runnerInput({ "2": branchB }, "2"), existingBatchId: repository.batch!.id }),
    /^Error: legacy_import_branch_binding_mismatch$/,
  );
  // M01 (emenda): a segunda filial chega só pelos processos.
  await assert.rejects(
    runner.run({ ...m01RunnerInput({}, ""), m01Projection: m01Source(new Map([["2", branchB]])) }, m01Actor),
    /^Error: legacy_import_branch_binding_mismatch$/,
  );
  assert.deepEqual({ batches: repository.batches, writes: repository.writes }, before);
});

test("T-09d · CA-09 · LegacyFiscalArchiveRunner recusa filial diferente da vinculação antes de gravar", async () => {
  const repository = repositoryAB();
  repository.binding = branchA;
  await assert.rejects(
    new LegacyFiscalArchiveRunner(repository.as()).run(fiscalInput({ "2": branchB })),
    /^Error: legacy_import_branch_binding_mismatch$/,
  );
  assert.deepEqual({ batches: repository.batches, writes: repository.writes }, { batches: 0, writes: 0 });
});

test("T-09f · CA-09 · execução sem registro não prende a organização na filial errada", async () => {
  const repository = repositoryAB();
  const runner = new LegacyImportBatchRunner(repository.as());
  await runner.run(runnerInput({ "2": branchB }, ""));
  assert.equal(repository.binding, null, "nenhuma linha com filial: nada vincula");
  await runner.run(runnerInput({ "2": branchA }, "2"));
  assert.equal(repository.binding, branchA);
});

test("T-09k · CA-08 · pátio retido pelo planejador cai em patio_nao_mapeado no M01", () => {
  const planned = planLegacyYardBranchLinks({
    patios: [{ pa_id: "P-DIVERGENTE", pa_empresa: "2" }],
    sourceOrganizationMap: { "2": branchA },
    mappedYards: new Map([["P-DIVERGENTE", { yardId: randomUUID(), branchId: branchB }]]),
  });
  const decision = decideM01VehicleRow(
    { sourceKey: "V-1", deletionMark: "N", status: "1", confirmed: "S", entryDate: "2026-03-10", yardKey: "P-DIVERGENTE", companyKey: "2" },
    {
      actorTenantId: tenantId,
      statusMap: compileM01StatusMap(parseM01Delimited(readFileSync("docs/migracao-legado/m01/estados.csv", "utf8"), M01_STATUS_CSV_HEADER)),
      yardMap: planned.yardMap,
      testYardKeys: new Set(),
      branchMap: new Map([["2", branchA]]),
      ceiling: "2026-11-18",
    },
  );
  assert.equal(decision.kind, "hold");
  assert.equal(decision.kind === "hold" ? decision.reason : null, "patio_nao_mapeado");
});

test("T-09l · CA-07/CA-08 · o código de filial divergente tem rótulo próprio", () => {
  assert.equal(legacyHoldIssueLabel("PATIO_FILIAL_DIVERGENTE"), "Filial do pátio diferente da do sistema antigo");
});

test("T-09m · CA-08 · M05 com filial do pátio divergente abre PATIO_FILIAL_DIVERGENTE e não decide repasse", async () => {
  const yardId = randomUUID();
  const run = async (yardBranch: (() => Promise<string | null>) | undefined) => {
    const holds: LegacyImportIssueDraft[] = [];
    let profileReads = 0;
    const archived: string[] = [];
    const target: M05ArchiveTarget = {
      archive: async (record) => { archived.push(record.sourceKey); },
      hold: async (issue) => { holds.push(issue); },
      hasMap: async () => true,
      resolveYardId: async () => yardId,
      ...(yardBranch ? { resolveYardBranchId: yardBranch } : {}),
      findActiveYardPayoutProfile: async () => {
        profileReads += 1;
        return { id: randomUUID(), tenantId, yardId, receiptMode: "CARD_MACHINE_MANUAL", version: 1, status: "ACTIVE", shares: [] };
      },
      loadFiscalProfile: async () => { throw new Error("maquininha não lê perfil fiscal"); },
    };
    const result = await archiveLegacyM05({
      sourceSystem: "patio_legacy", importBatchId: randomUUID(), inventory: m05Inventory(),
      sourceOrganizationMap: { "2": branchA.toUpperCase() },
      rows: { patios: [m05PatioRow("1", { pa_empresa: "2", pa_perc: "10" })] },
    }, target);
    return {
      codes: holds.map((issue) => issue.issueCode),
      decisions: result.payoutDecisions.length, profileReads, archived: archived.length,
    };
  };
  const divergent = { codes: ["PATIO_FILIAL_DIVERGENTE"], decisions: 0, profileReads: 0, archived: 1 };
  assert.deepEqual(await run(async () => null), divergent, "pátio sem filial");
  assert.deepEqual(await run(async () => branchB), divergent, "pátio de outra filial");
  assert.deepEqual(await run(undefined), divergent, "alvo sem o método conta como desconhecida");
  assert.deepEqual(await run(async () => branchA), { codes: [], decisions: 1, profileReads: 1, archived: 1 });
});

function inventoryRows(): readonly LegacyColumnInventoryRow[] {
  return readFileSync("docs/migracao-legado/inventario-esquema-m14.csv", "utf8")
    .replaceAll("\r\n", "\n").trimEnd().split("\n").slice(1).map((line) => {
      const fields = line.split(";");
      return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
    });
}

/** Manifesto completo e vazio, com uma linha de `status_veiculos` da empresa informada ("" = linha sem empresa). */
function runnerInput(sourceOrganizationMap: Record<string, string>, company: string): RunLegacyImportInput {
  const columns = compileLegacyColumnPlan(inventoryRows());
  const tables = [...new Set(columns.map((column) => column.table))].map((name) => ({
    name,
    keyColumns: [name === "status_veiculos" ? "sv_id" : columns.find((column) => column.table === name)!.column],
    rows: name === "status_veiculos" ? [{ sv_id: "5", sv_descricao: "Em Pátio", sv_empresa: company, sv_apagado: "N" }] : [],
  }));
  return {
    ...identity, tenantId, sourceSystem: "legacy-synthetic", columns, tables,
    manifest: Object.fromEntries(tables.map((table) => [table.name, table.rows.length])),
    sourceOrganizationMapVersion: "synthetic-approved-map-v1", sourceOrganizationMap,
  };
}

function m01RunnerInput(sourceOrganizationMap: Record<string, string>, company: string) {
  return { ...runnerInput(sourceOrganizationMap, company), sourceSystem: "patio_legacy", m08People: m08Input() };
}

function m01Source(branchMap: ReadonlyMap<string, string>): NonNullable<RunLegacyImportInput["m01Projection"]> {
  return {
    statusMap: new Map(), yardMap: new Map(), testYardKeys: new Set<string>(), branchMap,
    profileByYardMap: new Map(), originAuthorityMap: new Map(), excludedSignals: new Map(),
  };
}

function fiscalInput(sourceOrganizationMap: Record<string, string>): RunLegacyFiscalArchiveInput {
  const tables = LEGACY_FISCAL_ARCHIVE_TABLES.map((name) => ({ name, rows: [] }));
  return {
    ...identity, scope: "fiscal", tenantId, sourceSystem: "patio_legacy", tables,
    manifest: Object.fromEntries(tables.map((table) => [table.name, 0])),
    sourceOrganizationMapVersion: "synthetic-approved-map-v1", sourceOrganizationMap,
  };
}

function m05PatioRow(key: string, overrides: Record<string, unknown>): Record<string, unknown> {
  const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.patios;
  return {
    ...Object.fromEntries([...schema.payloadFields, ...schema.redactedFields].map((field) => [field, null])),
    pa_id: key,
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
