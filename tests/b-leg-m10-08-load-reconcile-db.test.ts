import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

import { loadLegacySnapshot } from "../scripts/legacy-import/load.mjs";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import {
  buildM10CutoverEvidence,
  type M10CutoverEvidenceInput,
} from "../src/modules/legacy-import/contracts/m10-cutover-contract.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { compileLegacyColumnPlan } from "../src/modules/legacy-import/legacy-column-plan.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { LegacyImportService } from "../src/modules/legacy-import/legacy-import.service.js";
import { PrismaLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation-prisma.repository.js";
import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { syntheticReconciliationSnapshot } from "./legacy-reconcile-test-support.js";

const url = process.env.DATABASE_URL;
const tableName = "status_veiculos";
const sourceRow = { sv_id: "1", sv_descricao: "Estado sintético", sv_empresa: "", sv_apagado: "" };

function archiveInput(tenantId: string): RunLegacyImportInput {
  const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m14.csv", import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(1).map((line) => {
      const [itemId, , , description, , usage] = line.split(";");
      return { itemId, description, usage };
    });
  const columns = compileLegacyColumnPlan(inventory);
  const tables = [...new Set(columns.map(({ table }) => table))].sort().map((name) => ({
    name,
    keyColumns: [name === tableName ? "sv_id" : columns.find(({ table }) => table === name)!.column],
    rows: name === tableName ? [sourceRow] : name === "bloqueios" ? [{ bl_id: "2", bl_descricao: "Bloqueio sintético" }] : [],
  }));
  return {
    tenantId,
    sourceSystem: "legacy-synthetic",
    sourceSnapshot: "m10-cutover-synthetic",
    extractorVersion: "extractor-v1",
    transformerVersion: "transformer-v1",
    dictionaryVersion: "dictionary-v1",
    scope: "archive",
    columns,
    tables,
    manifest: Object.fromEntries(tables.map(({ name, rows }) => [name, rows.length])),
    sourceOrganizationMapVersion: "synthetic-map-v1",
    sourceOrganizationMap: {},
  };
}

