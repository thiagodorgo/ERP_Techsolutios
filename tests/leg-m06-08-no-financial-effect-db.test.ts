import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import type { PrismaClient } from "@prisma/client";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { LEGACY_M06_TABLES, LEGACY_M06_KEY_COLUMNS, type LegacyM06Table } from "../src/modules/legacy-import/importers/m06.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL;
assert.ok(url, "Teste -db exige banco descartável");
let admin: PrismaClient;
let role: EphemeralRole;
let tenantId: string;
let batchId: string;
const sourceSystem = `m06-${randomUUID()}`;
const inventory = LEGACY_M06_TABLES.flatMap(table => LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].payloadFields.map(column => ({ itemId: `${table}.${column}`, description: "", usage: "" })));
const row = (table: LegacyM06Table, key: string) => ({ ...Object.fromEntries(LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].payloadFields.map(field => [field, null])), [LEGACY_M06_KEY_COLUMNS[table]]: key });
before(async () => {
  admin = createPrismaClient(url);
  tenantId = (await admin.$queryRawUnsafe<Array<{ id: string }>>("INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id", `m06-${randomUUID()}`))[0]!.id;
  batchId = (await admin.$queryRawUnsafe<Array<{ id: string }>>("INSERT INTO legacy_import_batches (tenant_id, source_snapshot, extractor_version, transformer_version, dictionary_version, scope) VALUES ($1::uuid, 'synthetic', '1', '1', '1', 'people') RETURNING id", tenantId))[0]!.id;
  role = await createEphemeralRole(admin, url);
});
after(async () => {
  if (!admin) return;
  await admin.legacyImportIssue.deleteMany({ where: { tenant_id: tenantId } });
  await admin.legacyRecordMap.deleteMany({ where: { tenant_id: tenantId } });
  await admin.historicalRecord.deleteMany({ where: { tenant_id: tenantId } });
  await admin.legacyImportBatch.deleteMany({ where: { tenant_id: tenantId } });
  await admin.tenant.deleteMany({ where: { id: tenantId } });
  await role?.drop();
  await admin.$disconnect();
});

test("T-guarda: importação não gera evento, lote, tentativa, suspensão, liquidação ou outbox", async () => {
  const repo = new PrismaLegacyImportRepository(role.client);
  const live = async () => Promise.all([
    admin.auctionEvent.count({ where: { tenant_id: tenantId } }),
    admin.auctionLot.count({ where: { tenant_id: tenantId } }),
    admin.auctionAttempt.count({ where: { tenant_id: tenantId } }),
    admin.impoundDailySuspension.count({ where: { tenant_id: tenantId } }),
    admin.settlement.count({ where: { tenant_id: tenantId } }),
    admin.auctionLotDispatchOutbox.count({ where: { tenant_id: tenantId } }),
    admin.impoundOutboxEvent.count({ where: { tenant_id: tenantId } }),
  ]);
  const before = await live();
  await repo.projectM06Archive(tenantId, { sourceSystem, importBatchId: batchId, inventory,
    rows: { leilao_nome: [{ ...row("leilao_nome", "1"), le_data: "2026-01-01" }] } });
  assert.equal(await admin.historicalRecord.count({ where: { tenant_id: tenantId } }), 1);
  assert.deepEqual(await live(), before);
});
