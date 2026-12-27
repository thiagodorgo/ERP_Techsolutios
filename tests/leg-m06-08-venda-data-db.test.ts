// B-LEG-M06-08 08d (E2.4) — a data VERDADEIRA da venda antiga no banco real: `auctioned_on` guarda o dia civil do
// leilão (nulo quando o antigo não informa), e o congelamento (`frozen_at`) cai no fim do dia do leilão no fuso do
// PÁTIO DE DESTINO quando há data (G1: pátio em America/Manaus, resolvido pelo de-para patios→Yard, mesma fonte do
// yardMap da carga), ou na virada, só como trava, quando não há — a trava da virada não depende do fuso do pátio.
// Nos dois casos a diária não corre.
// Molde: tests/leg-m06-08-legacy-sale-db.test.ts (mesma fixture de carga, papel sem superusuário e sem bypass de RLS).
import "./fixtures/legacy-m01/prisma-mode.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after, before, type TestContext } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { compileM01StatusMap, M01_STATUS_CSV_HEADER, parseM01Delimited } from "../src/modules/legacy-import/contracts/m01-load-contract.js";
import { normalizeLegacySourceKey } from "../src/modules/legacy-import/dictionaries/index.js";
import { applyLegacyM01Projection } from "../src/modules/legacy-import/importers/m01-projection.import.js";
import { applyLegacySaleTx } from "../src/modules/legacy-import/importers/m06-legacy-sale.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { cleanupIdentityFixture, createEphemeralRole, createOrgWithUser, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";

const statusMap = compileM01StatusMap(parseM01Delimited(
  readFileSync("docs/migracao-legado/m01/estados.csv", "utf8"), M01_STATUS_CSV_HEADER,
));
const cutoverDate = "2026-11-18";
let db: PrismaClient;
let role: EphemeralRole;

before(async () => {
  assert.ok(process.env.DATABASE_URL, "backend-postgres exige banco descartável");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  db = createPrismaClient(process.env.DATABASE_URL);
  role = await createEphemeralRole(db, process.env.DATABASE_URL);
  (globalThis as { prisma?: PrismaClient }).prisma = role.client;
});

after(async () => {
  await role?.drop();
  await db?.$disconnect();
});

