import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after, before } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { toLegacyArchiveRecordDto } from "../src/modules/legacy-archive/legacy-archive.dto.js";
import { LegacyImportBatchRunner } from "../src/modules/legacy-import/import-batch.runner.js";
import { compileLegacyColumnPlan } from "../src/modules/legacy-import/legacy-column-plan.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import type { M05ArchiveInput } from "../src/modules/legacy-import/importers/m05.import.js";
import { LEGACY_M05_KEY_COLUMNS, LEGACY_M05_TABLES } from "../src/modules/legacy-import/importers/m05.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
assert.ok(connectionString, "B-LEG-M05-05 -db exige DATABASE_URL em Postgres próprio ou no CI");
{
  let admin: PrismaClient;
  let role: EphemeralRole;
  let tenantA: string;
  let tenantB: string;
  let batchId: string;
  const sourceSystem = `m05-synthetic-${randomUUID()}`;

  before(async () => {
    admin = createPrismaClient(connectionString);
    const slugA = `d0505a-${randomUUID().slice(0, 12)}`;
    const slugB = `d0505b-${randomUUID().slice(0, 12)}`;
    tenantA = (await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id", slugA,
    ))[0]!.id;
    tenantB = (await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id", slugB,
    ))[0]!.id;
    batchId = (await admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO legacy_import_batches (tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
       VALUES ($1::uuid, 'synthetic', '1', '1', '1', 'people') RETURNING id`, tenantA,
    ))[0]!.id;
    role = await createEphemeralRole(admin, connectionString);
  });

  after(async () => {
    if (!admin) return;
    await admin.legacyImportIssue.deleteMany({ where: { tenant_id: { in: [tenantA, tenantB] } } });
    await admin.legacyRecordMap.deleteMany({ where: { tenant_id: { in: [tenantA, tenantB] } } });
    await admin.historicalRecord.deleteMany({ where: { tenant_id: { in: [tenantA, tenantB] } } });
    await admin.legacyImportBatch.deleteMany({ where: { tenant_id: { in: [tenantA, tenantB] } } });
    await admin.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await role?.drop();
    await admin.$disconnect();
  });

  const row = (table: typeof LEGACY_M05_TABLES[number], key: string, extra: Record<string, unknown> = {}) => ({
    ...Object.fromEntries([
      ...LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].payloadFields,
      ...LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].redactedFields,
    ].map((field) => [field, null])),
    [LEGACY_M05_KEY_COLUMNS[table]]: key,
    ...extra,
  });
  const inventory = () => LEGACY_M05_TABLES.flatMap((table) => [
    ...LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].payloadFields,
    ...LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].redactedFields,
  ].map((column) => ({ itemId: `${table}.${column}`, description: "historico → HistoricalRecord", usage: "" })));
  const input = (): M05ArchiveInput => ({
    sourceSystem, importBatchId: batchId, inventory: inventory(), paidYardSourceKeys: ["1"],
    rows: {
      patios: [row("patios", "1", { pa_perc: "0", pa_s2p_id: "old-id" }), row("patios", "2", { pa_perc: "101" })],
      patio_split: [row("patio_split", "3", { ps_patio: "1", ps_nome_pessoa: "Teste", ps_perc: "40" })],
      itens_planilha_setor_split: [row("itens_planilha_setor_split", "4", { ips_patio: "1", ips_perc: "80" })],
      pessoas: [row("pessoas", "5", { pe_percentual: "25" })],
    },
  });
  const snapshot = async () => ({
    records: await admin.historicalRecord.count({ where: { tenant_id: tenantA } }),
    maps: await admin.legacyRecordMap.count({ where: { tenant_id: tenantA } }),
    issues: await admin.legacyImportIssue.count({ where: { tenant_id: tenantA } }),
    batch: await admin.legacyImportBatch.findUnique({ where: { id: batchId }, select: { rows_read: true, rows_written: true, rows_held: true } }),
  });

  test("T-01/T-04/T-05/T-06 -db: repositório grava acervo, mapas e sete esperas sob papel RLS", async () => {
    const flags = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=$1", role.roleName,
    );
    assert.deepEqual(flags, [{ rolsuper: false, rolbypassrls: false }]);
    const repository = new PrismaLegacyImportRepository(role.client as PrismaClient);
    const first = await repository.projectM05Archive(tenantA, input());
    assert.equal(first.archived, 5);
    assert.deepEqual(first.tables.filter((table) => table.sourceTable === "perc_rateio_contas" || table.sourceTable === "rateio_contas")
      .map((table) => [table.sourceTable, table.sourceKeys.length, table.structureOnlyKeys.length]),
      [["perc_rateio_contas", 0, 0], ["rateio_contas", 0, 0]]);
    const records = await admin.historicalRecord.findMany({ where: { tenant_id: tenantA, source_system: sourceSystem } });
    assert.equal(records.length, 5);
    assert.equal(await admin.legacyRecordMap.count({ where: { tenant_id: tenantA, source_system: sourceSystem } }), 5);
    const issues = await admin.legacyImportIssue.findMany({ where: { tenant_id: tenantA, import_batch_id: batchId } });
    assert.deepEqual(new Set(issues.map((issue) => issue.issue_code)), new Set([
      "M05_E01", "M05_E02", "M05_E03", "M05_E04", "M05_E05", "M05_E06", "M05_E07",
    ]));
    assert.equal(records.find((item) => item.source_table === "patio_split")?.record_class, "test");
    assert.equal(await admin.historicalRecord.count({ where: { tenant_id: tenantB } }), 0);
    const hidden = await withTenantRls(role.client as PrismaClient, tenantB, (tx) => tx.historicalRecord.count());
    assert.equal(hidden, 0);
    const beforeReplay = await snapshot();
    await repository.projectM05Archive(tenantA, input());
    assert.deepEqual(await snapshot(), beforeReplay);
  });

  test("T-04/T-06 -db: erro após a primeira linha reverte acervo, mapa, issue e contador", async () => {
    const repository = new PrismaLegacyImportRepository(role.client as PrismaClient);
    const beforeError = await snapshot();
    await assert.rejects(repository.projectM05Archive(tenantA, {
      ...input(), rows: { patios: [
        row("patios", "101", { pa_perc: "0", pa_s2p_id: "old-id" }),
        row("patios", "102", { pa_empresa: "unmapped" }),
      ] },
    }), /unmapped_empresa/);
    assert.deepEqual(await snapshot(), beforeError);
  });

  test("N1 -db: reprocesso com original mudado recusa source_record_changed e preserva o guardado", async () => {
    const repository = new PrismaLegacyImportRepository(role.client as PrismaClient);
    await repository.projectM05Archive(tenantA, input());
    const saved = await admin.historicalRecord.findUnique({ where: { tenant_id_source_table_source_key: { tenant_id: tenantA, source_table: "patios", source_key: "1" } } });
    assert.ok(saved);
    const base = input();
    const changed = {
      ...base,
      rows: {
        ...base.rows,
        patios: base.rows.patios!.map((item) => (
          String(item[LEGACY_M05_KEY_COLUMNS.patios]) === "1" ? { ...item, pa_descricao: "original mudado" } : item
        )),
      },
    };
    await assert.rejects(repository.projectM05Archive(tenantA, changed), /source_record_changed:patios:1/);
    const after = await admin.historicalRecord.findUnique({ where: { tenant_id_source_table_source_key: { tenant_id: tenantA, source_table: "patios", source_key: "1" } } });
    assert.equal(after!.integrity_sha256, saved!.integrity_sha256);
    assert.equal((after!.payload as Record<string, unknown>).pa_descricao, null);
  });

  test("T-46 E02 -db: só teste encerra, percentual inválido na mesma linha bloqueia", async () => {
    const runner = new LegacyImportBatchRunner(new PrismaLegacyImportRepository(role.client as PrismaClient));
    const columns = compileLegacyColumnPlan(
      readFileSync("docs/migracao-legado/inventario-esquema-m14.csv", "utf8")
        .trimEnd().split(/\r?\n/).slice(1).map((line) => {
          const fields = line.split(";");
          return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
        }),
    );
    // Manifesto M14 completo e vazio para isolar as ocorrências da projeção M05.
    const tables = [...new Set(columns.map(({ table }) => table))].map((name) => ({
      name, keyColumns: [columns.find(({ table }) => table === name)!.column], rows: [],
    }));
    const run = (sourceKey: string, percent: string) => runner.run({
      tenantId: tenantA, sourceSystem, sourceSnapshot: `m05-e02-${sourceKey}`,
      extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: "archive",
      columns, tables, manifest: Object.fromEntries(tables.map(({ name }) => [name, 0])),
      sourceOrganizationMapVersion: "synthetic-v1", sourceOrganizationMap: {},
      m05Projection: {
        inventory: inventory(),
        rows: { patio_split: [row("patio_split", sourceKey, { ps_nome_pessoa: "Teste", ps_perc: percent })] },
      },
    });
    const issuesFor = (id: string) => admin.legacyImportIssue.findMany({
      where: { tenant_id: tenantA, import_batch_id: id },
      select: { issue_code: true, severity: true, source_key_ref: true },
      orderBy: { issue_code: "asc" },
    });

    const closed = await run("46", "40");
    assert.equal(closed.state, "done");
    assert.deepEqual(await issuesFor(closed.id), [{
      issue_code: "M05_E02", severity: "info", source_key_ref: legacyIssueKeyRef(sourceSystem, "patio_split", "46"),
    }]);
    const saved = await admin.historicalRecord.findFirstOrThrow({
      where: { tenant_id: tenantA, import_batch_id: closed.id, source_table: "patio_split", source_key: "46" },
    });
    const dto = toLegacyArchiveRecordDto(saved);
    assert.equal(dto.recordClass, "test");
    assert.equal(dto.payload.ps_nome_pessoa, "Teste");
    assert.equal(dto.payload.ps_perc, "40");

    await assert.rejects(run("47", "101"), /legacy_import_blocking_issues_open/);
    const blocked = await admin.legacyImportBatch.findFirstOrThrow({
      where: { tenant_id: tenantA, source_snapshot: "m05-e02-47" },
    });
    assert.equal(blocked.state, "failed");
    const ref = legacyIssueKeyRef(sourceSystem, "patio_split", "47");
    assert.deepEqual(await issuesFor(blocked.id), [
      { issue_code: "M05_E02", severity: "info", source_key_ref: ref },
      { issue_code: "M05_E06", severity: "blocking", source_key_ref: ref },
    ]);
  });

  test("N3 -db: mapa operacional em outra organização não satisfaz o hasMap de A", async () => {
    const batchB = (await admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO legacy_import_batches (tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope)
       VALUES ($1::uuid, 'synthetic', '1', '1', '1', 'people') RETURNING id`, tenantB,
    ))[0]!.id;
    await admin.legacyRecordMap.create({
      data: {
        tenant_id: tenantB, source_system: sourceSystem, source_table: "patios", source_key: "99",
        source_key_normalized: "99", target_model: "Branch", target_id: randomUUID(),
        relation_type: "1:1", import_batch_id: batchB,
      },
    });
    const repository = new PrismaLegacyImportRepository(admin);
    await repository.projectM05Archive(tenantA, {
      ...input(), rows: { patios: [row("patios", "99", { pa_perc: "10" })] },
    });
    const ref = legacyIssueKeyRef(sourceSystem, "patios", "99");
    const e04 = await admin.legacyImportIssue.count({
      where: { tenant_id: tenantA, import_batch_id: batchId, source_table: "patios", source_key_ref: ref, issue_code: "M05_E04" },
    });
    assert.equal(e04, 1);
  });
}
