import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import type { M05ArchiveInput } from "../src/modules/legacy-import/importers/m05.import.js";
import { LEGACY_M05_KEY_COLUMNS, LEGACY_M05_TABLES } from "../src/modules/legacy-import/importers/m05.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  test("B-LEG-M05-05 -db exige DATABASE_URL", { skip: "Executado no backend-postgres do CI" });
} else {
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
    await admin.legacyImportIssue.deleteMany({ where: { tenant_id: tenantA } });
    await admin.legacyRecordMap.deleteMany({ where: { tenant_id: tenantA } });
    await admin.historicalRecord.deleteMany({ where: { tenant_id: tenantA } });
    await admin.legacyImportBatch.deleteMany({ where: { tenant_id: tenantA } });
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

  test("T-01/T-04/T-05/T-06 -db: repositório grava acervo, mapas e seis esperas sob papel RLS", async () => {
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
      "M05_E01", "M05_E02", "M05_E03", "M05_E04", "M05_E05", "M05_E06",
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
}
