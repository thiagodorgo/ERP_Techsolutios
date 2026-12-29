import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import test from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { compileLegacyM09ColumnPlan } from "../src/modules/legacy-import/importers/m09.js";
import { compileLegacyColumnPlan } from "../src/modules/legacy-import/legacy-column-plan.js";
import { PrismaLegacyImportIssueRepository } from "../src/modules/legacy-import/legacy-import-issues-prisma.repository.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import type { CommitLegacyImportTableInput, LegacyImportLeaseIdentity } from "../src/modules/legacy-import/legacy-import.types.js";
import { transformLegacyRow, type LegacySourceRow } from "../src/modules/legacy-import/legacy-row.transformer.js";
import { evaluateM09CutoverReadiness, type M09CutoverReadinessInput } from "../src/modules/legacy-import/m09-cutover-readiness.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";

type Projection = NonNullable<RunLegacyImportInput["m09Projection"]>;
type Fixture = Required<Pick<Projection, "atendimentoRows" | "atendimentoSeguradoraRows" | "autoridadeRows" |
  "departamentoRows" | "motoristaRows" | "reboqueRows" | "veiculoRows" | "veiculoAutorizadoRows">> & {
  testRows: LegacySourceRow[];
};

const fixture: Fixture = JSON.parse(readFileSync(new URL("./fixtures/leg-m09-07-rehearsal.json", import.meta.url), "utf8"));
const { testRows, ...projectionRows } = fixture;
const sourceSystem = "m09-synthetic";
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const identity = {
  sourceSnapshot: digest(fixture),
  scope: "archive" as const,
  extractorVersion: "m09-synthetic-extractor@1",
  transformerVersion: "m09-synthetic-transformer@1",
  dictionaryVersion: "m09-synthetic-dictionary@1",
  sourceOrganizationMapVersion: "m09-synthetic-mapping@1",
};
const organizationRef = digest("synthetic-m09-organization");

