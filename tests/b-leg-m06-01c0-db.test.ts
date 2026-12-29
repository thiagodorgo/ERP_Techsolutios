import "dotenv/config";

import { concederEmpresaInteira } from "./helpers/whole-company-access.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";

import { deriveBusinessDate } from "../src/config/business-time.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL ??= "silent";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("T-01c0-06 requires DATABASE_URL");

const { createPrismaClient } = await import("../src/database/pg-connection.js");
const admin = createPrismaClient(connectionString);
let role: EphemeralRole | undefined;
const tenants: string[] = [];

function addDays(value: string, days: number): string {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

async function fixture() {
  role ??= await createEphemeralRole(admin, connectionString!);
  const [{ RlsPrismaAuctionEventRepository }, { AuctionEventService }] = await Promise.all([
    import("../src/modules/auction/auction-prisma.repository.js"),
    import("../src/modules/auction/auction.service.js"),
  ]);
  const [{ RlsPrismaImpoundRepository }, { ImpoundService }] = await Promise.all([
    import("../src/modules/impound/impound-prisma.repository.js"),
    import("../src/modules/impound/impound.service.js"),
  ]);
  const [{ RlsUserAccessScopeRepository }, { createPrismaAuctionEligibilityPorts }] = await Promise.all([
    import("../src/modules/core-saas/repositories/user-access-scope.repository.js"),
    import("../src/modules/auction/auction-eligibility-prisma.ports.js"),
  ]);

  const scopedReader = new RlsUserAccessScopeRepository(role.client);
  const eligibilityPorts = await createPrismaAuctionEligibilityPorts();
  const { RlsYardBranchReader } = await import("../src/modules/core-saas/access-scope/branch-resource-scope.js");
  const eventRepo = new RlsPrismaAuctionEventRepository(role.client);
  const auctionService = new AuctionEventService(eventRepo, scopedReader,
    eligibilityPorts.candidates, eligibilityPorts.balance, new RlsYardBranchReader(role.client));
  const impoundService = new ImpoundService(new RlsPrismaImpoundRepository(role.client));
  const scopedImpoundService = new ImpoundService(new RlsPrismaImpoundRepository(role.client), undefined, scopedReader);

  const profiles = new Map<string, string>(); // tenantId -> profileId

  const createTenant = async () => {
    const slug = `m0601c0-${randomUUID()}`;
    const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id", slug,
    );
    const tenantId = rows[0].id;
    tenants.push(tenantId);
    const [profile] = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, required_photo_sets)
       VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS', '["FRONT"]'::jsonb) RETURNING id`, tenantId,
    );
    profiles.set(tenantId, profile.id);
    const serviceCatalog = await admin.serviceCatalog.create({ data: { tenant_id: tenantId, name: `Diária ${randomUUID().slice(0, 6)}` } });
    await admin.$executeRawUnsafe("UPDATE jurisdiction_profiles SET daily_service_catalog_id = $1::uuid WHERE tenant_id = $2::uuid AND id = $3::uuid", serviceCatalog.id, tenantId, profile.id);
    const table = await admin.priceTable.create({ data: { tenant_id: tenantId, name: `Tabela ${randomUUID().slice(0, 6)}`, currency: "BRL", status: "published", is_active: true } });
    await admin.tariff.create({ data: { tenant_id: tenantId, price_table_id: table.id, service_catalog_id: serviceCatalog.id, name: "Diária", billing_mode: "DAILY", unit_price: "40.00", currency: "BRL", origin: "test", status: "active", is_active: true } });
    return tenantId;
  };

  const createBranch = async (tenantId: string, name: string) => {
    const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, $2, $3) RETURNING id",
      tenantId, name, `${name.slice(0, 3).toUpperCase()}-${randomUUID().slice(0, 8)}`,
    );
    return rows[0].id;
  };

  const createYard = async (tenantId: string, branchId: string) => {
    const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO yards (tenant_id, branch_id, name, address, timezone) VALUES ($1::uuid, $2::uuid, $3, $4, 'America/Sao_Paulo') RETURNING id",
      tenantId, branchId, `Pátio ${randomUUID().slice(0, 6)}`, "Endereço de teste",
    );
    return rows[0].id;
  };

  const seedProcess = async (tenantId: string, status = "ACTIVE_CUSTODY", yardId?: string) => {
    const profile = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, $2, 'PUBLIC_AGREEMENT') RETURNING id",
      tenantId, `Perfil ${randomUUID()}`,
    );
    const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason, status,
        entered_at, custody_seq_head, custody_hash_head)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'Autoridade', true, 'Sem identificação', $4, now(), 0, NULL) RETURNING id`,
      tenantId, profile[0].id, yardId ?? null, status,
    );
    return rows[0].id;
  };

  // Processo APTO a ir a lote: 90 dias de custódia, cadeia, inspeção, notificações, remoção e tarifa.
  const seedAptProcess = async (tenantId: string, status: string, yardId: string, branchId: string) => {
    const profileId = profiles.get(tenantId)!;
    const enteredAt = new Date(Date.now() - 90 * 86_400_000);
    const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO impound_processes (tenant_id, profile_id, yard_id, branch_id, origin_authority, vehicle_unidentified, unidentified_reason, status,
        entered_at, custody_seq_head, custody_hash_head)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'Autoridade', true, 'Sem identificação', $5, $6, 0, NULL) RETURNING id`,
      tenantId, profileId, yardId, branchId, status, enteredAt,
    );
    const processId = rows[0].id;
    const payload = { from: null, to: "IN_REMOVAL" };
    const { genesisHash, computeEventHash } = await import("../src/modules/impound/impound.hashchain.js");
    const prevHash = genesisHash(tenantId, processId);
    const hash = computeEventHash({ prevHash, seq: 1, type: "STATUS_CHANGE", payload, occurredAt: enteredAt, actorId: null });
    const [custodyEvent] = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO custody_events (tenant_id, process_id, seq, type, payload, occurred_at, prev_hash, hash) VALUES ($1::uuid, $2::uuid, 1, 'STATUS_CHANGE', $3::jsonb, $4, $5, $6) RETURNING id",
      tenantId, processId, JSON.stringify(payload), enteredAt, prevHash, hash,
    );
    await admin.$executeRawUnsafe("UPDATE impound_processes SET custody_seq_head = 1, custody_hash_head = $1 WHERE tenant_id = $2::uuid AND id = $3::uuid", hash, tenantId, processId);
    await admin.$queryRawUnsafe(
      "INSERT INTO audit_logs (tenant_id, action, entity, entity_id, metadata) VALUES ($1::uuid, 'impound.custody_event.appended', 'custody_event', $2::uuid, $3::jsonb)",
      tenantId, custodyEvent.id, JSON.stringify({ processId, seq: 1, hash }),
    );
    const [inspection] = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO impound_intake_inspections (tenant_id, process_id, inspected_at, bodywork_state, paint_state, tires_state, internal_objects, missing_equipment, signature_status, completed_at, completed_by)
       VALUES ($1::uuid, $2::uuid, $3, 'Sem avarias', 'Original', 'Bom', 'nenhum', 'nenhum', 'ABSENT', now(), $2::uuid) RETURNING id`,
      tenantId, processId, new Date(enteredAt.getTime() + 3_600_000),
    );
    await admin.$queryRawUnsafe(
      "INSERT INTO attachments (tenant_id, entity_type, entity_id, file_url, status, metadata) VALUES ($1::uuid, 'impound_intake_inspection', $2::uuid, 'https://arquivos.invalid/frente.jpg', 'stored', $3::jsonb)",
      tenantId, inspection.id, JSON.stringify({ set: "FRONT" }),
    );
    await admin.$queryRawUnsafe(
      "INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, settled_at) VALUES ($1::uuid, $2::uuid, 'REMOVAL', 1, 150.00, 150.00, null)",
      tenantId, processId,
    );
    for (const kind of ["OWNER_INITIAL", "COMPLEMENTARY_EDICT"]) {
      await admin.$queryRawUnsafe(
        "INSERT INTO process_notifications (tenant_id, process_id, kind, status, due_at, issued_at, channel) VALUES ($1::uuid, $2::uuid, $3, 'ISSUED', $4, $4, 'POSTAL')",
        tenantId, processId, kind, enteredAt,
      );
    }
    await admin.$executeRaw`
      INSERT INTO process_notification_dispatches
        (tenant_id, process_id, notification_id, sequence, channel, ar_number, sent_at, returned_at, result, returned_by)
      SELECT tenant_id, process_id, id, 1, 'POSTAL', 'AR-TESTE', issued_at, issued_at, 'DELIVERED', gen_random_uuid()
      FROM process_notifications
      WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid AND kind = 'OWNER_INITIAL'`;
    return processId;
  };

  const setEventFlags = async (tenantId: string, eventId: string, status: string) => {
    await admin.$executeRawUnsafe(
      `UPDATE auction_events
          SET status = $3,
              published_at = CASE WHEN $3 = 'PUBLISHED' THEN coalesce(published_at, now()) ELSE published_at END,
              cancelled_at = CASE WHEN $3 = 'CANCELLED' THEN now() ELSE cancelled_at END
        WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      tenantId, eventId, status,
    );
  };

  const eventRow = async (tenantId: string, eventId: string) => {
    const rows = await admin.$queryRawUnsafe<Array<{ status: string; version: number }>>(
      "SELECT status, version FROM auction_events WHERE tenant_id = $1::uuid AND id = $2::uuid",
      tenantId, eventId,
    );
    return rows[0];
  };

  const createActorUser = async (tenantId: string) => {
    const user = await admin.user.create({
      data: { tenant_id: tenantId, name: "Ator restrito", email: `ator-${randomUUID()}@qateste.local`, status: "active" },
    });
    return user.id;
  };

  const restrictToBranch = async (tenantId: string, userId: string, branchId: string) => {
    await admin.userAccessScope.create({
      data: { tenant_id: tenantId, user_id: userId, scope_type: "BRANCH", branch_id: branchId, created_by: userId, updated_by: userId },
    });
  };

  return { eventRepo, auctionService, impoundService, scopedImpoundService, createTenant, createBranch, createYard, seedProcess, seedAptProcess, setEventFlags, eventRow, createActorUser, restrictToBranch };
}

