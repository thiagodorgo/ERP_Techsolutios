import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { LEGACY_M06_TABLES } from "../src/modules/legacy-import/importers/m06.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL;
assert.ok(url, "Teste -db exige banco descartável");

test("M06 grava evento DRAFT com mapa e replay preserva o id", async () => {
  const admin = createPrismaClient(url);
  const role = await createEphemeralRole(admin, url);
  const tenantId = (await admin.$queryRawUnsafe<Array<{ id: string }>>("INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id", `m06-${randomUUID()}`))[0]!.id;
  const branchId = (await admin.$queryRawUnsafe<Array<{ id: string }>>("INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial', $2) RETURNING id", tenantId, randomUUID()))[0]!.id;
  const otherTenantId = (await admin.$queryRawUnsafe<Array<{ id: string }>>("INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id", `m06-other-${randomUUID()}`))[0]!.id;
  const otherBranchId = (await admin.$queryRawUnsafe<Array<{ id: string }>>("INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial', $2) RETURNING id", otherTenantId, randomUUID()))[0]!.id;
  const batchId = (await admin.$queryRawUnsafe<Array<{ id: string }>>("INSERT INTO legacy_import_batches (tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope) VALUES ($1::uuid, 'synthetic', '1', '1', '1', 'people') RETURNING id", tenantId))[0]!.id;
  const actor = randomUUID();
  const sourceSystem = `m06-${randomUUID()}`;
  const inventory = LEGACY_M06_TABLES.flatMap(table => LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].payloadFields.map(column => ({ itemId: `${table}.${column}`, description: "", usage: "" })));
  const row = (id: string, date: string | null) => ({ ...Object.fromEntries(LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.leilao_nome.payloadFields.map(field => [field, null])), le_id: id, le_empresa: "1", le_nome: "Leilão", le_data: date, le_apagado: "N" });
  const input = { sourceSystem, importBatchId: batchId, actorUserId: actor, inventory, sourceOrganizationMap: { "1": branchId }, rows: { leilao_nome: [...Array.from({ length: 55 }, (_, i) => row(String(i + 1), "2026-01-02")), row("56", null), { ...row("57", "2026-01-02"), le_apagado: "S" }] } };
  try {
    const flags = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=$1", role.roleName);
    assert.deepEqual(flags, [{ rolsuper: false, rolbypassrls: false }]);
    const repo = new PrismaLegacyImportRepository(role.client);
    await assert.rejects(repo.projectM06Archive(tenantId, { ...input, sourceOrganizationMap: { "1": otherBranchId } }), /legacy_import_branch_outside_tenant/);
    assert.equal(await admin.auctionEvent.count({ where: { tenant_id: tenantId } }), 0);
    await repo.projectM06Archive(tenantId, input);
    const map = await admin.legacyRecordMap.findFirstOrThrow({ where: { tenant_id: tenantId, source_system: sourceSystem, source_table: "leilao_nome", source_key: "1", target_model: "AuctionEvent" } });
    const event = await admin.auctionEvent.findFirstOrThrow({ where: { tenant_id: tenantId, id: map.target_id } });
    assert.equal(event.status, "DRAFT");
    assert.equal(event.branch_id, branchId);
    assert.equal(event.created_by, actor);
    assert.equal(event.updated_by, actor);
    assert.equal(await admin.legacyImportIssue.count({ where: { tenant_id: tenantId, issue_code: "AUC_EVENT_SEM_DATA" } }), 1);
    await repo.projectM06Archive(tenantId, input);
    assert.equal(await admin.auctionEvent.count({ where: { tenant_id: tenantId } }), 55);
    assert.equal(await admin.legacyRecordMap.count({ where: { tenant_id: tenantId, source_system: sourceSystem, source_table: "leilao_nome", source_key: "57", target_model: "AuctionEvent" } }), 0);
    assert.equal(await admin.legacyRecordMap.count({ where: { tenant_id: tenantId, source_system: sourceSystem, source_table: "leilao_nome", source_key: "57", target_model: "HistoricalRecord" } }), 1);
    assert.equal((await admin.legacyRecordMap.findFirstOrThrow({ where: { tenant_id: tenantId, source_system: sourceSystem, source_table: "leilao_nome", source_key: "1", target_model: "AuctionEvent" } })).target_id, event.id);
    assert.equal(await admin.auctionLot.count({ where: { tenant_id: tenantId } }), 0);
    assert.equal(await admin.auctionAttempt.count({ where: { tenant_id: tenantId } }), 0);
  } finally {
    await admin.legacyImportIssue.deleteMany({ where: { tenant_id: tenantId } });
    await admin.legacyRecordMap.deleteMany({ where: { tenant_id: tenantId } });
    await admin.historicalRecord.deleteMany({ where: { tenant_id: tenantId } });
    await admin.auctionEvent.deleteMany({ where: { tenant_id: tenantId } });
    await admin.legacyImportBatch.deleteMany({ where: { tenant_id: tenantId } });
    await admin.branch.deleteMany({ where: { tenant_id: tenantId } });
    await admin.branch.deleteMany({ where: { tenant_id: otherTenantId } });
    await admin.tenant.deleteMany({ where: { id: otherTenantId } });
    await admin.tenant.deleteMany({ where: { id: tenantId } });
    await role.drop();
    await admin.$disconnect();
  }
});