async function fixture(t: TestContext, rows: Record<string, unknown>[] = [{}]) {
  const name = "vda-" + randomUUID();
  const email = name + "@example.invalid";
  const { tenantId, userId, roleId } = await createOrgWithUser(db, {
    name, slug: name, email, password: "Fixture-08d-123!", roleKey: "tenant_admin",
  });
  const where = { tenant_id: tenantId };
  t.after(async () => {
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
      for (const table of [
        "daily_accrual_runs", "legacy_billed_period_checks", "legacy_import_issues", "legacy_record_maps",
        "historical_records", "legacy_import_tenant_leases", "legacy_import_batches",
        "legacy_import_tenant_branch_bindings", "auction_attempts", "custody_events", "impound_processes",
        "yards", "branches", "jurisdiction_profiles",
      ]) {
        await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE tenant_id = $1::uuid`, tenantId);
      }
    });
    await cleanupIdentityFixture(db, [tenantId]);
  });
  await db.tenant.update({ where: { id: tenantId }, data: { modules: ["patios"] } });
  for (const key of ["impound:read", "impound:transition"]) {
    const permission = await ensurePermission(db, key);
    await db.rolePermission.create({ data: { role_id: roleId, permission_id: permission.id } });
  }
  await db.userAccessScope.create({ data: { ...where, user_id: userId, scope_type: "ORGANIZATION", created_by: userId, updated_by: userId } });
  const branch = await db.branch.create({ data: { ...where, name, code: "F1" } });
  // G1: pátio de destino em America/Manaus (UTC-4, sem DST) — o corte contábil da venda datada tem de seguir
  // este fuso (fim do dia 15/08/2025 = 2025-08-16T03:59:59.999Z), não o fixo da origem (02:59:59.999Z).
  const yard = await db.yard.create({ data: { ...where, name, branch_id: branch.id, address: "Rua de teste", timezone: "America/Manaus" } });
  const profile = await db.jurisdictionProfile.create({ data: { ...where, name, scope: "PUBLIC_AGREEMENT" } });
  const repo = new PrismaLegacyImportRepository(role.client);
  const { batch, lease } = await repo.createBatchAndAcquireLease(tenantId, {
    sourceSnapshot: name, extractorVersion: "v1", transformerVersion: "v1", dictionaryVersion: "v1", scope: "archive",
  });
  const archive = {
    ...where, source_system: "legacy-test", record_class: "historical", period_state: "open",
    branch_id: branch.id, import_batch_id: batch.id,
  };
  await db.historicalRecord.create({ data: {
    ...archive, source_table: "veiculos_adicional", source_key: "adicional",
    payload_schema_version: "veiculos_adicional@2", payload: { vea_id: "adicional", vea_id_veic: "0" },
  } });
  const yardLink = {
    ...where, source_system: archive.source_system, source_table: "patios", source_key: "P1",
    source_key_normalized: normalizeLegacySourceKey("P1"), target_model: "Yard",
    relation_type: "1:1", import_batch_id: batch.id, created_by: userId, updated_by: userId,
  };
  await db.legacyRecordMap.createMany({ data: [
    { ...yardLink, target_id: randomUUID(), created_at: new Date("2025-01-01T00:00:00Z") },
    { ...yardLink, target_id: yard.id, created_at: new Date("2025-01-02T00:00:00Z") },
  ] });
  const yardLinks = await repo.readLegacyYardBranchLinks(tenantId, archive.source_system);
  const yardMap = new Map([...yardLinks].map(([key, link]) => [key, link.yardId]));
  assert.equal(yardMap.get("P1"), yard.id);
  for (const [index, overrides] of rows.entries()) {
    await db.historicalRecord.create({ data: {
      ...archive, source_table: "veiculos", source_key: String(index + 1), payload_schema_version: "veiculos@2",
      payload: {
        ve_status: "8", ve_apagado: "N", ve_confirmado: "S", ve_empresa: "E1", ve_patio: "P1", ve_origem: "O1",
        ve_data_entrada: "2025-03-10", ve_hora_entrada: "14:05", ve_veic_placa: "ABC1D23", ...overrides,
      } as never,
    } });
  }
  const project = () => applyLegacyM01Projection(role.client, tenantId, {
    sourceSystem: archive.source_system, importBatchId: batch.id, actorUserId: userId, cutoverDate, statusMap,
    yardMap, branchMap: new Map([["E1", branch.id]]),
    originAuthorityMap: new Map([["O1", "Órgão de teste"]]), profileByYardMap: new Map([["P1", profile.id]]),
    excludedSignals: new Map([["3", []]]), testYardKeys: new Set(),
  }, lease, applyLegacySaleTx);
  const sale = () => db.auctionAttempt.findFirstOrThrow({ where });
  const process = () => db.impoundProcess.findFirstOrThrow({ where });
  return { where, tenantId, yardId: yard.id, project, sale, process };
}

async function financialSnapshot(where: { tenant_id: string }) {
  return {
    charges: await db.processCharge.count({ where }),
    settlements: await db.settlement.count({ where }),
    allocations: await db.settlementAllocation.count({ where }),
    notifications: await db.processNotification.count({ where }),
    outbox: await db.impoundOutboxEvent.count({ where }),
    edicts: await db.auctionEdict.count({ where }),
  };
}

test("datada com de-para órfão anterior ao válido: corte no pátio gravado (Manaus), sem diária", async (t) => {
  // Leilão em 15/08/2025 no pátio de Manaus (America/Manaus, UTC-4): a trava cai em 16/08 03:59:59.999Z
  // (= 23:59:59.999 do dia 15 no fuso do PÁTIO de destino — G1; o fuso fixo da origem daria 02:59:59.999Z).
  // O dia civil gravado continua 15/08 apesar da virada de dia do UTC.
  const fx = await fixture(t, [{ ve_leilao_data: "2025-08-15", ve_valor_pago: "125.55" }]);
  const before = await financialSnapshot(fx.where);
  assert.deepEqual(before, { charges: 0, settlements: 0, allocations: 0, notifications: 0, outbox: 0, edicts: 0 });
  await fx.project();
  const process = await fx.process();
  assert.equal(process.status, "AUCTION_CLOSED");
  assert.equal(process.yard_id, fx.yardId);
  assert.equal(process.frozen_at?.toISOString(), "2025-08-16T03:59:59.999Z");
  const sale = await fx.sale();
  assert.equal(sale.auctioned_on?.toISOString(), "2025-08-15T00:00:00.000Z");
  // Passada noturna depois da trava: a diária não corre.
  const { createDefaultChargeService } = await import("../src/modules/charging/charge.service.js");
  const charges = await createDefaultChargeService();
  assert.equal((await charges.accrueTenantScan(fx.tenantId, new Date("2026-11-19T12:00:00Z"))).processed, 0);
  assert.deepEqual(await financialSnapshot(fx.where), before);
});

test("sem data: trava da virada preservada e auctioned_on nulo — o dia da virada não é data de leilão", async (t) => {
  const fx = await fixture(t, [{ ve_valor_pago: "100.00" }]);
  await fx.project();
  const process = await fx.process();
  // Trava contábil da virada: instante da virada no fuso da ORIGEM — não depende do fuso do pátio (Manaus).
  assert.equal(process.frozen_at?.toISOString(), "2026-11-18T03:00:00.000Z");
  const sale = await fx.sale();
  assert.equal(sale.auctioned_on, null); // livro com a data da venda em branco
  const { createDefaultChargeService } = await import("../src/modules/charging/charge.service.js");
  const charges = await createDefaultChargeService();
  assert.equal((await charges.accrueTenantScan(fx.tenantId, new Date("2026-11-19T12:00:00Z"))).processed, 0);
  assert.deepEqual(await financialSnapshot(fx.where), { charges: 0, settlements: 0, allocations: 0, notifications: 0, outbox: 0, edicts: 0 });
});