async function teardownTenant(tenantId: string) {
  const tables = await admin.$queryRaw<Array<{ table_name: string }>>`
    SELECT DISTINCT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
    WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND c.data_type = 'uuid' AND c.table_name <> 'tenants'`;
  await admin.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
    for (const { table_name: table } of tables) {
      await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE tenant_id = $1::uuid`, tenantId);
    }
  }, { timeout: 60000 });
  await admin.tenant.deleteMany({ where: { id: tenantId } });
}

after(async () => {
  for (const tenantId of tenants) {
    await teardownTenant(tenantId);
  }
  await role?.drop();
  await admin.$disconnect();
});

test("T-01c0-06 -db: resumo, funil, lote e publicar no Postgres sob papel sem bypass e ator restrito à filial A", async () => {
  const { eventRepo, auctionService, impoundService, scopedImpoundService, createTenant, createBranch, createYard, seedProcess, seedAptProcess, setEventFlags, eventRow, createActorUser, restrictToBranch } = await fixture();
  const tenantA = await createTenant();
  const tenantB = await createTenant();
  const actorUserId = await createActorUser(tenantA);
  const actorA = { tenantId: tenantA, userId: actorUserId, roles: ["tenant_admin"], permissions: ["impound:read", "auction:manage", "screen:patios.auctions"] } as const;
  const actorB = { tenantId: tenantB, userId: randomUUID(), roles: ["tenant_admin"], permissions: ["impound:read", "auction:manage", "screen:patios.auctions"] } as const;
  const impoundActorA = { tenantId: tenantA, userId: actorUserId, roles: ["tenant_admin"], permissions: ["impound:read"] } as const;
  const impoundActorB = { tenantId: tenantB, userId: randomUUID(), roles: ["tenant_admin"], permissions: ["impound:read"] } as const;
  const today = deriveBusinessDate(new Date());
  const branchA = await createBranch(tenantA, "Filial A");
  const branchB = await createBranch(tenantA, "Filial B");
  const yardA = await createYard(tenantA, branchA);
  const yardB = await createYard(tenantA, branchB);
  await createBranch(tenantB, "Filial B");
  await restrictToBranch(tenantA, actorUserId, branchA);
  // Incluir lote e semear evento de outra filial ou sem filial é de quem vê a organização inteira; o ator medido segue
  // restrito à filial A.
  const quemInclui = { ...actorA, userId: await createActorUser(tenantA) };
  await concederEmpresaInteira(admin, tenantA, quemInclui.userId);

  const eventPlans: Array<{ name: string; auctionOn: string; classification: string | null; branchId: string | null; status: string }> = [
    { name: "Rascunho futuro A", auctionOn: addDays(today, 5), classification: "CONSERVED", branchId: branchA, status: "DRAFT" },
    { name: "Rascunho futuro B", auctionOn: addDays(today, 6), classification: "SCRAP", branchId: branchB, status: "DRAFT" },
    { name: "Rascunho sem classe", auctionOn: addDays(today, 10), classification: null, branchId: null, status: "DRAFT" },
    { name: "Rascunho passado A", auctionOn: addDays(today, -5), classification: "SCRAP", branchId: branchA, status: "DRAFT" },
    { name: "Publicado futuro A", auctionOn: addDays(today, 20), classification: "CONSERVED", branchId: branchA, status: "PUBLISHED" },
    { name: "Publicado futuro B", auctionOn: addDays(today, 21), classification: "SCRAP", branchId: branchB, status: "PUBLISHED" },
    { name: "Publicado hoje A", auctionOn: today, classification: "SCRAP", branchId: branchA, status: "PUBLISHED" },
    { name: "Publicado passado A", auctionOn: addDays(today, -3), classification: "UNRECOVERABLE", branchId: branchA, status: "PUBLISHED" },
    { name: "Publicado passado", auctionOn: addDays(today, -3), classification: "UNRECOVERABLE", branchId: null, status: "PUBLISHED" },
    { name: "Cancelado", auctionOn: addDays(today, 20), classification: null, branchId: null, status: "CANCELLED" },
  ];
  const seeded = new Map<string, { id: string; lots: number }>();
  for (const plan of eventPlans) {
    const { name, auctionOn, classification, branchId } = plan;
    if (branchId === null) {
      // Eventos gerais são dados legados. A leitura segue aberta e a edição segue restrita.
      const { event } = await eventRepo.create(tenantA, quemInclui.userId, randomUUID(), {
        name, auctionOn: new Date(auctionOn), classification, branchId, edictOn: null, legacyClassificationLabel: null,
      });
      await assert.rejects(auctionService.update(actorA, event.id, { name: "Mudança sem escopo", expectedVersion: 1 }),
        { statusCode: 403, reason: "branch_scope_forbidden" });
      await setEventFlags(tenantA, event.id, plan.status);
      seeded.set(name, { id: event.id, lots: 0 });
      continue;
    }
    const body = { name, auction_on: auctionOn, classification, branch_id: branchId, edict_on: addDays(auctionOn, -20) };
    const daFilialA = branchId === branchA;
    if (!daFilialA) {
      await assert.rejects(auctionService.create(actorA, { ...body, client_action_id: randomUUID() }),
        { statusCode: 403, reason: "branch_scope_forbidden" });
    }
    const created = await auctionService.create(daFilialA ? actorA : quemInclui, { ...body, client_action_id: randomUUID() });
    await setEventFlags(tenantA, created.event.id, plan.status);
    seeded.set(plan.name, { id: created.event.id, lots: 0 });
  }

  for (const [hostName, lotCount] of [["Publicado futuro A", 2], ["Rascunho futuro A", 1]] as const) {
    const host = seeded.get(hostName)!;
    for (let i = 0; i < lotCount; i += 1) {
      const processId = await seedAptProcess(tenantA, "ACTIVE_CUSTODY", yardA, branchA);
      await auctionService.addLot(quemInclui, host.id, { classification: "CONSERVED", process_id: processId });
    }
    host.lots = lotCount;
  }

  const branchAStatuses = ["AUCTION_ELIGIBLE", "AUCTION_ELIGIBLE", "AUCTION_ELIGIBLE", "AUCTION_PREP", "AUCTION_PREP", "LOTTED", "AUCTIONED", "AUCTION_CLOSED", "DIRECT_RECYCLING"];
  for (const status of branchAStatuses) await seedProcess(tenantA, status, yardA);
  for (const status of ["AUCTION_ELIGIBLE", "AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED"]) await seedProcess(tenantA, status, yardB);

  const eligibleWithLotA = await seedAptProcess(tenantA, "AUCTION_ELIGIBLE", yardA, branchA);
  await auctionService.addLot(quemInclui, seeded.get("Rascunho futuro A")!.id, { classification: "CONSERVED", process_id: eligibleWithLotA });

  const summary = await auctionService.summary(actorA, { month: today.slice(0, 7) });
  // Vê os cinco da filial A e os três gerais, sem filial (PP-SEG-FILIAL-RECURSO: "vê, mas não edita"); nenhum da filial B.
  const visiveis = (await auctionService.list(actorA, { limit: "50", includeCancelled: "true" })).items.map((row) => row.event.id);
  assert.deepEqual(
    [...visiveis].sort(),
    eventPlans.filter((plan) => plan.branchId !== branchB).map((plan) => seeded.get(plan.name)!.id).sort(),
  );
  assert.equal(summary.active, 7);
  assert.equal(summary.draft, 3);
  assert.equal(summary.published, 2);
  assert.equal(summary.passed, 2);
  assert.equal(summary.cancelled, 1);
  assert.equal(summary.next_30, 4);
  assert.equal(summary.next_7, 2);
  assert.equal(summary.no_classification, 1);
  assert.equal(summary.lots_upcoming, 4);
  assert.deepEqual(summary.branches.map((row) => row.id), [branchA]);
  assert.ok(summary.next_event);
  assert.equal(summary.next_event.id, seeded.get("Publicado hoje A")!.id);

  const funnel = await scopedImpoundService.auctionFunnel(impoundActorA);
  const stageCounts = new Map(funnel.stages.map((stage) => [stage.status, stage.count]));
  assert.equal(stageCounts.get("AUCTION_ELIGIBLE"), 4);
  assert.equal(stageCounts.get("AUCTION_PREP"), 2);
  assert.equal(stageCounts.get("LOTTED"), 1);
  assert.equal(stageCounts.get("AUCTIONED"), 1);
  assert.equal(stageCounts.get("AUCTION_CLOSED"), 1);
  assert.equal(stageCounts.get("DIRECT_RECYCLING"), 1);
  assert.equal(funnel.total, 10);
  assert.equal(funnel.eligible_without_lot.total, 3);
  assert.equal(funnel.eligible_without_lot.total, funnel.eligible_without_lot.by_vehicle_type.reduce((sum, row) => sum + row.count, 0));

  await seedProcess(tenantB, "AUCTION_ELIGIBLE");
  const foreignSummary = await auctionService.summary(actorB, { month: today.slice(0, 7) });
  assert.equal(foreignSummary.active, 0);
  assert.equal((await auctionService.list(actorB, {})).total, 0);
  const foreignFunnel = await impoundService.auctionFunnel(impoundActorB);
  assert.equal(foreignFunnel.total, 1);
  const err404 = (error: unknown) => (error as { statusCode?: number }).statusCode === 404;
  await assert.rejects(auctionService.listLots(actorB, seeded.get("Publicado hoje A")!.id, {}), err404);
  await assert.rejects(auctionService.publish(actorB, seeded.get("Publicado hoje A")!.id, { expectedVersion: 1, edict_on: addDays(today, 1) }), err404);

  const patchHost = await auctionService.create(actorA, {
    name: "PATCH depois publica",
    auction_on: addDays(today, 30),
    edict_on: addDays(today, 10),
    classification: null,
    branch_id: branchA,
    client_action_id: randomUUID(),
  });
  await auctionService.update(actorA, patchHost.event.id, { expectedVersion: 1, name: "PATCH depois publica 2" });
  let oldVersionError: unknown;
  await assert.rejects(
    auctionService.publish(actorA, patchHost.event.id, { expectedVersion: 1, edict_on: addDays(today, 20) }),
    (error: unknown) => { oldVersionError = error; return (error as { statusCode?: number }).statusCode === 409; },
  );
  assert.equal((oldVersionError as { reason?: string }).reason, "version_conflict");
  assert.deepEqual(await eventRow(tenantA, patchHost.event.id), { status: "DRAFT", version: 2 });

  const raceHost = await auctionService.create(actorA, {
    name: "CORRIDA publicar",
    auction_on: addDays(today, 40),
    edict_on: addDays(today, 20),
    classification: "SCRAP",
    branch_id: branchA,
    client_action_id: randomUUID(),
  });
  await auctionService.addLot(quemInclui, raceHost.event.id, { classification: "CONSERVED", process_id: await seedAptProcess(tenantA, "ACTIVE_CUSTODY", yardA, branchA) });
  const race = await Promise.allSettled([
    auctionService.publish(actorA, raceHost.event.id, { expectedVersion: 1, edict_on: addDays(today, 20) }),
    auctionService.publish(actorA, raceHost.event.id, { expectedVersion: 1, edict_on: addDays(today, 20) }),
  ]);
  assert.deepEqual(race.map((row) => row.status).sort(), ["fulfilled", "rejected"]);
  const rejected = race.find((row) => row.status === "rejected") as PromiseRejectedResult;
  assert.equal((rejected.reason as { statusCode?: number }).statusCode, 409);
  assert.deepEqual(await eventRow(tenantA, raceHost.event.id), { status: "PUBLISHED", version: 2 });
});