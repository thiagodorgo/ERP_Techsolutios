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
if (!connectionString) throw new Error("T-01c0-FX -db requires DATABASE_URL");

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
  const [{ RlsUserAccessScopeRepository }, { createPrismaAuctionEligibilityPorts }] = await Promise.all([
    import("../src/modules/core-saas/repositories/user-access-scope.repository.js"),
    import("../src/modules/auction/auction-eligibility-prisma.ports.js"),
  ]);
  const eligibilityPorts = await createPrismaAuctionEligibilityPorts();

  const profiles = new Map<string, string>(); // tenantId -> profileId

  const createTenant = async () => {
    const slug = `fx859q-${randomUUID()}`;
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

  // Processo apto a lote (elegível + saldo calculável), na filial do yard.
  const seedAptProcess = async (tenantId: string, yardId: string, branchId: string, status = "ACTIVE_CUSTODY") => {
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
              published_at = CASE WHEN $3 = 'PUBLISHED' THEN coalesce(published_at, now()) ELSE published_at END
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

  const changeCount = async (tenantId: string, eventId: string) => {
    const rows = await admin.$queryRawUnsafe<Array<{ count: bigint }>>(
      "SELECT count(*)::bigint AS count FROM auction_event_changes WHERE tenant_id = $1::uuid AND event_id = $2::uuid",
      tenantId, eventId,
    );
    return Number(rows[0].count);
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

  const { RlsYardBranchReader } = await import("../src/modules/core-saas/access-scope/branch-resource-scope.js");
  const scopedService = () => new AuctionEventService(
    new RlsPrismaAuctionEventRepository(role!.client),
    new RlsUserAccessScopeRepository(role!.client),
    eligibilityPorts.candidates,
    eligibilityPorts.balance,
    new RlsYardBranchReader(role!.client),
  );

  return {
    createTenant,
    createBranch,
    createYard,
    seedAptProcess,
    setEventFlags,
    eventRow,
    changeCount,
    createActorUser,
    restrictToBranch,
    scopedService,
  };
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

test("T-01c0-FX-1 -db: resumo restrito à filial A não expõe evento nem filial da filial B", async () => {
  const { createTenant, createBranch, createActorUser, scopedService, restrictToBranch } = await fixture();
  const tenantId = await createTenant();
  const branchA = await createBranch(tenantId, "Filial A");
  const branchB = await createBranch(tenantId, "Filial B");
  const userId = await createActorUser(tenantId);
  const actorA = { tenantId, userId, roles: ["tenant_admin"], permissions: ["auction:manage", "impound:read", "screen:patios.auctions"] } as const;
  await restrictToBranch(tenantId, userId, branchA);
  const service = scopedService();
  const today = deriveBusinessDate(new Date());

  const bodyB = { branch_id: branchB, name: "Oculto B", auction_on: today, edict_on: addDays(today, -20), classification: "CONSERVED" };
  // Escrever recurso de filial exige a própria filial ou a empresa inteira (PP-SEG-FILIAL-RECURSO): A não cria na filial B.
  await assert.rejects(service.create(actorA, { ...bodyB, client_action_id: randomUUID() }),
    { statusCode: 403, reason: "branch_scope_forbidden" });
  const quemCriaEmB = { ...actorA, userId: await createActorUser(tenantId) };
  await concederEmpresaInteira(admin, tenantId, quemCriaEmB.userId);
  const eventB = await service.create(quemCriaEmB, { ...bodyB, client_action_id: randomUUID() });
  const eventA = await service.create(actorA, {
    branch_id: branchA,
    name: "Visível A",
    auction_on: addDays(today, 1),
    edict_on: addDays(today, -19),
    classification: "SCRAP",
    client_action_id: randomUUID(),
  });

  const summary = await service.summary(actorA, { month: today.slice(0, 7) });
  assert.equal((await service.summary(quemCriaEmB, { month: today.slice(0, 7) })).active, 2, "o evento da filial B existe");
  assert.equal(summary.active, 1);
  assert.notEqual(summary.next_event?.id, eventB.event.id);
  assert.equal(summary.next_event?.id, eventA.event.id);
  assert.deepEqual(summary.branches.map((row) => row.id), [branchA]);
});

test("T-01c0-FX-3 -db: publicar evento da filial B por ator da filial A devolve 404 e não escreve", async () => {
  const { createTenant, createBranch, createYard, seedAptProcess, createActorUser, scopedService, eventRow, changeCount, restrictToBranch } = await fixture();
  const tenantId = await createTenant();
  const branchA = await createBranch(tenantId, "Filial A");
  const branchB = await createBranch(tenantId, "Filial B");
  const yardB = await createYard(tenantId, branchB);
  const userIdA = await createActorUser(tenantId);
  const userIdB = await createActorUser(tenantId);
  const actorA = { tenantId, userId: userIdA, roles: ["tenant_admin"], permissions: ["auction:manage", "impound:read", "screen:patios.auctions"] } as const;
  const actorB = { tenantId, userId: userIdB, roles: ["tenant_admin"], permissions: ["auction:manage", "impound:read", "screen:patios.auctions"] } as const;
  await restrictToBranch(tenantId, userIdA, branchA);
  await restrictToBranch(tenantId, userIdB, branchB);
  const service = scopedService();
  const today = deriveBusinessDate(new Date());

  // Setup pelo ator autorizado da filial B (cria o evento da filial B e lota um veículo da filial B).
  const eventB = await service.create(actorB, {
    branch_id: branchB,
    name: "Evento B",
    auction_on: addDays(today, 5),
    edict_on: addDays(today, -15),
    classification: "CONSERVED",
    client_action_id: randomUUID(),
  });
  // Incluir lote é de quem vê a organização inteira; os dois atores do caso seguem restritos à filial.
  const quemInclui = { ...actorB, userId: await createActorUser(tenantId) };
  await concederEmpresaInteira(admin, tenantId, quemInclui.userId);
  await service.addLot(quemInclui, eventB.event.id, { classification: "CONSERVED", process_id: await seedAptProcess(tenantId, yardB, branchB) });
  const changesBefore = await changeCount(tenantId, eventB.event.id);

  // A trava: o ator da filial A NÃO publica evento da filial B (404, sem escrever).
  const err404 = (error: unknown) => (error as { statusCode?: number }).statusCode === 404;
  await assert.rejects(service.publish(actorA, eventB.event.id, { expectedVersion: 1, edict_on: addDays(today, 5) }), err404);
  assert.deepEqual(await eventRow(tenantId, eventB.event.id), { status: "DRAFT", version: 1 });
  assert.equal(await changeCount(tenantId, eventB.event.id), changesBefore);
});