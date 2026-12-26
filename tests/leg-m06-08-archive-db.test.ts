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

test("T-03: acervo, espera, mapa e replay sem efeito vivo", async () => {
  const flags = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=$1", role.roleName);
  assert.deepEqual(flags, [{ rolsuper: false, rolbypassrls: false }]);
  const repo = new PrismaLegacyImportRepository(role.client);
  const rows = {
    leilao_nome: Array.from({ length: 55 }, (_, i) => ({ ...row("leilao_nome", String(i + 1)), le_data: i === 0 ? "2026-02-30" : "2026-01-01" })),
    leilao_veiculos: Array.from({ length: 6 }, (_, i) => ({ ...row("leilao_veiculos", String(i + 1)), lv_id_veic: String(i + 1) })),
    leilao_classificacao: Array.from({ length: 5 }, (_, i) => row("leilao_classificacao", String(i + 1))),
    classificacao_veiculos: Array.from({ length: 5 }, (_, i) => row("classificacao_veiculos", String(i + 1))),
  };
  const input = { sourceSystem, importBatchId: batchId, inventory, rows, vehicleItems: [{ vei_id: "10", vei_id_veic: "1", vei_travado: "2020-01-02" }] };
  const counts = async () => Promise.all([
    admin.historicalRecord.count({ where: { tenant_id: tenantId } }), admin.legacyRecordMap.count({ where: { tenant_id: tenantId } }),
    admin.legacyImportIssue.count({ where: { tenant_id: tenantId } }), admin.auctionEvent.count({ where: { tenant_id: tenantId } }),
    admin.auctionLot.count({ where: { tenant_id: tenantId } }), admin.auctionAttempt.count({ where: { tenant_id: tenantId } }),
    admin.impoundDailySuspension.count({ where: { tenant_id: tenantId } }), admin.settlement.count({ where: { tenant_id: tenantId } }),
    admin.auctionLotDispatchOutbox.count({ where: { tenant_id: tenantId } }), admin.impoundOutboxEvent.count({ where: { tenant_id: tenantId } }),
  ]);
  const before = await counts();
  const first = await repo.projectM06Archive(tenantId, input);
  assert.equal(first.archived, 71);
  const saved = await counts();
  assert.equal(saved[0], 71); assert.equal(saved[1], 71); assert.ok(saved[2]! > 0);
  assert.deepEqual(saved.slice(3), before.slice(3));
  const map = await admin.legacyRecordMap.findFirstOrThrow({ where: { tenant_id: tenantId, source_system: sourceSystem, source_table: "leilao_nome", source_key: "1" } });
  const record = await admin.historicalRecord.findFirstOrThrow({ where: { id: map.target_id, tenant_id: tenantId } });
  assert.equal((record.payload as { le_data: string }).le_data, "2026-02-30");
  const lotMap = await admin.legacyRecordMap.findFirstOrThrow({ where: { tenant_id: tenantId, source_system: sourceSystem, source_table: "leilao_veiculos", source_key: "1" } });
  assert.equal(lotMap.target_model, "HistoricalRecord");
  const lotRecord = await admin.historicalRecord.findFirstOrThrow({ where: { id: lotMap.target_id, tenant_id: tenantId } });
  assert.deepEqual((lotRecord.payload as { veiculos_itens: unknown }).veiculos_itens, [{ vei_id: "10", vei_travado: "2020-01-02" }]);
  assert.equal(saved[6], before[6]);
  assert.equal((await repo.projectM06Archive(tenantId, input)).archived, 0);
  assert.deepEqual(await counts(), saved);
  await assert.rejects(repo.projectM06Archive(tenantId, { ...input, sourceOrganizationMap: { foreign: randomUUID() } }), /legacy_import_branch_outside_tenant/);
  assert.deepEqual(await counts(), saved);
  await assert.rejects(repo.projectM06Archive(tenantId, { ...input, rows: { leilao_nome: [{ ...rows.leilao_nome[0], le_data: "2026-01-01" }] } }), /source_record_changed/);
  assert.deepEqual(await counts(), saved);
  await assert.rejects(repo.projectM06Archive(tenantId, { ...input, rows: { leilao_nome: [{ ...rows.leilao_nome[0], coluna_inesperada: "x" }] } }), /legacy_row_unexpected_columns/);
  assert.deepEqual(await counts(), saved);
});