function inventory(module: "m09" | "m14") {
  return readFileSync(new URL(`../docs/migracao-legado/inventario-esquema-${module}.csv`, import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(1).map((line) => {
      const [itemId, , , description, , usage] = line.split(";");
      return { itemId: itemId!, description: description!, usage: usage! };
    });
}

const coreColumns = compileLegacyColumnPlan(inventory("m14"));
const m09Inventory = inventory("m09");
const m09Columns = compileLegacyM09ColumnPlan(m09Inventory);

const sources = [
  { table: "atendimento", key: "at_id", rows: fixture.atendimentoRows },
  { table: "atendimento_seguradora", key: "at_id", rows: fixture.atendimentoSeguradoraRows },
  { table: "autoridades", key: "au_id", rows: fixture.autoridadeRows },
  { table: "departamentos", key: "dt_id", rows: fixture.departamentoRows },
  { table: "motoristas", key: "mt_id", rows: fixture.motoristaRows },
  { table: "reboques", key: "rb_id", rows: fixture.reboqueRows },
  { table: "veiculos", key: "ve_id", rows: fixture.veiculoRows },
  { table: "veiculos_autorizados", key: "va_id", rows: fixture.veiculoAutorizadoRows },
] as const;

function completeRows(table: string, rows: readonly LegacySourceRow[]) {
  const defaults = Object.fromEntries(m09Columns.filter((column) => column.table === table).map(({ column }) => [column, null]));
  return rows.map((row) => ({ ...defaults, ...row }));
}

class RehearsalRepository extends PrismaLegacyImportRepository {
  readonly committed: string[] = [];
  beforeCommit?: (input: CommitLegacyImportTableInput) => Promise<void>;

  override async commitTable(tenantId: string, input: CommitLegacyImportTableInput, lease?: LegacyImportLeaseIdentity) {
    await this.beforeCommit?.(input);
    const result = await super.commitTable(tenantId, input, lease);
    this.committed.push(input.table);
    return result;
  }
}

async function prepare(db: PrismaClient, tenantId: string) {
  const repository = new RehearsalRepository(db);
  const runner = new LegacyImportBatchRunner(repository);
  const issueRepository = new PrismaLegacyImportIssueRepository(db);
  const where = { tenant_id: tenantId };
  const actor = await db.user.create({ data: { ...where, name: "Operador sintético", email: `${randomUUID()}@example.invalid` } });
  const branch = await db.branch.create({ data: { ...where, name: "Filial sintética", code: "M09" } });
  const yard = await db.yard.create({ data: { ...where, name: "Pátio sintético", address: "Endereço sintético", branch_id: branch.id } });
  const authority = await db.authorityUnit.create({ data: { ...where, name: "Unidade sintética", kind: "UOP", default_yard_id: yard.id } });
  const supplier = await db.supplier.create({ data: { ...where, name: "Prestador sintético" } });
  const driverParty = await db.party.create({ data: {
    ...where, kind: "PERSON", display_name: "Guincheiro sintético", document_type: "NONE", identity_confidence: "PROVISIONAL",
  } });
  const vehicleWork = await db.workOrder.create({ data: { ...where, code: "M01-SYNTHETIC", title: "Ordem sintética", status: "open", yard_id: yard.id } });
  const prerequisite = await repository.createBatch(tenantId, identity);
  const seedMap = (sourceTable: string, sourceKey: string, targetModel: string, targetId: string) =>
    repository.putRecordMap(tenantId, { sourceSystem, sourceTable, sourceKey, targetModel, targetId,
      relationType: "1:1", importBatchId: prerequisite.id });
  await seedMap("uop", "5", "AuthorityUnit", authority.id);
  await seedMap("auto_socorro", "26", "Supplier", supplier.id);
  await seedMap("motoristas", "1", "Party", driverParty.id);
  await seedMap("veiculos", "1", "WorkOrder", vehicleWork.id);

  // Reproduce the existing owner-side archive inputs before running the M09 projections.
  let rowsRead = 0n;
  for (const [index, { table, key, rows }] of sources.slice(-2).entries()) {
    const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table]!;
    const columns = schema.payloadFields.map((column) => ({
      itemId: `${table}.${column}`, description: "", usage: "", table, column,
      destination: column === key ? "record_map" as const : "historical_record" as const,
    }));
    const records = rows.map((row) => transformLegacyRow({ sourceSystem, table, keyColumns: [key], columns }, {
      ...Object.fromEntries(columns.map(({ column }) => [column, null])), ...row,
    } as LegacySourceRow).record);
    rowsRead += BigInt(records.length);
    await repository.commitTable(tenantId, { ...identity, batchId: prerequisite.id, table,
      nextTableIndex: index + 1, records, issues: [], counters: {
        rowsRead, rowsWritten: rowsRead, rowsHeld: 0n, rowsSkippedStructureOnly: 0n,
      } });
  }
  repository.committed.length = 0;

  const tables = [...new Set(coreColumns.map(({ table }) => table))].sort((left, right) =>
    left === "teste" ? -1 : right === "teste" ? 1 : left.localeCompare(right)).map((name) => {
    const columns = coreColumns.filter(({ table }) => table === name);
    return { name, keyColumns: [name === "teste" ? "te_id" : columns[0]!.column], rows: name === "teste"
      ? testRows.map((row) => ({ ...Object.fromEntries(columns.map(({ column }) => [column, null])), ...row })) : [] };
  });
  const input: RunLegacyImportInput = {
    ...identity, sourceSystem, tenantId, actorUserId: actor.id, columns: coreColumns, tables,
    manifest: Object.fromEntries(tables.map(({ name, rows }) => [name, rows.length])), sourceOrganizationMap: { "8": branch.id },
    m09Projection: {
      ...projectionRows, inventory: m09Inventory, towDriverYardMap: { "1": yard.id },
      atendimentoRows: completeRows("atendimento", fixture.atendimentoRows),
      atendimentoSeguradoraRows: completeRows("atendimento_seguradora", fixture.atendimentoSeguradoraRows),
      autoridadeRows: completeRows("autoridades", fixture.autoridadeRows),
      departamentoRows: completeRows("departamentos", fixture.departamentoRows),
      motoristaRows: completeRows("motoristas", fixture.motoristaRows),
      reboqueRows: completeRows("reboques", fixture.reboqueRows),
    },
  };
  return { db, where, tenantId, actor, supplier, vehicleWork, prerequisite, input, repository, runner, issueRepository, seedMap };
}

type Environment = Awaited<ReturnType<typeof prepare>>;

async function snapshot({ db, where }: Environment) {
  return {
    batches: await db.legacyImportBatch.count({ where }),
    history: await db.historicalRecord.count({ where }),
    mappings: await db.legacyRecordMap.count({ where }),
    issues: await db.legacyImportIssue.count({ where }),
    workOrders: await db.workOrder.count({ where }),
    vehicles: await db.providerVehicle.count({ where }),
    drivers: await db.towDriver.count({ where }),
    credentials: await db.authorityCredential.count({ where }),
    dispatch: await db.fieldDispatchEvent.count({ where }),
    financialItems: await db.workOrderFinancialItem.count({ where }),
  };
}

async function exercise(env: Environment, interrupt: boolean) {
  const started = performance.now();
  const { db, where, tenantId, input, repository, runner, issueRepository } = env;
  const interrupted = "m09_synthetic_interruption";
  const firstTable = input.tables[0]!.name;
  let beforeFailure: Awaited<ReturnType<RehearsalRepository["findBatch"]>> | undefined;
  let committedAfterResume: readonly string[] = [];
  if (interrupt) {
    repository.beforeCommit = async ({ batchId, table }) => {
      if (table !== input.tables[1]!.name) return;
      beforeFailure = await repository.findBatch(tenantId, batchId);
      throw new Error(interrupted);
    };
    try {
      await assert.rejects(runner.run(input), { message: interrupted });
    } finally {
      repository.beforeCommit = undefined;
    }
  }
  const getBatch = () => db.legacyImportBatch.findFirstOrThrow({ where: { ...where, id: { not: env.prerequisite.id } } });
  const failed = interrupt ? await getBatch() : undefined;
  const historyAfterFailure = failed ? await db.historicalRecord.count({ where: { ...where, import_batch_id: failed.id } }) : undefined;
  const blockingError = { message: "legacy_import_blocking_issues_open" };
  await assert.rejects(runner.run(failed ? { ...input, existingBatchId: failed.id } : input), blockingError);
  if (interrupt) committedAfterResume = repository.committed.slice(1);

  const waiting = await getBatch();
  const current = { ...input, existingBatchId: waiting.id };
  const heldRef = legacyIssueKeyRef(sourceSystem, "reboques", "3");
  const original = () => db.historicalRecord.findFirstOrThrow({ where: { ...where, source_table: "reboques", source_key: "3" } });
  const orphanOriginal = await original();
  const heldIssues = await db.legacyImportIssue.findMany({ where: { ...where, import_batch_id: waiting.id, state: "open", severity: "blocking" } });
  assert.deepEqual(heldIssues.map(({ source_table, issue_code }) => `${source_table}:${issue_code}`).sort(),
    ["reboques:ORPHAN_PARENT", "veiculos_autorizados:ORPHAN_PARENT", "veiculos_autorizados:ORPHAN_PARENT"]);
  const orphan = heldIssues.find(({ source_key_ref }) => source_key_ref === heldRef);
  assert.ok(orphan);
  assert.equal(orphan.reason, "Prestador do reboque não resolvido por id.");
  assert.match(orphanOriginal.integrity_sha256 ?? "", /^[a-f0-9]{64}$/);
  const readVehicleMap = () => repository.listRecordMapsBySource(tenantId, sourceSystem, "reboques", "3");
  assert.equal((await readVehicleMap()).filter(({ target_model }) => target_model === "ProviderVehicle").length, 0);
  // Apply the approved supplier mapping without altering the row or the snapshot identity.
  await env.seedMap("auto_socorro", "27", "Supplier", env.supplier.id);
  for (const issue of heldIssues) {
    const ambiguousPlate = issue.source_key_ref === legacyIssueKeyRef(sourceSystem, "veiculos_autorizados", "1");
    await issueRepository.resolveIssue(tenantId, issue.id, { actorUserId: env.actor.id, canReconcilePayouts: false,
      state: ambiguousPlate ? "accepted" : "resolved",
      resolutionNote: ambiguousPlate ? "Manter autorização ambígua somente em acervo" : "De-para do prestador confirmado" });
  }
  const beforeReprocess = await snapshot(env);
  const finished = await runner.run(current);
  assert.equal(finished.state, "done");
  const afterReprocess = await snapshot(env);
  const targets = (await readVehicleMap()).filter(({ target_model }) => target_model === "ProviderVehicle");
  assert.equal(targets.length, 1);
  const replay = await runner.run(current);
  const afterReplay = await snapshot(env);
  const decided = await db.legacyImportIssue.findFirstOrThrow({ where: { ...where, id: orphan.id } });
  const audit = await db.auditLog.count({ where: { ...where, entity_id: orphan.id, action: "legacy_import.issue.decided" } });
  return { elapsedMs: Math.round(performance.now() - started), beforeFailure, failed, historyAfterFailure, committedAfterResume,
    firstTable, finished, replay, beforeReprocess, afterReprocess, afterReplay, orphanOriginal, orphanAfter: await original(), decided, audit };
}

async function measure(env: Environment, run: Awaited<ReturnType<typeof exercise>>) {
  const { db, where, vehicleWork, prerequisite } = env;
  const batchId = run.finished.id;
  const sourceTables = sources.map(({ table }) => table);
  const history = await db.historicalRecord.findMany({ where: {
    ...where, source_system: sourceSystem, source_table: { in: sourceTables }, import_batch_id: { in: [batchId, prerequisite.id] },
  } });
  const issues = await db.legacyImportIssue.findMany({ where: { ...where, import_batch_id: batchId } });
  const maps = await db.legacyRecordMap.findMany({ where: {
    ...where, source_system: sourceSystem, source_table: { in: sourceTables }, import_batch_id: { in: [batchId, prerequisite.id] },
  } });

  const partitions = sources.flatMap(({ table, key, rows }) => {
    const sourceGroups = table === "atendimento" ? [
      { state: "open", sourceKeys: ["1"] }, { state: "completed", sourceKeys: ["2"] }, { state: "date_impossible", sourceKeys: ["3"] },
    ] : [{ state: "source", sourceKeys: rows.map((row) => String(row[key])) }];
    const allKeys = rows.map((row) => String(row[key]));
    assert.deepEqual(sourceGroups.flatMap(({ sourceKeys }) => sourceKeys).sort(), allKeys.sort());
    return sourceGroups.map(({ state, sourceKeys }, index) => {
      const archived = history.filter((row) => row.source_table === table &&
        (sourceKeys.includes(row.source_key) || (index === 0 && !allKeys.includes(row.source_key))));
      const heldKeys = archived.filter((row) => issues.some((issue) => issue.source_table === table &&
        issue.source_key_ref === legacyIssueKeyRef(sourceSystem, table, row.source_key) &&
        issue.state !== "resolved" && issue.severity !== "info")).map((row) => row.source_key);
      const preservedKeys = archived.map((row) => row.source_key).filter((key) => !heldKeys.includes(key));
      const liveKeys = new Set(maps.filter((map) => map.source_table === table && sourceKeys.includes(map.source_key)).map((map) => map.source_key));
      return { sourceKeys, preservedKeys, heldKeys, counts: { organizationRef, table, state, read: sourceKeys.length,
        preserved: preservedKeys.length, held: heldKeys.length, structureOnly: 0,
        unexpected: archived.filter((row) => !sourceKeys.includes(row.source_key)).length, live: liveKeys.size } };
    });
  });
  const tables = sources.map(({ table }) => {
    const rows = partitions.filter(({ counts }) => counts.table === table);
    return { sourceTable: table, sourceKeys: rows.flatMap((row) => row.sourceKeys),
      preservedKeys: rows.flatMap((row) => row.preservedKeys), heldKeys: rows.flatMap((row) => row.heldKeys), structureOnlyKeys: [] };
  });
  const reconciliationInput = { batchId, tables, money: [], fiscal: [], media: [], parity: [] };
  const reconciliation = reconcileLegacySnapshot(reconciliationInput);

  const original = history.find(({ source_table, source_key }) => source_table === "atendimento" && source_key === "1");
  const targetMap = maps.find(({ source_table, source_key, target_model }) => source_table === "atendimento" && source_key === "1" && target_model === "WorkOrder");
  const target = targetMap && await db.workOrder.findFirst({ where: { ...where, id: targetMap.target_id } });
  const historicalMap = original && await db.legacyRecordMap.findFirst({ where: {
    ...where, source_system: sourceSystem, source_table: "atendimento.at_id", source_key: "1", target_id: original.id,
  } });
  const sampleChains = original && targetMap && target && historicalMap && original.integrity_sha256 ? [{
    originalRef: digest(["snapshot", identity.sourceSnapshot, original.integrity_sha256]),
    mapRef: digest(["map", targetMap.id]), targetRef: digest(["target", target.id]), historyRef: digest(["history", original.id]),
  }] : [];
  const projectedVehicle = await db.workOrder.findFirstOrThrow({ where: { ...where, id: vehicleWork.id }, select: {
    removal_reason: true, service_city: true, destination_city: true, service_state: true, destination_state: true,
  } });
  const authorization = maps.find((map) => map.source_table === "veiculos_autorizados" && map.source_key === "2" && map.target_model === "ProviderVehicle");
  const authorizedVehicle = authorization && await db.providerVehicle.findFirst({ where: { ...where, id: authorization.target_id } });
  const blockerCodes = [
    ...reconciliation.blockers.map(({ code }) => code),
    ...(partitions.some(({ counts }) => counts.state === "completed" && counts.live > 0) ? ["M09_COMPLETED_LIVE_TARGET"] : []),
    ...(sampleChains.length === 0 ? ["M09_SAMPLE_CHAIN_MISSING"] : []),
  ].sort();
  const issueCodes = [...new Set(issues.map((issue) => issue.issue_code))].sort();
  const counts = partitions.map((partition) => partition.counts);
  const outcomeSha256 = digest([counts, issueCodes, blockerCodes, reconciliation.counts,
    tables.map(({ sourceTable, sourceKeys, preservedKeys, heldKeys }) =>
      [sourceTable, sourceKeys, preservedKeys.sort(), heldKeys.sort()]),
    maps.map(({ source_table, source_key, target_model }) => JSON.stringify([source_table, source_key, target_model])).sort()]);
  const receipt = {
    version: "m09_rehearsal@1", executionRef: digest(["execution", env.tenantId, batchId]), batchRef: digest(["batch", batchId]),
    snapshotSha256: identity.sourceSnapshot, scopeSha256: digest(identity.scope), extractorVersion: identity.extractorVersion,
    transformerVersion: identity.transformerVersion, dictionaryVersion: run.finished.dictionary_version,
    mappingVersion: identity.sourceOrganizationMapVersion, elapsedMs: run.elapsedMs, outcomeSha256,
    status: blockerCodes.length === 0 ? "ready" : "blocked", partitions: counts, issueCodes, blockerCodes, sampleChains,
  };
  return { receipt, reconciliation, reconciliationInput, projectedVehicle, authorizedVehicle, target, history, issues };
}

async function cleanup(db: PrismaClient, tenantId: string) {
  const where = { tenant_id: tenantId };
  await db.auditLog.deleteMany({ where });
  await db.legacyImportIssue.deleteMany({ where });
  await db.legacyRecordMap.deleteMany({ where });
  await db.historicalRecord.deleteMany({ where });
  await db.legacyImportBatch.deleteMany({ where });
  await db.workOrder.deleteMany({ where });
  await db.authorityCredential.deleteMany({ where });
  await db.authorityUnitYard.deleteMany({ where });
  await db.authorityUnit.deleteMany({ where });
  await db.towDriver.deleteMany({ where });
  await db.providerVehicle.deleteMany({ where });
  await db.supplier.deleteMany({ where });
  await db.party.deleteMany({ where });
  await db.yard.deleteMany({ where });
  await db.$executeRaw`DELETE FROM legacy_import_tenant_branch_bindings WHERE tenant_id = ${tenantId}::uuid`;
  await db.branch.deleteMany({ where });
  await db.user.deleteMany({ where });
  await db.tenant.delete({ where: { id: tenantId } });
}

test("B-LEG-M09-07b · dois ambientes descartáveis no PostgreSQL", async (t) => {
  const connection = process.env.DATABASE_URL;
  assert.ok(connection, "O job backend-postgres fornece a conexão descartável");
  const db = createPrismaClient(connection);
  const tenants: string[] = [];
  t.after(async () => {
    try {
      await Promise.all(tenants.map((tenantId) => cleanup(db, tenantId)));
    } finally {
      await db.$disconnect();
    }
  });
  const newTenant = async () => {
    const { id } = await db.tenant.create({ data: { name: "Ensaio M09 sintético", slug: `m09-rehearsal-${randomUUID()}` } });
    tenants.push(id);
    return prepare(db, id);
  };
  const clean = await newTenant();
  const interrupted = await newTenant();
  const first = await exercise(clean, false);
  const firstBeforeSecond = await clean.issueRepository.list(clean.tenantId, { batchId: first.finished.id });
  const second = await exercise(interrupted, true);
  const a = await measure(clean, first);
  const b = await measure(interrupted, second);
  for (const { receipt } of [a, b]) t.diagnostic(JSON.stringify(receipt));

  await t.test("ensaio descartável 1 percorre o runner e fecha M09", async () => {
    assert.equal(a.target?.status, "open");
    const archivedTest = await db.historicalRecord.findFirstOrThrow({ where: { ...clean.where, source_table: "teste", import_batch_id: first.finished.id } });
    assert.equal(archivedTest.record_class, "test");
    assert.equal(a.receipt.issueCodes.includes("TEST_ROW"), true);
    assert.equal(a.receipt.issueCodes.includes("DATE_IMPOSSIBLE"), true);
    assert.equal(a.history.length, 13);
    assert.deepEqual(a.projectedVehicle, {
      removal_reason: "Remoção sintética", service_city: "Origem", destination_city: "Destino", service_state: "SP", destination_state: "PR",
    });
    assert.equal(a.authorizedVehicle?.authorized_until?.toISOString(), "2026-02-01T00:00:00.000Z");
    assert.deepEqual(a.receipt.blockerCodes, []);
    assert.equal(a.receipt.status, "ready");
  });

  await t.test("ensaio descartável 2 é consistente com o primeiro", () => {
    assert.notEqual(clean.tenantId, interrupted.tenantId);
    assert.notEqual(a.receipt.executionRef, b.receipt.executionRef);
    assert.notEqual(a.receipt.batchRef, b.receipt.batchRef);
    for (const run of [first, second]) {
      assert.deepEqual({ sourceSnapshot: run.finished.source_snapshot, scope: run.finished.scope,
        extractorVersion: run.finished.extractor_version, transformerVersion: run.finished.transformer_version,
        dictionaryVersion: run.finished.dictionary_version, sourceOrganizationMapVersion: run.finished.source_organization_map_version,
      }, identity);
    }
    assert.deepEqual(b.receipt.partitions, a.receipt.partitions);
    assert.deepEqual(b.receipt.blockerCodes, a.receipt.blockerCodes);
    assert.equal(b.receipt.outcomeSha256, a.receipt.outcomeSha256);
  });

  await t.test("replay do lote não duplica nenhum destino", () => {
    for (const run of [first, second]) {
      assert.equal(run.replay.id, run.finished.id);
      assert.equal(run.replay.state, "done");
      assert.deepEqual(run.afterReplay, run.afterReprocess);
    }
  });

  await t.test("falha após tabela e retomada pelo checkpoint converge", () => {
    assert.ok(second.beforeFailure);
    assert.equal(second.failed?.state, "failed");
    assert.deepEqual(second.failed?.checkpoint, second.beforeFailure.checkpoint);
    assert.deepEqual(second.beforeFailure.checkpoint, { nextTableIndex: 1, lastTable: second.firstTable });
    for (const field of ["rows_read", "rows_written", "rows_held", "rows_skipped_structure_only"] as const) {
      assert.equal(second.failed?.[field], second.beforeFailure[field]);
    }
    assert.equal(second.historyAfterFailure, 1);
    assert.deepEqual(second.committedAfterResume, interrupted.input.tables.slice(1).map(({ name }) => name));
    assert.deepEqual(second.afterReprocess, first.afterReprocess);
    assert.equal(b.receipt.outcomeSha256, a.receipt.outcomeSha256);
  });

  await t.test("espera preserva e reprocessa uma vez", () => {
    for (const run of [first, second]) {
      assert.equal(run.afterReprocess.vehicles, run.beforeReprocess.vehicles + 1);
      assert.deepEqual(run.orphanAfter, run.orphanOriginal);
      assert.equal(run.decided.state, "resolved");
      assert.equal(run.decided.resolution_note, "De-para do prestador confirmado");
      assert.equal(run.audit, 1);
    }
  });

  await t.test("reprocessamento preserva o resultado e as pendências do outro ambiente", async () => {
    const firstAfterSecond = await clean.issueRepository.list(clean.tenantId, { batchId: first.finished.id });
    const secondIssues = await interrupted.issueRepository.list(interrupted.tenantId, { batchId: second.finished.id });
    assert.ok(firstBeforeSecond.length > 0);
    assert.deepEqual(firstAfterSecond, firstBeforeSecond);
    assert.deepEqual(await snapshot(clean), first.afterReplay);
    assert.ok(secondIssues.length > 0);
    assert.ok(secondIssues.every(({ tenant_id, import_batch_id }) =>
      tenant_id === interrupted.tenantId && import_batch_id === second.finished.id));
  });

  await t.test("reconciliação fecha tabela estado e organização", () => {
    assert.equal(first.afterReprocess.financialItems, 0);
    assert.equal(second.afterReprocess.financialItems, 0);
    for (const { receipt, reconciliation, reconciliationInput } of [a, b]) {
      assert.equal(reconciliation.status, "ready");
      assert.equal(reconciliation.counts.closedTables, 8);
      assert.equal(reconciliation.money.unexplainedDifferenceCents, "0");
      for (const row of receipt.partitions) {
        assert.equal(row.read, row.preserved + row.held + row.structureOnly);
        assert.equal(row.unexpected, 0);
      }
      const tables = reconciliationInput.tables.map((table, index) => index === 0 ?
        { ...table, preservedKeys: [...table.preservedKeys.slice(1), "unexpected-synthetic-key"] } : table);
      const mismatch = reconcileLegacySnapshot({ ...reconciliationInput, tables });
      assert.equal(mismatch.status, "blocked");
      assert.equal(mismatch.counts.missingKeys, 1);
      assert.equal(mismatch.counts.unexpectedKeys, 1);
    }
  });

  await t.test("amostra fecha original mapa ERP histórico", () => {
    for (const { receipt } of [a, b]) {
      assert.equal(receipt.sampleChains.length, 1);
      assert.deepEqual(Object.keys(receipt.sampleChains[0]!), ["originalRef", "mapRef", "targetRef", "historyRef"]);
      for (const ref of Object.values(receipt.sampleChains[0]!)) assert.match(ref, /^[a-f0-9]{64}$/);
      assert.deepEqual(Object.keys(receipt), ["version", "executionRef", "batchRef", "snapshotSha256", "scopeSha256", "extractorVersion",
        "transformerVersion", "dictionaryVersion", "mappingVersion", "elapsedMs", "outcomeSha256", "status", "partitions", "issueCodes", "blockerCodes", "sampleChains"]);
      assert.doesNotMatch(JSON.stringify(receipt), /Agente sintético|ABC1234|DEF5678|example\.invalid|LEG-CHM-/);
    }

    const expected: M09CutoverReadinessInput["identity"] = {
      organizationRef, snapshotSha256: identity.sourceSnapshot, scopeSha256: a.receipt.scopeSha256,
      approvedHead: process.env.GITHUB_SHA ?? digest("synthetic-m09-head"),
      extractorVersion: identity.extractorVersion, transformerVersion: identity.transformerVersion,
      dictionaryVersion: identity.dictionaryVersion, mappingVersion: identity.sourceOrganizationMapVersion,
    };
    const readiness: M09CutoverReadinessInput = {
      identity: expected, traceability: [], evidence: [], reconciliation: a.reconciliation, sampleChains: [], pending: [],
      rehearsals: [a.receipt, b.receipt].map((receipt, index) => ({
        executionRef: receipt.executionRef, batchId: [first.finished.id, second.finished.id][index]!,
        identity: { ...expected, dictionaryVersion: receipt.dictionaryVersion },
        outcomeSha256: receipt.outcomeSha256, partitions: receipt.partitions,
      })),
    };
    assert.ok(evaluateM09CutoverReadiness(readiness).blockerCodes.includes("sample_chains_invalid"));
  });
});