test("M10-08 08b DB: compõe carga e reconciliação M14", { skip: !url && "Executado no backend-postgres do CI" }, async (t) => {
  assert.ok(url);
  const admin = createPrismaClient(url);
  let role: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
  const seededTenants: string[] = [];
  t.after(async () => {
    try {
      for (const tenantId of seededTenants) {
        const where = { tenant_id: tenantId };
        await admin.legacyReconciliationResult.deleteMany({ where });
        await admin.legacyImportIssue.deleteMany({ where });
        await admin.legacyRecordMap.deleteMany({ where });
        await admin.historicalRecord.deleteMany({ where });
        await admin.legacyImportTenantLease.deleteMany({ where });
        await admin.legacyImportBatch.deleteMany({ where });
        await admin.tenant.delete({ where: { id: tenantId } });
      }
    } finally {
      try {
        await role?.drop();
      } finally {
        await admin.$disconnect();
      }
    }
  });
  role = await createEphemeralRole(admin, url);
  const client = role.client;
  const tenant = await admin.tenant.create({
    data: { name: "Ensaio sintético M10", slug: `m10-ensaio-${randomUUID()}` },
  });
  const tenantId = tenant.id;
  seededTenants.push(tenantId);
  const where = { tenant_id: tenantId };
  const posture = await client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
    SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
  `;
  assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
  const importRepository = new PrismaLegacyImportRepository(client);
  const service = new LegacyImportService(new LegacyImportBatchRunner(importRepository));
  const input = archiveInput(tenantId);
  const actor = { tenantId, userId: randomUUID(), roles: ["platform_admin"], permissions: ["platform:legacy-import:run"], explicitPermissions: true } as const;
  const read = () => withTenantRls(client, tenantId, async (tx) => ({
    records: await tx.historicalRecord.findMany({ where, orderBy: { id: "asc" } }),
    maps: await tx.legacyRecordMap.findMany({ where, orderBy: { id: "asc" } }),
  }));

  await t.test("T-B04: carga usa LegacyImportService, lote e LegacyRecordMap do M14", async () => {
    await assert.rejects(loadLegacySnapshot(service, { ...actor, permissions: [] }, input, undefined),
      { statusCode: 403, code: "platform_permission_required" });
    assert.equal(await withTenantRls(client, tenantId, (tx) => tx.legacyImportBatch.count({ where })), 0);
  });

  const faultingClient = client.$extends({
    query: {
      legacyImportBatch: {
        async update({ args, query }) {
          const checkpoint = args.data.checkpoint;
          if (checkpoint && typeof checkpoint === "object" && "lastTable" in checkpoint &&
              checkpoint.lastTable === tableName) {
            throw new Error("m10_fault_after_table_writes");
          }
          return query(args);
        },
      },
    },
  });
  // The extension changes query behavior for this test and retains the client's transaction API.
  const faultingRepository = new PrismaLegacyImportRepository(faultingClient as unknown as PrismaClient);
  const faultingService = new LegacyImportService(new LegacyImportBatchRunner(faultingRepository));
  await t.test("T-B06: erro antes do checkpoint reverte a tabela atual e mantém a anterior", async () => {
    await assert.rejects(loadLegacySnapshot(faultingService, actor, input, undefined), /m10_fault_after_table_writes/);
    const beforeResume = await read();
    assert.deepEqual(beforeResume.records.map(({ source_table }) => source_table), ["bloqueios"]);
    assert.ok(beforeResume.maps.length > 0);
    assert.ok(beforeResume.maps.every(({ target_id }) => target_id === beforeResume.records[0].id));
  });
  const failedBatch = await withTenantRls(client, tenantId, (tx) =>
    tx.legacyImportBatch.findFirstOrThrow({ where: { ...where, state: "failed" } }),
  );
  assert.equal(failedBatch.rows_read, 1n);
  assert.equal((failedBatch.checkpoint as { nextTableIndex: number }).nextTableIndex,
    input.tables.findIndex(({ name }) => name === tableName));

  const first = await loadLegacySnapshot(service, actor, { ...input, existingBatchId: failedBatch.id }, undefined);
  const saved = await read();

  await t.test("T-B04: lote autorizado grava o registro e seu mapa histórico", () => {
    assert.equal(first.state, "done");
    assert.equal(first.rows_read, 2n);
    assert.equal(saved.records.length, 2);
    const recordsById = new Map(saved.records.map((record) => [record.id, record]));
    assert.deepEqual([...recordsById.values()].map(({ source_table }) => source_table).sort(), ["bloqueios", tableName]);
    assert.ok(saved.maps.length > 0);
    for (const map of saved.maps) {
      assert.equal(map.import_batch_id, first.id);
      assert.equal(map.target_model, "HistoricalRecord");
      assert.ok(recordsById.has(map.target_id));
    }
    assert.equal(saved.records[0].tenant_id, tenantId);
    assert.equal(saved.records[0].import_batch_id, first.id);
  });

  await t.test("T-B05: replay do mesmo snapshot conserva o lote, IDs, contagens e hashes", async () => {
    const replay = await loadLegacySnapshot(service, actor, { ...input, existingBatchId: first.id }, undefined);
    assert.equal(replay.id, first.id);
    assert.equal(replay.rows_read, first.rows_read);
    assert.equal(replay.rows_written, first.rows_written);
    assert.deepEqual(await read(), saved);
  });

  await t.test("T-B07: lote de outra organização não é visível nem pode ser retomado no escopo de A", async () => {
    const tenantB = await admin.tenant.create({
      data: { name: "Ensaio sintético M10 B", slug: `m10-ensaio-${randomUUID()}` },
    });
    seededTenants.push(tenantB.id);
    const batchB = await loadLegacySnapshot(service, { ...actor, tenantId: tenantB.id }, archiveInput(tenantB.id), undefined);
    assert.equal(batchB.state, "done");

    const readB = () => withTenantRls(client, tenantB.id, async (tx) => ({
      batch: await tx.legacyImportBatch.findFirstOrThrow({ where: { tenant_id: tenantB.id, id: batchB.id } }),
      records: await tx.historicalRecord.findMany({ where: { tenant_id: tenantB.id }, orderBy: { id: "asc" } }),
      maps: await tx.legacyRecordMap.findMany({ where: { tenant_id: tenantB.id }, orderBy: { id: "asc" } }),
    }));
    const beforeB = await readB();
    assert.equal(beforeB.records.length, 2);
    assert.ok(beforeB.maps.length > 0);
    assert.equal((await importRepository.findBatch(tenantId, first.id))?.id, first.id);
    assert.equal(await importRepository.findBatch(tenantId, batchB.id), null);

    await assert.rejects(
      loadLegacySnapshot(service, actor, { ...input, existingBatchId: batchB.id }, undefined),
      /legacy_import_batch_not_found/,
    );
    assert.deepEqual(await read(), saved);
    assert.deepEqual(await readB(), beforeB);
  });

  await t.test("T-B08: contagens, centavos, fiscal e mídia usam a reconciliação M14 persistida", async () => {
    const snapshot = syntheticReconciliationSnapshot();
    snapshot.batchId = first.id;
    snapshot.tables = [{
      sourceTable: tableName,
      sourceKeys: [sourceRow.sv_id],
      preservedKeys: saved.records.filter(({ source_table }) => source_table === tableName).map(({ source_key }) => source_key),
      heldKeys: [],
      structureOnlyKeys: [],
    }];
    const repository = new PrismaLegacyReconciliationRepository(client);
    const report = await new LegacyReconciliationService(repository).generate(tenantId, null, snapshot);
    const rows = await repository.list(tenantId, first.id);
    assert.deepEqual(rows.map(({ dimension }) => dimension).sort(), ["counts", "fiscal", "media", "money", "parity"]);
    for (const row of rows) {
      assert.equal(row.report_version, report.version);
      assert.equal(row.integrity_sha256, report.integritySha256);
      assert.equal(row.status, "ready");
    }
    assert.equal(report.counts.closedTables, 1);
    assert.deepEqual(report.money.totals.paid, { sourceCents: "1000", targetCents: "1000", differenceCents: "0" });
    assert.equal(report.fiscal.differenceCount, 0);
    assert.equal(report.media.requiredMissing, 0);

    const sample: M10CutoverEvidenceInput = JSON.parse(
      readFileSync(new URL("./fixtures/legacy-m10/cutover-evidence-synthetic.json", import.meta.url), "utf8"),
    );
    const evidence = buildM10CutoverEvidence({
      ...sample,
      batchRef: `sha256:${createHash("sha256").update(first.id).digest("hex")}`,
      sourceSnapshotSha256: createHash("sha256").update(JSON.stringify(input.tables)).digest("hex"),
      legacyReconciliation: { version: report.version, status: report.status, integritySha256: report.integritySha256 },
    });
    assert.equal(evidence.ready, true);
    assert.equal(evidence.legacyReconciliation.integritySha256, report.integritySha256);
    assert.equal((await repository.list(tenantId, first.id)).length, 5);
  });
});
