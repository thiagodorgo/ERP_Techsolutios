import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { PrismaLegacyArchiveReadRepository } from "../src/modules/legacy-archive/legacy-archive-prisma.repository.js";
import { LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { m04CheckpointOf, prepareM04Archive, type M04SourceRow } from "../src/modules/legacy-import/importers/m04.import.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { PrismaLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation-prisma.repository.js";
import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";
import { LEGACY_RECONCILIATION_M04_VERSION } from "../src/modules/legacy-import/reconciliation.types.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL;
assert.ok(url, "O ensaio M04 exige DATABASE_URL no backend-postgres");
const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m04.csv", import.meta.url), "utf8")
  .trimEnd().split(/\r?\n/).slice(1).map((line) => {
    const [itemId, , origin, description, , usage] = line.split(";");
    return { itemId: itemId!, origin: origin!, description: description!, usage: usage! };
  });
const sources = [...new Set(inventory.map(({ itemId }) => itemId.split(".")[0]!))];
const rows: Record<string, M04SourceRow[]> = Object.fromEntries(sources.map((source) => [source, []]));
rows.atendimento_seguradora = [{ sourceKey: "seguro-ficticio", row: { at_valor_cliente: "valor ilegivel" } }];
rows.veiculos_custo = [{
  sourceKey: "custo-ficticio", row: { vc_id: "88", vc_id_veic: "99", vc_valor: "valor ilegivel", vc_apagado: "N" },
}];
rows.financeiras = [{ sourceKey: "instituicao-ficticia", row: { fn_id: "instituicao-ficticia", fn_nome: "Instituição de ensaio" } }];

test("T-41–T-48 e T-53/T-54 negativos: carga M04 fictícia, retenções e dois ensaios equivalentes", async (t) => {
  const admin = createPrismaClient(url);
  const role = await createEphemeralRole(admin, url).catch(async (error) => {
    await admin.$disconnect();
    throw error;
  });
  const tenantIds: string[] = [];
  t.after(async () => {
    const where = { tenant_id: { in: tenantIds } };
    try {
      await admin.auditLog.deleteMany({ where });
      await admin.legacyReconciliationResult.deleteMany({ where });
      await admin.legacyImportIssue.deleteMany({ where });
      await admin.legacyRecordMap.deleteMany({ where });
      await admin.historicalLink.deleteMany({ where });
      await admin.historicalRecord.deleteMany({ where });
      await admin.legacyImportBatch.deleteMany({ where });
      await admin.userAccessScope.deleteMany({ where });
      await admin.yard.deleteMany({ where });
      await admin.branch.deleteMany({ where });
      await admin.user.deleteMany({ where });
      await admin.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    } finally {
      try { await role.drop(); } finally { await admin.$disconnect(); }
    }
  });
  const reports = new PrismaLegacyReconciliationRepository(role.client);
  const prove = () => ({});
  const repository = new PrismaLegacyImportRepository(role.client, undefined, undefined, undefined, undefined, undefined, prove);

  async function run(interrupt: boolean) {
    const tenantId = randomUUID();
    const where = { tenant_id: tenantId };
    await admin.tenant.create({ data: { id: tenantId, name: "Ensaio M04", slug: "m04-ensaio-" + tenantId } });
    tenantIds.push(tenantId);
    const operator = await admin.user.create({ data: { ...where, name: "Operador de ensaio", email: randomUUID() + "@example.invalid" } });
    const actor: AuthenticatedActor = {
      tenantId, userId: operator.id, roles: ["platform_admin"], permissions: ["platform:legacy-import:run"], explicitPermissions: true,
    };
    const input = {
      tenantId, sourceSystem: "m04-ensaio-ficticio", sourceSnapshot: "fixture",
      extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: "finance",
      columns: [], tables: [], manifest: {},
      m04Projection: {
        inventory, rows, financialMoney: true, reconciliation: true,
        manifest: Object.fromEntries(sources.map((source) => [source, rows[source]!.length])),
      },
    } satisfies RunLegacyImportInput;
    const prepared = prepareM04Archive(tenantId, input.sourceSystem, input, input.m04Projection, prove);
    const batch = await repository.createBatch(tenantId, { ...input, m04Checkpoint: prepared.initial });
    const retained = () => admin.legacyImportIssue.findMany({
      where, orderBy: [{ source_table: "asc" }, { reason: "asc" }],
      select: { id: true, source_table: true, reason: true, state: true },
    });
    const archive = () => admin.historicalRecord.findMany({
      where, orderBy: { source_table: "asc" }, select: { id: true, source_table: true, integrity_sha256: true },
    });
    const effects = () => Promise.all([
      admin.financialTitle.count({ where }), admin.financialTitleLaunch.count({ where }),
      admin.financialEntry.count({ where }), admin.legacyRecordMap.findMany({ where, orderBy: { source_table: "asc" } }),
      archive(), retained(), reports.list(tenantId, batch.id), admin.historicalLink.count({ where }),
    ]);
    const runner = new LegacyImportBatchRunner(repository);
    assert.deepEqual(await effects(), [0, 0, 0, [], [], [], [], 0], "ensaio limpo");
    let prefix: Awaited<ReturnType<typeof effects>> | undefined;
    if (interrupt) {
      const client = role.client.$extends({
        query: { legacyImportBatch: { async update({ args, query }) {
          if (m04CheckpointOf(args.data.checkpoint)?.nextUnitIndex === 2 && args.data.state === "running") {
            prefix = await effects();
            return query({ ...args, data: { ...args.data, rows_read: -1n } });
          }
          return query(args);
        } } },
      });
      const failing = new PrismaLegacyImportRepository(client as unknown as PrismaClient,
        undefined, undefined, undefined, undefined, undefined, prove);
      await assert.rejects(new LegacyImportBatchRunner(failing).run({ ...input, existingBatchId: batch.id }, actor),
        /legacy_import_batches_counters_chk|violates check constraint/i);
      assert.ok(prefix);
      assert.equal(m04CheckpointOf((await repository.findBatch(tenantId, batch.id))?.checkpoint)?.nextUnitIndex, 1);
      assert.deepEqual(await effects(), prefix, "T-48: unidade interrompida não modifica nenhum destino ou espera");
    }
    const load = { ...input, existingBatchId: batch.id };
    await assert.rejects(runner.run(load, actor), /legacy_import_blocking_issues_open/);
    const result = await admin.legacyImportBatch.findFirstOrThrow({ where: { tenant_id: tenantId, id: batch.id } });
    const finished = await effects();
    assert.equal(result.state, "failed");
    assert.deepEqual([result.rows_read, result.rows_written, result.rows_held], [3n, 1n, 2n]);
    assert.deepEqual(finished.slice(0, 3), [0, 0, 0], "T-53/T-54: zero título, lançamento e entrada");
    assert.deepEqual(finished[5].map(({ source_table, state }) => [source_table, state]), [
      ["m04fin__atendimento_seguradora", "open"], ["m04fin__veiculos_custo", "open"],
    ]);
    assert.equal(finished[4].length, 3);
    assert.ok(finished[4].every(({ integrity_sha256 }) => /^[a-f\d]{64}$/.test(integrity_sha256 ?? "")));
    assert.equal(finished[6].length, 2);
    assert.ok(finished[6].every(({ status, report_version }) => status === "blocked" && report_version === LEGACY_RECONCILIATION_M04_VERSION));
    const parity = finished[6].find(({ dimension }) => dimension === "parity");
    assert.deepEqual((parity?.result as { data?: { retentions?: unknown } })?.data?.retentions,
      [{ reason: "valor_invalido", count: 2 }]);
    if (prefix) assert.ok(prefix[4].every(({ id }) => finished[4].some((row) => row.id === id)));
    await assert.rejects(runner.run(load, actor), /legacy_import_blocking_issues_open/);
    const replay = await admin.legacyImportBatch.findFirstOrThrow({ where: { tenant_id: tenantId, id: batch.id } });
    assert.equal(replay.id, result.id);
    assert.deepEqual(await effects(), finished, "T-47: replay usa os mesmos IDs, mapas, espera, acervo e relatório");
    const sourceSnapshot = "fixture-reapresentado";
    await assert.rejects(runner.run({ ...input, sourceSnapshot }, actor), /legacy_import_blocking_issues_open/);
    const anotherBatch = await admin.legacyImportBatch.findFirstOrThrow({
      where: { tenant_id: tenantId, source_snapshot: sourceSnapshot },
    });
    assert.notEqual(anotherBatch.id, result.id);
    assert.equal(anotherBatch.rows_held, result.rows_held);
    assert.deepEqual(await effects(), finished, "T-45/T-47: outro lote reaproveita as esperas e as revisões sem criar efeitos");
    const anotherReport = await reports.list(tenantId, anotherBatch.id);
    const reportContent = ({ dimension, integrity_sha256, result }: typeof anotherReport[number]) =>
      ({ dimension, integrity_sha256, result });
    assert.deepEqual(anotherReport.map(reportContent), finished[6].map(reportContent),
      "a espera registrada no primeiro lote também bloqueia o relatório da reapresentação");
    // G2: a espera de custo continua aberta no primeiro lote, mas só o seguro foi reapresentado.
    const subset = { ...rows, veiculos_custo: [] };
    await assert.rejects(runner.run({
      ...input, sourceSnapshot: "fixture-parcial",
      m04Projection: {
        ...input.m04Projection, rows: subset,
        manifest: { ...input.m04Projection.manifest, veiculos_custo: 0 },
      },
    }, actor), /legacy_import_blocking_issues_open/);
    const partial = await admin.legacyImportBatch.findFirstOrThrow({
      where: { tenant_id: tenantId, source_snapshot: "fixture-parcial" },
    });
    const partialParity = (await reports.list(tenantId, partial.id)).find(({ dimension }) => dimension === "parity");
    assert.deepEqual((partialParity?.result as { data?: { retentions?: unknown } })?.data?.retentions,
      [{ reason: "valor_invalido", count: 1 }], "G2: só a espera da origem reapresentada entra no relatório");
    assert.deepEqual(await retained(), finished[5]);

    return {
      tenantId, batchId: batch.id, userId: operator.id, archive: finished[4].map(({ id: _id, ...row }) => row),
      issues: finished[5].map(({ id: _id, ...row }) => row), counter: [result.rows_read, result.rows_written, result.rows_held],
      reports: finished[6].map(({ dimension, integrity_sha256, result }) => ({ dimension, integrity_sha256, result })),
    };
  }

  const a = await run(false);
  const b = await run(false);
  const resumed = await run(true);
  const view = ({ tenantId: _tenantId, batchId: _batchId, userId: _userId, ...rest }: typeof a) => rest;
  assert.deepEqual(view(b), view(a), "T-43/T-44/T-46: organizações novas repetem o resultado e o código de integridade");
  assert.deepEqual(view(resumed), view(a), "T-42: retomada equivale à execução contínua");
  assert.deepEqual(await reports.list(a.tenantId, b.batchId), [], "T-41: o relatório só pertence à organização do lote");

  await t.test("T-71h, recorte: a carga privada e a conciliação não alargam o acervo público de pátios", async () => {
    const tenantId = a.tenantId;
    const where = { tenant_id: tenantId };
    const branch = await admin.branch.create({ data: { ...where, name: "Filial de ensaio", code: "M04-G", kind: "FILIAL" } });
    const [yardA, yardB, yardActor] = await Promise.all([
      admin.yard.create({ data: { ...where, branch_id: branch.id, name: "Pátio A", address: "Endereço de ensaio" } }),
      admin.yard.create({ data: { ...where, branch_id: branch.id, name: "Pátio B", address: "Endereço de ensaio" } }),
      admin.user.create({ data: { ...where, name: "Operador de pátio", email: randomUUID() + "@example.invalid" } }),
    ]);
    await admin.userAccessScope.createMany({ data: [
      { ...where, user_id: a.userId, scope_type: "ORGANIZATION", created_by: a.userId, updated_by: a.userId },
      { ...where, user_id: yardActor.id, scope_type: "YARD", yard_id: yardA.id, created_by: a.userId, updated_by: a.userId },
    ] });
    const scopes = new RlsUserAccessScopeRepository(role.client);
    const archive = new LegacyArchiveService(new PrismaLegacyArchiveReadRepository(role.client),
      undefined, undefined, undefined, scopes);
    const readReport = new LegacyReconciliationService(reports, scopes);
    const permissions = ["legacy_archive:read", "legacy_archive:read_financial", "legacy_archive:read_yard", "legacy_archive:read_people",
      "legacy_archive:export", "legacy_import:read", "legacy_import:read_reconciliation"] as const;
    const yardUser: AuthenticatedActor = { tenantId, userId: yardActor.id, roles: ["finance"], permissions, explicitPermissions: true };
    const organization = { ...yardUser, userId: a.userId };
    const notFound = { statusCode: 404, reason: "not_found" };
    await assert.rejects(readReport.get(yardUser, a.batchId, LEGACY_RECONCILIATION_M04_VERSION), { statusCode: 404, reason: "reconciliation_not_found" });
    const read = await readReport.get(organization, a.batchId, LEGACY_RECONCILIATION_M04_VERSION);
    assert.equal(read.status, "blocked");
    const { dimensions } = await readReport.get({
      ...organization, permissions: permissions.filter((permission) => permission !== "legacy_archive:read_financial"),
    }, a.batchId, LEGACY_RECONCILIATION_M04_VERSION);
    assert.deepEqual(dimensions, {});

    for (const sourceTable of ["patios", "patio_split", "pessoas"] as const) {
      const createRecord = async (yardId: string) => {
        const record = await admin.historicalRecord.create({ data: {
          ...where, source_table: sourceTable, source_system: "m04-ensaio-ficticio", source_key: randomUUID(),
          record_class: "historical", period_state: "historical", payload_schema_version: sourceTable + "@1",
          import_batch_id: a.batchId, payload: {},
        } });
        await admin.historicalLink.create({ data: {
          ...where, import_batch_id: a.batchId, historical_record_id: record.id,
          target_entity_type: "Yard", target_entity_id: yardId, relation: "record_yard", match_confidence: "exact",
        } });
        return record.id;
      };
      const [aId, bId] = await Promise.all([createRecord(yardA.id), createRecord(yardB.id)]);
      const filters = { screen: sourceTable === "pessoas" ? "people" as const : "yard" as const, sourceTable, limit: 20 };
      const rows = await archive.list(yardUser, filters);
      assert.equal(rows.records.some(({ id }) => id === bId), false);
      assert.equal((await archive.list(organization, filters)).total, 2);
      await assert.rejects(archive.get(yardUser, bId, filters), notFound);
      await assert.rejects(archive.listAttachments(yardUser, bId, filters), notFound);
      if (sourceTable !== "pessoas") {
        assert.deepEqual(rows.records.map(({ id }) => id), [aId]);
        assert.equal((await archive.get(yardUser, aId, filters)).id, aId);
        assert.equal((await archive.summary(yardUser, { screen: "yard" })).sources.find(({ key }) => key === sourceTable)?.total, 1);
        await assert.rejects(archive.export(yardUser, filters), { statusCode: 403 });
      } else {
        // O positivo de pessoas por pátio depende do caminho de origem na F08.
        assert.equal((await archive.get(organization, aId, filters)).id, aId);
        assert.equal((await archive.get(organization, bId, filters)).id, bId);
      }
    }
  });
});
