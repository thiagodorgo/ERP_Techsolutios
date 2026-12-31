import { seedDbConfirmedWinner } from "./helpers/auction-confirmed-winner.js";
import "./fixtures/legacy-m01/prisma-mode.js";
import "dotenv/config";

import assert from "node:assert/strict";
import { seedAuctionReleaseTermData } from "./helpers/auction-release-term-fixture.js";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after, before, type TestContext } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { compileM01StatusMap, M01_STATUS_CSV_HEADER, parseM01Delimited } from "../src/modules/legacy-import/contracts/m01-load-contract.js";
import { applyLegacyM01Projection } from "../src/modules/legacy-import/importers/m01-projection.import.js";
import { applyLegacySaleTx } from "../src/modules/legacy-import/importers/m06-legacy-sale.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import type { ProjectLegacyM01ProcessesInput } from "../src/modules/legacy-import/legacy-import.types.js";
import { cleanupIdentityFixture, createEphemeralRole, createOrgWithUser, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { readChain } from "./helpers/grv-custodia-fixture.js";

const statusMap = compileM01StatusMap(parseM01Delimited(
  readFileSync("docs/migracao-legado/m01/estados.csv", "utf8"), M01_STATUS_CSV_HEADER,
));
const cutoverDate = "2026-11-18";
let db: PrismaClient;
let role: EphemeralRole;
let base: string;
let server: import("node:http").Server;

before(async () => {
  assert.ok(process.env.DATABASE_URL, "backend-postgres exige banco descartável");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ||= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ||= "15m";
  db = createPrismaClient(process.env.DATABASE_URL);
  role = await createEphemeralRole(db, process.env.DATABASE_URL);
  (globalThis as { prisma?: PrismaClient }).prisma = role.client;
  const { createApp } = await import("../src/app.js");
  const { createCoreSaasService } = await import("../src/modules/core-saas/core-saas-runtime.js");
  server = createApp(await createCoreSaasService()).listen(0, "127.0.0.1");
  base = await getBaseUrl(server);
});

after(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  await role?.drop();
  await db?.$disconnect();
});

