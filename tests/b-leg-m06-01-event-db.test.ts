import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

// A auditoria de request (T-11) só grava no caminho Prisma; o job backend-postgres já roda assim.
process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.LOG_LEVEL ??= "silent";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("T-01/T-03/T-05/T-06 require DATABASE_URL");

const { createPrismaClient } = await import("../src/database/pg-connection.js");
const admin = createPrismaClient(connectionString);
let role: EphemeralRole | undefined;
const tenants: string[] = [];

async function fixture() {
  role ??= await createEphemeralRole(admin, connectionString!);
  const [{ RlsPrismaAuctionEventRepository }, { AuctionEventService }, { RlsUserAccessScopeRepository }, { createPrismaAuctionEligibilityPorts }] = await Promise.all([
    import("../src/modules/auction/auction-prisma.repository.js"),
    import("../src/modules/auction/auction.service.js"),
    import("../src/modules/core-saas/repositories/user-access-scope.repository.js"),
    import("../src/modules/auction/auction-eligibility-prisma.ports.js"),
  ]);
  const repo = new RlsPrismaAuctionEventRepository(role.client);
  // Mesmas portas da rota de produção (createDefaultAuctionEventService): candidates + balance + scope.
  const eligibilityPorts = await createPrismaAuctionEligibilityPorts();
  const service = new AuctionEventService(repo, new RlsUserAccessScopeRepository(role.client), eligibilityPorts.candidates, eligibilityPorts.balance);
  const profiles = new Map<string, string>(); // tenantId -> profileId
  const branches = new Map<string, string>();
  const eventFields = (tenantId: string) => ({ branch_id: branches.get(tenantId)!, edict_on: "2099-10-01" });
  const createTenant = async () => {
    const slug = `m0601a-${randomUUID()}`;
    const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id", slug,
    );
    const tenantId = rows[0].id;
    tenants.push(tenantId);
    const branch = await admin.branch.create({ data: { tenant_id: tenantId, name: "Filial do evento", code: "LEILAO" } });
    branches.set(tenantId, branch.id);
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
  const seedProcess = async (tenantId: string) => {
    const profileId = profiles.get(tenantId)!;
    const enteredAt = new Date(Date.now() - 90 * 86_400_000);
    const process = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status,
        entered_at, custody_seq_head, custody_hash_head)
       VALUES ($1::uuid, $2::uuid, 'Autoridade', true, 'Sem identificação', 'ACTIVE_CUSTODY', $3, 0, NULL) RETURNING id`,
      tenantId, profileId, enteredAt,
    );
    const processId = process[0].id;
    const [yard] = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO yards (tenant_id, name, address, timezone, branch_id) VALUES ($1::uuid, 'Pátio Central', 'Rua X, 1', 'America/Sao_Paulo', $2::uuid) RETURNING id", tenantId, branches.get(tenantId),
    );
    await admin.$executeRawUnsafe("UPDATE impound_processes SET yard_id = $1::uuid, branch_id = $4::uuid WHERE tenant_id = $2::uuid AND id = $3::uuid", yard.id, tenantId, processId, branches.get(tenantId));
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
  const seedUser = async (tenantId: string) => {
    const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, 'Operador', $2, 'active') RETURNING id", tenantId, `m0601a-${randomUUID()}@teste.invalid`,
    );
    await admin.$queryRawUnsafe(
      "INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'ORGANIZATION', $2::uuid, $2::uuid)", tenantId, rows[0].id,
    );
    return rows[0].id;
  };
  return { repo, service, createTenant, seedProcess, seedUser, eventFields };
}

const routePermissions = "screen:patios.auctions,auction:manage,impound:read";

// A rota REAL (router de leilão + autenticação) sobre o serviço com o papel sem bypass.
async function withRoute<T>(service: unknown, run: (call: (method: string, path: string, tenantId: string, actorId: string, body?: unknown) =>
  Promise<{ status: number; body: Record<string, unknown> }>) => Promise<T>): Promise<T> {
  const [{ default: express }, { attachAuthenticatedActor }, { createAuctionRouter }] = await Promise.all([
    import("express"),
    import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    import("../src/modules/auction/auction.routes.js"),
  ]);
  const app = express();
  app.use(express.json());
  app.use("/api/v1", attachAuthenticatedActor(), createAuctionRouter(undefined, undefined, async () => service as never));
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return await run(async (method, path, tenantId, actorId, body) => {
      const response = await fetch(`${base}/api/v1/auction-events${path}`, {
        method,
        headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": actorId,
          "x-role": "tenant_admin", "x-permissions": routePermissions, "x-screen-path": "/patios/leiloes" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      return { status: response.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

async function eventRow(tenantId: string, eventId: string) {
  const rows = await admin.$queryRawUnsafe<Array<{ status: string; version: number; name: string }>>(
    "SELECT status, version, name FROM auction_events WHERE tenant_id = $1::uuid AND id = $2::uuid", tenantId, eventId,
  );
  return rows[0];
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

test("T-08 -db: two concurrent lot links make one active row", async () => {
  const { service, createTenant, seedProcess, seedUser, eventFields } = await fixture();
  const tenantId = await createTenant();
  const userId = await seedUser(tenantId);
  const actor = { tenantId, userId, roles: ["tenant_admin"], permissions: [] } as const;
  const processId = await seedProcess(tenantId);
  const event = await service.create(actor, { ...eventFields(tenantId), name: "Evento lote", auction_on: "2099-12-20", client_action_id: randomUUID() });
  const body = { process_id: processId, classification: "CONSERVED" };
  const results = await Promise.all([service.addLot(actor, event.event.id, body), service.addLot(actor, event.event.id, body)]);
  assert.deepEqual(results.map((row) => row.created).sort(), [false, true]);
  assert.equal(results[0].lot.id, results[1].lot.id);
  assert.equal((await service.listLots(actor, event.event.id, {})).total, 1);
  const secondEvent = await service.create(actor, { ...eventFields(tenantId), name: "Outro evento", auction_on: "2099-12-20", client_action_id: randomUUID() });
  await assert.rejects(service.addLot(actor, secondEvent.event.id, body), (error: unknown) => (error as { statusCode?: number }).statusCode === 409);
  assert.equal((await service.listLots(actor, secondEvent.event.id, {})).total, 0, "nenhum órfão após o erro");
  // O índice parcial é a última barreira: nem o papel da aplicação, escrevendo direto, põe um 2º lote ATIVO no processo.
  const { withTenantRls } = await import("../src/database/rls.js");
  const insertLot = (eventId: string) => withTenantRls(role!.client, tenantId, (tx) => tx.$executeRawUnsafe(
    `INSERT INTO auction_lots (tenant_id, event_id, process_id, created_by, updated_by) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $4::uuid)`,
    tenantId, eventId, processId, actor.userId));
  await assert.rejects(insertLot(secondEvent.event.id), (error: unknown) =>
    /auction_lots_one_active_process_key/.test(String((error as Error).message) + JSON.stringify(error)));
  // Cancelado o 1º certame, o lote dele vira histórico e o processo entra no 2º (as duas linhas coexistem).
  await service.cancel(actor, event.event.id, { expectedVersion: 1, reason: "Certame suspenso" });
  const moved = await service.addLot(actor, secondEvent.event.id, body);
  assert.equal(moved.created, true);
  const history = await admin.$queryRawUnsafe<Array<{ status: string; n: number }>>(
    "SELECT status, count(*)::int AS n FROM auction_lots WHERE tenant_id = $1::uuid AND process_id = $2::uuid GROUP BY status ORDER BY status",
    tenantId, processId,
  );
  assert.deepEqual(history, [{ status: "CANCELLED", n: 1 }, { status: "PLANNED", n: 1 }]);
});

test("T-11 -db: auditoria da rota grava só ids e versão, nunca corpo, organização forjada ou segredo", async () => {
  const { service, createTenant, seedProcess, seedUser, eventFields } = await fixture();
  const tenantId = await createTenant();
  const actorId = await seedUser(tenantId);
  const forged = randomUUID();
  const sentinels = { tenant_id: forged, token: "secret-sentinel", bucket: "secret-bucket", storage_key: "secret-key", appraisal_amount: "999.99" };
  const processId = await seedProcess(tenantId);
  const ids = await withRoute(service, async (call) => {
    const created = await call("POST", "", tenantId, actorId, { ...eventFields(tenantId), name: "Auditado", auction_on: "2099-12-20", client_action_id: randomUUID(), ...sentinels });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const eventId = String(created.body.id);
    assert.equal((await call("PATCH", `/${eventId}`, tenantId, actorId, { expectedVersion: 1, name: "Auditado 2", ...sentinels })).status, 200);
    const lot = await call("POST", `/${eventId}/lots`, tenantId, actorId, { classification: "CONSERVED", process_id: processId, ...sentinels });
    assert.equal(lot.status, 201, JSON.stringify(lot.body));
    assert.equal((await call("POST", `/${eventId}/cancel`, tenantId, actorId, { expectedVersion: 2, reason: "Encerrado", ...sentinels })).status, 200);
    return { eventId, lotId: String(lot.body.id) };
  });
  const rows = await admin.$queryRawUnsafe<Array<{ tenant_id: string; actor_user_id: string; action: string; entity: string; entity_id: string; metadata: unknown }>>(
    "SELECT tenant_id::text, actor_user_id::text, action, entity, entity_id::text, metadata FROM audit_logs WHERE tenant_id = $1::uuid AND action LIKE 'auction.event.%' ORDER BY created_at, action",
    tenantId,
  );
  assert.deepEqual(rows.map((row) => [row.action, row.entity, row.entity_id]), [
    ["auction.event.created", "auction_event", ids.eventId],
    ["auction.event.updated", "auction_event", ids.eventId],
    ["auction.event.lot_added", "auction_lot", ids.lotId],
    ["auction.event.cancelled", "auction_event", ids.eventId],
  ]);
  for (const row of rows) {
    assert.equal(row.tenant_id, tenantId);
    assert.equal(row.actor_user_id, actorId);
  }
  const forgedRows = await admin.$queryRawUnsafe<Array<{ n: number }>>("SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = $1::uuid", forged);
  assert.equal(forgedRows[0].n, 0);
  const json = JSON.stringify(rows.map((row) => row.metadata));
  for (const hidden of [forged, "secret-sentinel", "secret-bucket", "secret-key", "999.99", "Auditado", "Encerrado", processId])
    assert.equal(json.includes(hidden), false, hidden);
});

test("T-04 -db: route 409 on effective sale leaves event, change, lot and outbox unchanged", async () => {
  const { service, createTenant, seedProcess, seedUser, eventFields } = await fixture();
  const tenantId = await createTenant();
  const userId = await seedUser(tenantId);
  const actor = { tenantId, userId, roles: ["tenant_admin"], permissions: [] } as const;
  const processId = await seedProcess(tenantId);
  const created = await service.create(actor, { ...eventFields(tenantId), name: "Evento vendido", auction_on: "2099-12-20", client_action_id: randomUUID() });
  await service.addLot(actor, created.event.id, { classification: "CONSERVED", process_id: processId });
  await admin.$executeRawUnsafe(
    "INSERT INTO auction_attempts (tenant_id, process_id, round_number, outcome, sold_amount) VALUES ($1::uuid,$2::uuid,1,'SOLD',100::numeric)",
    tenantId, processId,
  );
  const snapshot = async () => admin.$queryRawUnsafe<Array<{ event_status: string; changes: number; lots: number; outbox: number }>>(
    `SELECT e.status AS event_status,
      (SELECT count(*)::int FROM auction_event_changes WHERE tenant_id = $1::uuid AND event_id = e.id) AS changes,
      (SELECT count(*)::int FROM auction_lots WHERE tenant_id = $1::uuid AND event_id = e.id AND status='PLANNED') AS lots,
      (SELECT count(*)::int FROM impound_outbox_events WHERE tenant_id = $1::uuid) AS outbox
     FROM auction_events e WHERE e.tenant_id = $1::uuid AND e.id = $2::uuid`, tenantId, created.event.id,
  );
  const before = await snapshot();
  await withRoute(service, async (call) => {
    const response = await call("POST", `/${created.event.id}/cancel`, tenantId, actor.userId, { expectedVersion: 1, reason: "Cancelar" });
    assert.equal(response.status, 409, JSON.stringify(response.body));
    assert.deepEqual(await snapshot(), before);
  });
});

test("T-01 -db: replay idempotente devolve um ID e uma linha change", async () => {
  const { service, createTenant, seedUser, eventFields } = await fixture();
  const tenantId = await createTenant();
  const actor = { tenantId, userId: await seedUser(tenantId), roles: ["tenant_admin"], permissions: [] } as const;
  const body = { ...eventFields(tenantId), name: "Certame", auction_on: "2099-12-20", client_action_id: randomUUID() };
  const first = await service.create(actor, body);
  const second = await service.create(actor, body);
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.event.id, first.event.id);
  const rows = await admin.$queryRawUnsafe<Array<{ n: number }>>(
    "SELECT count(*)::int AS n FROM auction_event_changes WHERE tenant_id = $1::uuid AND event_id = $2::uuid", actor.tenantId, first.event.id,
  );
  assert.equal(rows[0].n, 1);
  const raceBody = { ...eventFields(tenantId), name: "Certame concorrente", auction_on: "2099-12-21", client_action_id: randomUUID() };
  const race = await Promise.all([service.create(actor, raceBody), service.create(actor, raceBody), service.create(actor, raceBody)]);
  assert.equal(new Set(race.map((row) => row.event.id)).size, 1);
  assert.equal(race.filter((row) => row.created).length, 1);
  const raced = await admin.$queryRawUnsafe<Array<{ events: number; changes: number }>>(
    `SELECT (SELECT count(*)::int FROM auction_events WHERE tenant_id = $1::uuid AND client_action_id = $2::uuid) AS events,
      (SELECT count(*)::int FROM auction_event_changes WHERE tenant_id = $1::uuid AND event_id = $3::uuid) AS changes`,
    actor.tenantId, raceBody.client_action_id, race[0].event.id,
  );
  assert.deepEqual(raced, [{ events: 1, changes: 1 }]);
});

test("T-03 -db: UPDATE com versão concorrente grava só uma emenda (barreira causal)", async () => {
  const { service, createTenant, seedUser, eventFields } = await fixture();
  const tenantId = await createTenant();
  const actor = { tenantId, userId: await seedUser(tenantId), roles: ["tenant_admin"], permissions: [] } as const;
  const created = await service.create(actor, { ...eventFields(tenantId), name: "Original", auction_on: "2099-12-20", client_action_id: randomUUID() });
  const { Client } = (await import("pg")) as unknown as { Client: new (options: { connectionString: string }) => {
    connect(): Promise<void>; query(sql: string, values?: unknown[]): Promise<unknown>; end(): Promise<void> } };
  // A barreira: o admin segura a linha; as duas edições leem a versão 1 e param no UPDATE até ele soltar.
  const holder = new Client({ connectionString: connectionString! });
  await holder.connect();
  await holder.query("BEGIN");
  await holder.query("SELECT id FROM auction_events WHERE id = $1::uuid FOR UPDATE", [created.event.id]);
  const both = Promise.allSettled([
    service.update(actor, created.event.id, { expectedVersion: 1, name: "Corrigido A" }),
    service.update(actor, created.event.id, { expectedVersion: 1, name: "Corrigido B" }),
  ]);
  const deadline = Date.now() + 10_000;
  let waiting = 0;
  while (Date.now() < deadline) {
    const rows = await admin.$queryRawUnsafe<Array<{ n: number }>>(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = $1 AND wait_event_type = 'Lock' AND query ILIKE '%auction_events%'", role!.roleName,
    );
    waiting = rows[0].n;
    if (waiting >= 2) break;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  await holder.query("ROLLBACK");
  await holder.end();
  assert.equal(waiting, 2, "as duas edições leram a versão 1 e esperaram no UPDATE");
  const results = await both;
  assert.deepEqual(results.map((row) => row.status).sort(), ["fulfilled", "rejected"]);
  const rejected = results.find((row) => row.status === "rejected") as PromiseRejectedResult;
  assert.equal((rejected.reason as { statusCode?: number }).statusCode, 409);
  const detail = await service.get(actor, created.event.id);
  assert.equal(detail.event.version, 2);
  assert.equal(detail.changes.length, 2);
  assert.deepEqual(detail.changes.map((row) => row.version), [1, 2]);
});

test("T-03/T-04 -db: falha entre evento e trilha desfaz tudo pela rota (PATCH e cancelamento)", async () => {
  const { service, createTenant, seedProcess, seedUser, eventFields } = await fixture();
  const tenantId = await createTenant();
  const actorId = await seedUser(tenantId);
  const actor = { tenantId, userId: actorId, roles: ["tenant_admin"], permissions: [] } as const;
  const processId = await seedProcess(tenantId);
  const created = await service.create(actor, { ...eventFields(tenantId), name: "Atômico", auction_on: "2099-12-20", client_action_id: randomUUID() });
  await service.addLot(actor, created.event.id, { classification: "CONSERVED", process_id: processId });
  // Injeção causal: a versão 2 da trilha já existe, então gravar a trilha da edição viola a unicidade DEPOIS de o evento
  // ter sido escrito na mesma transação.
  await admin.$executeRawUnsafe(
    "INSERT INTO auction_event_changes (tenant_id, event_id, version, actor_id, reason) VALUES ($1::uuid, $2::uuid, 2, $3::uuid, 'injeção')",
    tenantId, created.event.id, actorId,
  );
  const lots = async () => admin.$queryRawUnsafe<Array<{ status: string }>>(
    "SELECT status FROM auction_lots WHERE tenant_id = $1::uuid AND event_id = $2::uuid", tenantId, created.event.id,
  );
  await withRoute(service, async (call) => {
    const patched = await call("PATCH", `/${created.event.id}`, tenantId, actorId, { expectedVersion: 1, name: "Não pode ficar" });
    assert.ok(patched.status >= 400, JSON.stringify(patched));
    assert.deepEqual(await eventRow(tenantId, created.event.id), { status: "DRAFT", version: 1, name: "Atômico" });
    const cancelled = await call("POST", `/${created.event.id}/cancel`, tenantId, actorId, { expectedVersion: 1, reason: "Não pode ficar" });
    assert.ok(cancelled.status >= 400, JSON.stringify(cancelled));
    assert.deepEqual(await eventRow(tenantId, created.event.id), { status: "DRAFT", version: 1, name: "Atômico" });
    assert.deepEqual(await lots(), [{ status: "PLANNED" }]);
  });
});

test("T-03 -db: linked published edict publishes event in the same transaction", async () => {
  const { service, createTenant, seedProcess, seedUser, eventFields } = await fixture();
  const tenantId = await createTenant();
  const actor = { tenantId, userId: await seedUser(tenantId), roles: ["tenant_admin"], permissions: [] } as const;
  const processId = await seedProcess(tenantId);
  const created = await service.create(actor, { ...eventFields(tenantId), name: "Edital vinculado", auction_on: "2099-12-20", client_action_id: randomUUID() });
  const { RlsPrismaAuctionRepository } = await import("../src/modules/auction/auction-prisma.repository.js");
  const auction = new RlsPrismaAuctionRepository(role!.client);
  const result = await auction.registerEdictAtomic({ tenantId, processId, eventId: created.event.id, roundNumber: 1,
    classification: "CONSERVED", edictReference: "EDITAL-01", publishedAt: new Date("2026-12-10T12:00:00Z"),
    actorId: undefined, occurredAt: new Date("2026-12-10T12:00:00Z") });
  assert.equal(result.created, true);
  const detail = await service.get(actor, created.event.id);
  assert.equal(detail.event.status, "PUBLISHED");
  assert.equal(detail.event.version, 2);
  assert.equal(detail.changes.length, 2);
  const linked = await admin.$queryRawUnsafe<Array<{ event_id: string }>>(
    "SELECT event_id FROM auction_edicts WHERE tenant_id = $1::uuid AND process_id = $2::uuid", tenantId, processId,
  );
  assert.equal(linked[0].event_id, created.event.id);
  await assert.rejects(service.update(actor, created.event.id, { expectedVersion: 2, name: "Sem motivo" }),
    (error: unknown) => (error as { statusCode?: number }).statusCode === 422);
  const amended = await service.update(actor, created.event.id, { expectedVersion: 2, name: "Nome corrigido", reason: "Correção de edital" });
  assert.equal(amended.version, 3);
  assert.equal((await service.get(actor, created.event.id)).changes.length, 3);
});

test("T-05 -db: RLS and tenant predicate hide two foreign tenants", async () => {
  const { service, createTenant, seedProcess, seedUser, eventFields } = await fixture();
  const ids = await Promise.all([createTenant(), createTenant(), createTenant()]);
  const userIds = await Promise.all(ids.map((tenantId) => seedUser(tenantId)));
  const actors = ids.map((tenantId, index) => ({ tenantId, userId: userIds[index], roles: ["tenant_admin"], permissions: [] } as const));
  const created = await service.create(actors[0], { ...eventFields(ids[0]), name: "Privado", auction_on: "2099-12-20", client_action_id: randomUUID(), tenant_id: ids[1] });
  const processA = await seedProcess(ids[0]);
  await service.addLot(actors[0], created.event.id, { classification: "CONSERVED", process_id: processA });
  const branchA = await admin.$queryRawUnsafe<Array<{ id: string }>>(
    "INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial A', $2) RETURNING id", ids[0], `F${randomUUID().slice(0, 8)}`,
  );
  const is404 = (error: unknown) => (error as { statusCode?: number }).statusCode === 404;
  for (const other of actors.slice(1)) {
    assert.equal((await service.list(other, { includeCancelled: "true" })).total, 0);
    await assert.rejects(service.get(other, created.event.id), is404);
    await assert.rejects(service.update(other, created.event.id, { expectedVersion: 1, name: "Invasão" }), is404);
    await assert.rejects(service.cancel(other, created.event.id, { expectedVersion: 1, reason: "Invasão" }), is404);
    await assert.rejects(service.addLot(other, created.event.id, { classification: "CONSERVED", process_id: processA }), is404);
    await assert.rejects(service.listLots(other, created.event.id, {}), is404);
    const own = await service.create(other, { ...eventFields(other.tenantId), name: "Próprio", auction_on: "2099-12-20", client_action_id: randomUUID() });
    await assert.rejects(service.addLot(other, own.event.id, { classification: "CONSERVED", process_id: processA }), is404);
    await assert.rejects(service.create(other, { ...eventFields(other.tenantId), name: "Filial alheia", auction_on: "2099-12-20", branch_id: branchA[0].id, client_action_id: randomUUID() }), is404);
    await assert.rejects(service.update(other, own.event.id, { expectedVersion: 1, branch_id: branchA[0].id }), is404);
  }
  const rows = await admin.$queryRawUnsafe<Array<{ tenant_id: string; n: number }>>(
    "SELECT tenant_id::text, count(*)::int AS n FROM auction_events WHERE tenant_id = ANY($1::uuid[]) GROUP BY tenant_id ORDER BY tenant_id", ids,
  );
  assert.deepEqual(rows, ids.map((tenantId) => ({ tenant_id: tenantId, n: 1 })).sort((a, b) => a.tenant_id.localeCompare(b.tenant_id)));
  assert.deepEqual(await eventRow(ids[0], created.event.id), { status: "DRAFT", version: 1, name: "Privado" });
  assert.equal((await service.list(actors[0], {})).total, 1);
  const withBranch = await service.create(actors[0], { ...eventFields(ids[0]), name: "Com filial", auction_on: "2099-12-20", branch_id: branchA[0].id, client_action_id: randomUUID() });
  assert.equal(withBranch.event.branchId, branchA[0].id);
});

test("T-02 -db: busca, ordem, paginação e contagem de lotes no Postgres", async () => {
  const { repo, service, createTenant, seedProcess, seedUser, eventFields } = await fixture();
  const tenantId = await createTenant();
  const userId = await seedUser(tenantId);
  const actor = { tenantId, userId, roles: ["tenant_admin"], permissions: [] } as const;
  const created = [];
  for (const [index, auctionOn] of ["2099-12-03", "2099-12-01", "2099-12-02", "2099-11-30", "2099-12-05", "2099-12-04"].entries()) {
    const name = `Certame ${index}`;
    if (index === 2) {
      created.push(await service.create(actor, { ...eventFields(tenantId), name, auction_on: auctionOn,
        edict_on: "2099-11-02", classification: "UNRECOVERABLE", client_action_id: randomUUID() }));
    } else {
      // Registros legados mantêm edital nulo para provar a ordenação nas duas direções.
      created.push(await repo.create(tenantId, userId, randomUUID(), { name,
        branchId: eventFields(tenantId).branch_id, auctionOn: new Date(auctionOn), edictOn: null,
        classification: null, legacyClassificationLabel: null }));
    }
  }
  await service.addLot(actor, created[1].event.id, { classification: "CONSERVED", process_id: await seedProcess(tenantId) });
  await service.addLot(actor, created[1].event.id, { classification: "CONSERVED", process_id: await seedProcess(tenantId) });
  const names = async (query: Record<string, string>) => (await service.list(actor, query)).items.map((row) => row.event.name);
  assert.deepEqual(await names({ search: "Certame 4" }), ["Certame 4"]);
  assert.deepEqual(await names({ search: created[3].event.id }), ["Certame 3"]);
  assert.deepEqual(await names({ search: "2099-11-02" }), ["Certame 2"]);
  assert.deepEqual(await names({ search: "2099-12-05" }), ["Certame 4"]);
  assert.deepEqual(await names({ search: "unrecoverable" }), ["Certame 2"]);
  assert.deepEqual(await names({ search: "nada casa" }), []);
  assert.deepEqual(await names({ sort: "auction_on", order: "asc" }), ["Certame 3", "Certame 1", "Certame 2", "Certame 0", "Certame 5", "Certame 4"]);
  assert.deepEqual(await names({ sort: "name", order: "desc", page: "2", limit: "4" }), ["Certame 1", "Certame 0"]);
  assert.deepEqual((await names({ sort: "edict_on", order: "desc" }))[0], "Certame 2");
  assert.deepEqual((await names({ sort: "edict_on", order: "asc" }))[0], "Certame 2");
  const listed = await service.list(actor, { search: "Certame 1" });
  assert.equal(listed.total, 1);
  assert.equal(listed.items[0].lotCount, 2);
  assert.equal((await service.list(actor, { limit: "2" })).total, 6);
});

test("T-06 -db: FORCE, policies, indexes, trigger and app role are exact", async () => {
  const { repo, createTenant } = await fixture();
  const posture = await role!.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
    "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
  );
  assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
  const tables = await admin.$queryRawUnsafe<Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>>(
    "SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname IN ('auction_events','auction_event_changes','auction_lots') ORDER BY relname",
  );
  assert.deepEqual(tables.map((row) => [row.relname, row.relrowsecurity, row.relforcerowsecurity]), [
    ["auction_event_changes", true, true], ["auction_events", true, true], ["auction_lots", true, true],
  ]);
  const indexes = await admin.$queryRawUnsafe<Array<{ indexname: string; indexdef: string }>>(
    `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname='public' AND
      (indexname LIKE 'auction_events_%' OR indexname LIKE 'auction_event_changes_%' OR indexname LIKE 'auction_lots_%'
       OR indexname='auction_edicts_tenant_id_event_id_idx') ORDER BY indexname`,
  );
  const indexDefinitions = Object.fromEntries(indexes.map(({ indexname, indexdef }) => [indexname, indexdef]));
  assert.deepEqual(indexDefinitions, {
    auction_edicts_tenant_id_event_id_idx: "CREATE INDEX auction_edicts_tenant_id_event_id_idx ON public.auction_edicts USING btree (tenant_id, event_id)",
    auction_event_changes_pkey: "CREATE UNIQUE INDEX auction_event_changes_pkey ON public.auction_event_changes USING btree (id)",
    auction_event_changes_tenant_id_event_id_created_at_idx: "CREATE INDEX auction_event_changes_tenant_id_event_id_created_at_idx ON public.auction_event_changes USING btree (tenant_id, event_id, created_at)",
    auction_event_changes_tenant_id_event_id_version_key: "CREATE UNIQUE INDEX auction_event_changes_tenant_id_event_id_version_key ON public.auction_event_changes USING btree (tenant_id, event_id, version)",
    auction_event_changes_tenant_id_id_key: "CREATE UNIQUE INDEX auction_event_changes_tenant_id_id_key ON public.auction_event_changes USING btree (tenant_id, id)",
    auction_events_pkey: "CREATE UNIQUE INDEX auction_events_pkey ON public.auction_events USING btree (id)",
    auction_events_tenant_id_branch_id_idx: "CREATE INDEX auction_events_tenant_id_branch_id_idx ON public.auction_events USING btree (tenant_id, branch_id)",
    auction_events_tenant_id_created_by_client_action_id_key: "CREATE UNIQUE INDEX auction_events_tenant_id_created_by_client_action_id_key ON public.auction_events USING btree (tenant_id, created_by, client_action_id)",
    auction_events_tenant_id_id_key: "CREATE UNIQUE INDEX auction_events_tenant_id_id_key ON public.auction_events USING btree (tenant_id, id)",
    auction_events_tenant_id_status_auction_on_idx: "CREATE INDEX auction_events_tenant_id_status_auction_on_idx ON public.auction_events USING btree (tenant_id, status, auction_on)",
    auction_lots_event_lot_number_key: "CREATE UNIQUE INDEX auction_lots_event_lot_number_key ON public.auction_lots USING btree (tenant_id, event_id, lot_number) WHERE ((lot_number IS NOT NULL) AND (withdrawn_at IS NULL))",
    auction_lots_one_active_process_key: "CREATE UNIQUE INDEX auction_lots_one_active_process_key ON public.auction_lots USING btree (tenant_id, process_id) WHERE ((status = 'PLANNED'::text) AND (withdrawn_at IS NULL))",
    auction_lots_pkey: "CREATE UNIQUE INDEX auction_lots_pkey ON public.auction_lots USING btree (id)",
    auction_lots_tenant_id_event_id_process_id_idx: "CREATE INDEX auction_lots_tenant_id_event_id_process_id_idx ON public.auction_lots USING btree (tenant_id, event_id, process_id)",
    auction_lots_tenant_id_id_key: "CREATE UNIQUE INDEX auction_lots_tenant_id_id_key ON public.auction_lots USING btree (tenant_id, id)",
    auction_lots_tenant_id_process_id_idx: "CREATE INDEX auction_lots_tenant_id_process_id_idx ON public.auction_lots USING btree (tenant_id, process_id)",
  });
  const policies = await admin.$queryRawUnsafe<Array<{ tablename: string; policyname: string; qual: string; with_check: string }>>(
    "SELECT tablename, policyname, qual, with_check FROM pg_policies WHERE tablename IN ('auction_events','auction_event_changes','auction_lots') ORDER BY tablename",
  );
  const policyExpression = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
  assert.deepEqual(policies, ["auction_event_changes", "auction_events", "auction_lots"].map((tablename) => ({
    tablename, policyname: `${tablename}_tenant_isolation`, qual: policyExpression, with_check: policyExpression,
  })));
  const constraints = await admin.$queryRawUnsafe<Array<{ conname: string; definition: string }>>(
    `SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE conrelid IN ('auction_events'::regclass,'auction_event_changes'::regclass,'auction_lots'::regclass,'auction_edicts'::regclass)
        AND (conname LIKE 'auction_events_%' OR conname LIKE 'auction_event_changes_%' OR conname LIKE 'auction_lots_%'
          OR conname='auction_edicts_tenant_id_event_id_fkey') ORDER BY conname`,
  );
  assert.deepEqual(Object.fromEntries(constraints.map(({ conname, definition }) => [conname, definition])), {
    auction_edicts_tenant_id_event_id_fkey: "FOREIGN KEY (tenant_id, event_id) REFERENCES auction_events(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
    auction_event_changes_pkey: "PRIMARY KEY (id)",
    auction_event_changes_tenant_id_event_id_fkey: "FOREIGN KEY (tenant_id, event_id) REFERENCES auction_events(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
    auction_event_changes_tenant_id_fkey: "FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE CASCADE ON DELETE RESTRICT",
    auction_event_changes_version_chk: "CHECK ((version >= 1))",
    auction_events_name_chk: "CHECK (((length(name) >= 1) AND (length(name) <= 50)))",
    auction_events_pkey: "PRIMARY KEY (id)",
    auction_events_status_chk: "CHECK ((status = ANY (ARRAY['DRAFT'::text, 'PUBLISHED'::text, 'CANCELLED'::text])))",
    auction_events_tenant_id_branch_id_fkey: "FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
    auction_events_tenant_id_fkey: "FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE CASCADE ON DELETE RESTRICT",
    auction_events_version_chk: "CHECK ((version >= 1))",
    // M06-02a (20261208120000_add_auction_lot_balance_snapshot): duas CHECKs nominais do saldo congelado do lote; nada além delas.
    auction_lots_balance_as_of_source_ck: "CHECK (((balance_as_of_source IS NULL) OR (balance_as_of_source = ANY (ARRAY['requested'::text, 'frozen'::text, 'now'::text]))))",
    auction_lots_balance_snapshot_nonnegative_ck: 'CHECK (((balance_snapshot IS NULL) OR (balance_snapshot >= (0)::numeric)))',
    // Trem AE (20270117050500_auction_lot_close_reason): CHECK do encerramento do lote por deserto; nada além dela.
    auction_lots_close_reason_chk: "CHECK ((((close_reason IS NULL) AND (closed_at IS NULL)) OR ((close_reason IS NOT NULL) AND (close_reason = 'DESERTED'::text) AND (closed_at IS NOT NULL) AND (status = 'CANCELLED'::text))))",
    auction_lots_pkey: "PRIMARY KEY (id)",
    // Trem AF (20270117092200_auction_return_sole_and_sent_outside): CHECK do lote enviado por fora, tudo ou nada; nada além dela.
    auction_lots_sent_outside_chk: "CHECK ((num_nonnulls(sent_outside_on, sent_outside_reason, sent_outside_by, sent_outside_at) = ANY (ARRAY[0, 4])))",
    auction_lots_status_chk: "CHECK ((status = ANY (ARRAY['PLANNED'::text, 'CANCELLED'::text])))",
    auction_lots_tenant_id_event_id_fkey: "FOREIGN KEY (tenant_id, event_id) REFERENCES auction_events(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
    auction_lots_tenant_id_fkey: "FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON UPDATE CASCADE ON DELETE RESTRICT",
    auction_lots_tenant_id_process_id_fkey: "FOREIGN KEY (tenant_id, process_id) REFERENCES impound_processes(tenant_id, id) ON UPDATE CASCADE ON DELETE RESTRICT",
  });
  const trigger = await admin.$queryRawUnsafe<Array<{ definition: string }>>(
    "SELECT pg_get_triggerdef(oid) AS definition FROM pg_trigger WHERE tgname='auction_event_changes_block_mutation'",
  );
  assert.equal(trigger[0]?.definition, "CREATE TRIGGER auction_event_changes_block_mutation BEFORE DELETE OR UPDATE ON public.auction_event_changes FOR EACH ROW EXECUTE FUNCTION auction_event_changes_block_mutation()");
  const functions = await admin.$queryRawUnsafe<Array<{ definition: string }>>(
    "SELECT pg_get_functiondef('auction_event_changes_block_mutation()'::regprocedure) AS definition",
  );
  assert.equal(functions[0]?.definition.replace(/\r\n/g, "\n").trim(), `CREATE OR REPLACE FUNCTION public.auction_event_changes_block_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  RAISE EXCEPTION 'auction_event_changes are append-only' USING ERRCODE = 'restrict_violation';
END;
$function$`);
  const tenantId = await createTenant();
  const actorId = randomUUID();
  const inserted = await repo.create(tenantId, actorId, randomUUID(), { branchId: null, name: "Trilha", auctionOn: new Date("2026-12-20"), edictOn: null, classification: null, legacyClassificationLabel: null });
  const change = (await repo.changes(tenantId, inserted.event.id))[0];
  const { withTenantRls } = await import("../src/database/rls.js");
  const appendOnly = (error: unknown) => /append-only/.test(String((error as Error).message)) && /23001|restrict_violation/.test(JSON.stringify(error) + String((error as Error).message));
  await assert.rejects(withTenantRls(role!.client, tenantId, (tx) =>
    tx.$executeRawUnsafe("UPDATE auction_event_changes SET reason = 'x' WHERE tenant_id = $1::uuid AND id = $2::uuid", tenantId, change.id)), appendOnly);
  await assert.rejects(withTenantRls(role!.client, tenantId, (tx) =>
    tx.$executeRawUnsafe("DELETE FROM auction_event_changes WHERE tenant_id = $1::uuid AND id = $2::uuid", tenantId, change.id)), appendOnly);
  assert.deepEqual((await repo.changes(tenantId, inserted.event.id))[0], change);
});