async function fixture(t: TestContext, rows: Record<string, unknown>[] = [{}]) {
  const name = "venda-" + randomUUID();
  const email = name + "@example.invalid";
  const { tenantId, userId, roleId } = await createOrgWithUser(db, {
    name, slug: name, email, password: "Fixture-08d-123!", roleKey: "tenant_admin",
  });
  const where = { tenant_id: tenantId };
  t.after(async () => {
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
      await tx.tenant.update({ where: { id: tenantId }, data: { legal_party_id: null } });
      for (const table of [
        "impound_process_documents", "auction_edict_official_auctioneers", "official_auctioneers", "auction_edicts",
        "auction_pickups", "auction_pickup_authorizations", "process_exits", "process_party_roles",
        "parties", "legacy_billed_period_checks", "daily_accrual_runs", "legacy_import_issues",
        "legacy_record_maps", "historical_records", "legacy_import_tenant_leases", "legacy_import_batches",
        "legacy_import_tenant_branch_bindings", "auction_sale_winner_versions", "auction_attempts", "custody_events", "impound_processes",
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
  const yard = await db.yard.create({ data: { ...where, name, branch_id: branch.id, address: "Rua de teste" } });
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
  for (const [index, overrides] of rows.entries()) {
    await db.historicalRecord.create({ data: {
      ...archive, source_table: "veiculos", source_key: String(index + 1), payload_schema_version: "veiculos@2",
      payload: {
        ve_status: "8", ve_apagado: "N", ve_confirmado: "S", ve_empresa: "E1", ve_patio: "P1", ve_origem: "O1",
        ve_data_entrada: "2025-03-10", ve_hora_entrada: "14:05", ve_veic_placa: "ABC1D23", ...overrides,
      } as never,
    } });
  }
  const projectionInput: ProjectLegacyM01ProcessesInput = {
    sourceSystem: archive.source_system, importBatchId: batch.id, actorUserId: userId, cutoverDate, statusMap,
    yardMap: new Map([["P1", yard.id]]), branchMap: new Map([["E1", branch.id]]),
    originAuthorityMap: new Map([["O1", "Órgão de teste"]]), profileByYardMap: new Map([["P1", profile.id]]),
    excludedSignals: new Map([["3", []]]), testYardKeys: new Set(),
  };
  const project = (client = role.client) => applyLegacyM01Projection(client, tenantId, projectionInput, lease, applyLegacySaleTx);
  const load = () => repo.projectM01Processes(tenantId, projectionInput, lease);
  const process = () => db.impoundProcess.findFirstOrThrow({ where });
  const token = async () => {
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    return signAccessToken({ user_id: userId, tenant_id: tenantId, email, roles: ["tenant_admin"] });
  };
  const request = async (id: string, post = false) => {
    const response = await fetch(`${base}/api/v1/impound-processes/${id}/auction${post ? "/settlement" : ""}`, {
      method: post ? "POST" : "GET", headers: { authorization: `Bearer ${await token()}`, "content-type": "application/json" },
      body: post ? "{}" : undefined,
    });
    return { status: response.status, body: await response.json() };
  };
  return { where, tenantId, userId, branch, yard, profile, project, load, process, request };
}

async function snapshot(where: { tenant_id: string }) {
  return {
    processes: await db.impoundProcess.count({ where }),
    sales: await db.auctionAttempt.count({ where }),
    maps: await db.legacyRecordMap.count({ where }),
    events: await db.custodyEvent.count({ where }),
    // A razão entra em união canônica com ";" (mergeLegacyImportIssueReasons, E1-04): a pendência da venda nasce
    // primeiro com a razão pura, e os avisos do passo (p.ex. placa repetida) se juntam a ela. contains, não igual.
    reviews: await db.legacyImportIssue.count({ where: { ...where, severity: "review", reason: { contains: "venda_importada_conferir" } } }),
    charges: await db.processCharge.count({ where }),
    settlements: await db.settlement.count({ where }),
    allocations: await db.settlementAllocation.count({ where }),
    notifications: await db.processNotification.count({ where }),
    outbox: await db.impoundOutboxEvent.count({ where }),
    edicts: await db.auctionEdict.count({ where }),
  };
}

test("carga M01 grava a venda antiga uma vez e o replay não gera efeito financeiro", async (t) => {
  const fx = await fixture(t, [{ ve_leilao_data: "2025-08-15", ve_valor_pago: "75.55" }]);
  const before = await snapshot(fx.where);
  assert.deepEqual([before.charges, before.settlements, before.allocations], [0, 0, 0]);

  const first = await fx.load();
  assert.equal(first.projected, 1);
  assert.equal(first.noticesByReason.venda_importada_conferir, 1);
  const afterFirstLoad = await snapshot(fx.where);
  assert.deepEqual(afterFirstLoad, {
    ...before, processes: 1, sales: 1, maps: 1, events: 1, reviews: 1,
  });

  const replay = await fx.load();
  assert.equal(replay.projected, 0);
  assert.equal(replay.alreadyLoaded, 1);
  assert.deepEqual(await snapshot(fx.where), afterFirstLoad);

  const process = await fx.process();
  assert.equal(process.status, "AUCTION_CLOSED");
  const sale = await db.auctionAttempt.findFirstOrThrow({ where: fx.where });
  assert.deepEqual([sale.process_id, sale.origin, sale.outcome, sale.sold_amount?.toFixed(2)],
    [process.id, "LEGACY_IMPORT", "SOLD", "100.00"]);
  const map = await db.legacyRecordMap.findFirstOrThrow({ where: fx.where });
  assert.deepEqual([map.source_table, map.source_key, map.target_model, map.target_id],
    ["veiculos", "1", "ImpoundProcess", process.id]);
  const chain = await readChain(db, fx.tenantId, process.id);
  assert.equal(chain.valid, true);
  assert.equal(chain.events[0]?.type, "LEGACY_IMPORT");
  assert.equal((chain.events[0]?.payload as Record<string, unknown>).legacy_event_type, "SALE");
  assert.deepEqual(chain.anchors, [{ seq: chain.events[0]?.seq, hash: chain.events[0]?.hash }]);
});

test("leiloado: processo, venda e vinculo num ato so", async (t) => {
  const fx = await fixture(t, [{ ve_leilao_data: "2025-08-15", ve_valor_pago: "125.55" }]);
  const before = await snapshot(fx.where);
  for (const stage of ["ImpoundProcess", "AuctionAttempt", "LegacyRecordMap", "CustodyEvent", "LegacyImportIssue"]) {
    const client = role.client.$extends({
      query: {
        async $allOperations({ model, operation, args, query }) {
          const result = await query(args);
          if (model === stage && operation === "create") throw new Error("rollback:" + stage);
          return result;
        },
      },
    });
    await assert.rejects(fx.project(client as unknown as PrismaClient), { message: "rollback:" + stage });
    assert.deepEqual(await snapshot(fx.where), before, stage);
  }
  const result = await fx.project();
  assert.equal(result.projected, 1);
  assert.equal(result.noticesByReason.venda_importada_conferir, 1);
  const process = await fx.process();
  assert.deepEqual([process.status, process.vehicle_plate, process.yard_id, process.branch_id, process.profile_id],
    ["AUCTION_CLOSED", "ABC1D23", fx.yard.id, fx.branch.id, fx.profile.id]);
  assert.equal(process.entered_at?.toISOString(), "2025-03-10T17:05:00.000Z");
  // E2.4: com data antiga válida, o congelamento cai no FIM do dia do leilão no fuso do pátio (23:59:59.999 -03),
  // e o livro guarda o DIA CIVIL do leilão em auctioned_on.
  assert.equal(process.frozen_at?.toISOString(), "2025-08-16T02:59:59.999Z");
  const sale = await db.auctionAttempt.findFirstOrThrow({ where: fx.where });
  assert.deepEqual([sale.process_id, sale.round_number, sale.outcome, sale.origin, sale.recorded_by, sale.winner_ref, sale.sold_amount?.toFixed(2), sale.auctioned_on?.toISOString()],
    [process.id, 1, "SOLD", "LEGACY_IMPORT", fx.userId, "não informado no sistema antigo", "125.55", "2025-08-15T00:00:00.000Z"]);
  const map = await db.legacyRecordMap.findFirstOrThrow({ where: fx.where });
  assert.deepEqual([map.source_table, map.source_key, map.target_model, map.target_id], ["veiculos", "1", "ImpoundProcess", process.id]);
  const chain = await readChain(db, fx.tenantId, process.id);
  assert.equal(chain.valid, true);
  assert.equal(chain.events[0]?.type, "LEGACY_IMPORT");
  assert.equal((chain.events[0]?.payload as Record<string, unknown>).legacy_event_type, "SALE");
  assert.equal(chain.events[0]?.occurredAt, process.frozen_at?.toISOString());
  assert.deepEqual(await snapshot(fx.where), { ...before, processes: 1, sales: 1, maps: 1, events: 1, reviews: 1 });
});

test("leiloado: nenhum efeito financeiro", async (t) => {
  const fx = await fixture(t, [{ ve_valor_pago: "100.00" }]);
  const before = await snapshot(fx.where);
  await fx.project();
  const process = await fx.process();
  assert.equal(process.frozen_at?.toISOString(), "2026-11-18T03:00:00.000Z");
  const { createDefaultChargeService } = await import("../src/modules/charging/charge.service.js");
  const charges = await createDefaultChargeService();
  assert.equal((await charges.accrueTenantScan(fx.tenantId, new Date("2026-11-19T12:00:00Z"))).processed, 0);
  await db.legacyBilledPeriodCheck.create({ data: {
    ...fx.where, impound_process_id: process.id, status: "confirmed", checked_by: fx.userId,
    legacy_billed_through: new Date("2025-03-14T00:00:00Z"), other_charges: "none", other_charge_ids: [],
  } });
  assert.equal((await charges.accrueTenantScan(fx.tenantId, new Date("2026-11-20T12:00:00Z"))).processed, 0);
  const response = await fx.request(process.id, true);
  assert.equal(response.status, 409, JSON.stringify(response.body));
  assert.equal(response.body.error.reason, "settlement_legacy_sale");
  const { RlsPrismaAuctionSettlementRepository } = await import("../src/modules/auction/auction-settlement-prisma.repository.js");
  const repo = new RlsPrismaAuctionSettlementRepository(role.client);
  const now = new Date();
  await assert.rejects(repo.distributeSettlementAtomic({
    tenantId: fx.tenantId, processId: process.id, expectedFrom: "AUCTION_CLOSED", soldRound: 1, saleOrigin: "MANUAL",
    hammerCents: 10000, allocations: [], ownerBalanceCents: 10000, shortfallCents: 0,
    chargeBasis: { enteredAt: process.entered_at, frozenAt: process.frozen_at!, expectedDailyCount: 0 },
    auctionCostCents: 0, removalStorageCents: 0, currency: "BRL", ownerNotifyDueAt: now, ownerClaimExpiresAt: now, occurredAt: now,
  }), { statusCode: 409, reason: "settlement_legacy_sale" });
  assert.deepEqual(await snapshot(fx.where), { ...before, processes: 1, sales: 1, maps: 1, events: 1, reviews: 1 });
});

test("leiloado: so o arrematante retira", async (t) => {
  const fx = await fixture(t);
  await fx.project();
  const process = await fx.process();
  const { createDefaultReleaseService } = await import("../src/modules/release/release.service.js");
  const release = await createDefaultReleaseService();
  await assert.rejects(release.start({ tenantId: fx.tenantId, userId: fx.userId }, process.id, {}),
    { statusCode: 409, reason: "invalid_transition" });
  assert.equal(await db.impoundRelease.count({ where: fx.where }), 0);
  const { createDefaultAuctionService } = await import("../src/modules/auction/auction.service.js");
  const auctions = await createDefaultAuctionService();
  const actor = (userId: string) => ({
    tenantId: fx.tenantId, userId, roles: ["manager"] as const,
    permissions: ["impound:read", "impound:transition", "auction:pickup"] as const,
  });
  const operator = async () => {
    const user = await db.user.create({ data: {
      ...fx.where, name: "Operador de teste", email: randomUUID() + "@example.invalid", status: "active",
    } });
    await db.userAccessScope.create({ data: { ...fx.where, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });
    return actor(user.id);
  };
  const winner = await db.party.create({ data: {
    ...fx.where, kind: "PERSON", display_name: "Arrematante de teste",
    document_type: "CPF", document_key: "52998224725", identity_confidence: "CONFIRMED", is_active: true,
  } });
  await seedDbConfirmedWinner(db, fx.tenantId, process.id, winner.id);
  const body = {
    winner_party_id: winner.id, collector_party_id: winner.id,
    transport: { modality: "TOWED", plate: "ABC1D23", carrier_name: "Transportadora de teste" },
  };
  await assert.rejects(auctions.authorizePickup(actor(fx.userId), process.id, body), { statusCode: 403, reason: "self_pickup_forbidden" });
  await auctions.authorizePickup(await operator(), process.id, body);
  await assert.rejects(auctions.recordPickup(actor(fx.userId), process.id), { statusCode: 403, reason: "self_pickup_forbidden" });
  await seedAuctionReleaseTermData(db, fx.tenantId, process.id, fx.userId);
  assert.equal((await auctions.recordPickup(await operator(), process.id)).created, true);
  const exit = await db.processExit.findFirstOrThrow({ where: fx.where });
  assert.deepEqual([exit.kind, exit.destination_type], ["AUCTION_PICKUP", "AUCTION_WINNER"]);
  assert.equal((await fx.process()).status, "TRANSFERRED_OUT");
  assert.equal(await db.processCharge.count({ where: fx.where }), 0);
});

test("leiloado: repetir nao duplica e valor ausente fica nulo", async (t) => {
  const fx = await fixture(t, [
    {}, { ve_valor_pago: "0.00" }, { ve_apagado: "S" }, { ve_data_saida: "2026-09-01" }, { ve_valor_pago: "0.25" },
  ]);
  const first = await fx.project();
  assert.deepEqual([first.projected, first.excluded, first.held], [3, 1, 1]);
  const state = await snapshot(fx.where);
  const replay = await fx.project();
  assert.equal(replay.alreadyLoaded, 3);
  assert.deepEqual(await snapshot(fx.where), state);
  const sales = await db.auctionAttempt.findMany({ where: fx.where, orderBy: { sold_amount: "asc" } });
  assert.deepEqual(sales.map((sale) => sale.sold_amount?.toFixed(2) ?? null), ["100.00", null, null]);
  assert.equal(state.reviews, 3);
  // As 3 pendências são as das vendas: a razão da venda é a primeira parte da união (ordem de primeira aparição).
  const reviewReasons = await db.legacyImportIssue.findMany({
    where: { ...fx.where, severity: "review", reason: { contains: "venda_importada_conferir" } },
    select: { reason: true },
  });
  assert.deepEqual(reviewReasons.map((issue) => issue.reason.split(";")[0]),
    ["venda_importada_conferir", "venda_importada_conferir", "venda_importada_conferir"]);
  const maps = await db.legacyRecordMap.findMany({ where: fx.where, orderBy: { source_key: "asc" } });
  assert.deepEqual(maps.map((map) => map.source_key), ["1", "2", "5"]);
  const record = await db.historicalRecord.findFirstOrThrow({ where: { ...fx.where, source_key: "5" } });
  assert.equal((record.payload as Record<string, unknown>).ve_valor_pago, "0.25");
});

test("leiloado: outra organizacao da 404 e patio fora do alcance nao ve nem reparte", async (t) => {
  const first = await fixture(t);
  const other = await fixture(t);
  await first.project();
  await other.project();
  const process = await first.process();
  const foreign = await other.process();
  assert.notEqual(foreign.id, process.id);
  const visible = await first.request(process.id);
  assert.equal(visible.status, 200, JSON.stringify(visible.body));
  assert.equal(visible.body.attempts[0].saleOrigin, "LEGACY_IMPORT");
  // Empresa inteira: o processo de outra organização não existe para a leitura nem para a repartição (404 uniforme).
  for (const post of [false, true]) {
    const result = await first.request(foreign.id, post);
    assert.equal(result.status, 404, JSON.stringify(result.body));
    assert.equal(result.body.error.reason, "process_not_found");
  }
  const state = await snapshot(first.where);
  const yard = await db.yard.create({ data: {
    ...first.where, branch_id: first.branch.id, name: "Pátio B", address: "Rua de teste",
  } });
  await db.userAccessScope.deleteMany({ where: { ...first.where, user_id: first.userId } });
  await db.userAccessScope.create({ data: {
    ...first.where, user_id: first.userId, scope_type: "YARD", yard_id: yard.id, created_by: first.userId, updated_by: first.userId,
  } });
  // Pátio fora do alcance: a leitura segue o 404 uniforme (assertAuctionPickupScope); a repartição está em área
  // FECHADA (yard-area-gate) e responde 403 area_needs_whole_company antes de descobrir o processo, próprio ou alheio.
  for (const id of [process.id, foreign.id]) {
    const read = await first.request(id);
    assert.equal(read.status, 404, JSON.stringify(read.body));
    assert.equal(read.body.error.reason, "process_not_found");
    const settle = await first.request(id, true);
    assert.equal(settle.status, 403, JSON.stringify(settle.body));
    assert.equal(settle.body.error.reason, "area_needs_whole_company");
    assert.equal(settle.body.error.code, "FORBIDDEN");
  }
  // Nada foi gravado: os processos seguem congelados e as contagens não se movem nos dois lados.
  assert.deepEqual(await snapshot(first.where), state);
  assert.equal((await first.process()).status, "AUCTION_CLOSED");
  assert.equal((await other.process()).status, "AUCTION_CLOSED");
  assert.equal(await db.settlement.count({ where: first.where }), 0);
  assert.equal(await db.auctionPickup.count({ where: first.where }), 0);
  assert.equal(await db.processExit.count({ where: first.where }), 0);
});
