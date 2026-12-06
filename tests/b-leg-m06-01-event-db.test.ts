import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("T-01/T-03/T-05/T-06 require DATABASE_URL");

const [{ PrismaPg }, { PrismaClient }] = await Promise.all([import("@prisma/adapter-pg"), import("@prisma/client")]);
const admin = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
let role: EphemeralRole | undefined;
const tenants: string[] = [];

async function fixture() {
  role ??= await createEphemeralRole(admin, connectionString!);
  const [{ RlsPrismaAuctionEventRepository }, { AuctionEventService }] = await Promise.all([
    import("../src/modules/auction/auction-prisma.repository.js"),
    import("../src/modules/auction/auction.service.js"),
  ]);
  const repo = new RlsPrismaAuctionEventRepository(role.client);
  const service = new AuctionEventService(repo);
  const createTenant = async () => {
    const slug = `m0601a-${randomUUID()}`;
    const rows = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id", slug,
    );
    tenants.push(rows[0].id);
    return rows[0].id;
  };
  const seedProcess = async (tenantId: string) => {
    const profile = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      "INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT') RETURNING id", tenantId,
    );
    const process = await admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO impound_processes (tenant_id, profile_id, origin_authority, vehicle_unidentified, unidentified_reason, status,
        entered_at, custody_seq_head, custody_hash_head)
       VALUES ($1::uuid, $2::uuid, 'Autoridade', true, 'Sem identificação', 'ACTIVE_CUSTODY', now(), 0, NULL) RETURNING id`,
      tenantId, profile[0].id,
    );
    return process[0].id;
  };
  return { repo, service, createTenant, seedProcess };
}

after(async () => {
  if (tenants.length) await admin.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
    await tx.$executeRawUnsafe("DELETE FROM auction_event_changes WHERE tenant_id = ANY($1::uuid[])", tenants);
    await tx.$executeRawUnsafe("DELETE FROM auction_edicts WHERE tenant_id = ANY($1::uuid[])", tenants);
    await tx.$executeRawUnsafe("DELETE FROM auction_lots WHERE tenant_id = ANY($1::uuid[])", tenants);
    await tx.$executeRawUnsafe("DELETE FROM auction_events WHERE tenant_id = ANY($1::uuid[])", tenants);
    await tx.$executeRawUnsafe("DELETE FROM auction_attempts WHERE tenant_id = ANY($1::uuid[])", tenants);
    await tx.$executeRawUnsafe("DELETE FROM custody_events WHERE tenant_id = ANY($1::uuid[])", tenants);
    await tx.$executeRawUnsafe("DELETE FROM impound_outbox_events WHERE tenant_id = ANY($1::uuid[])", tenants);
    await tx.$executeRawUnsafe("DELETE FROM impound_processes WHERE tenant_id = ANY($1::uuid[])", tenants);
    await tx.$executeRawUnsafe("DELETE FROM jurisdiction_profiles WHERE tenant_id = ANY($1::uuid[])", tenants);
    await tx.$executeRawUnsafe("DELETE FROM audit_logs WHERE tenant_id = ANY($1::uuid[])", tenants);
    await tx.$executeRawUnsafe("DELETE FROM tenants WHERE id = ANY($1::uuid[])", tenants);
  });
  await role?.drop();
  await admin.$disconnect();
});

test("T-08 -db: two concurrent lot links make one active row", async () => {
  const { service, createTenant, seedProcess } = await fixture();
  const tenantId = await createTenant();
  const actor = { tenantId, userId: randomUUID(), roles: ["tenant_admin"], permissions: [] } as const;
  const processId = await seedProcess(tenantId);
  const event = await service.create(actor, { name: "Evento lote", auction_on: "2026-12-20", client_action_id: randomUUID() });
  const body = { process_id: processId, classification: "CONSERVED" };
  const results = await Promise.all([service.addLot(actor, event.event.id, body), service.addLot(actor, event.event.id, body)]);
  assert.deepEqual(results.map((row) => row.created).sort(), [false, true]);
  assert.equal(results[0].lot.id, results[1].lot.id);
  assert.equal((await service.listLots(actor, event.event.id, {})).total, 1);
  const secondEvent = await service.create(actor, { name: "Outro evento", auction_on: "2026-12-20", client_action_id: randomUUID() });
  await assert.rejects(service.addLot(actor, secondEvent.event.id, body), (error: unknown) => (error as { statusCode?: number }).statusCode === 409);
});

test("T-04 -db: route 409 on effective sale leaves event, change, lot and outbox unchanged", async () => {
  const { service, createTenant, seedProcess } = await fixture();
  const tenantId = await createTenant();
  const actor = { tenantId, userId: randomUUID(), roles: ["tenant_admin"], permissions: [] } as const;
  const processId = await seedProcess(tenantId);
  const created = await service.create(actor, { name: "Evento vendido", auction_on: "2026-12-20", client_action_id: randomUUID() });
  await service.addLot(actor, created.event.id, { process_id: processId });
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
  const [{ default: express }, { attachAuthenticatedActor }, { createAuctionRouter }] = await Promise.all([
    import("express"),
    import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    import("../src/modules/auction/auction.routes.js"),
  ]);
  const app = express();
  app.use(express.json());
  app.use("/api/v1", attachAuthenticatedActor(), createAuctionRouter(undefined, undefined, async () => service));
  const server: Server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const response = await fetch(`${base}/api/v1/auction-events/${created.event.id}/cancel`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": actor.userId,
        "x-role": "tenant_admin", "x-permissions": "screen:patios.auctions,auction:manage,impound:read",
        "x-screen-path": "/patios/leiloes" },
      body: JSON.stringify({ expectedVersion: 1, reason: "Cancelar" }),
    });
    assert.equal(response.status, 409, await response.text());
    assert.deepEqual(await snapshot(), before);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("T-01 -db: replay idempotente devolve um ID e uma linha change", async () => {
  const { service, createTenant } = await fixture();
  const actor = { tenantId: await createTenant(), userId: randomUUID(), roles: ["tenant_admin"], permissions: [] } as const;
  const body = { name: "Certame", auction_on: "2026-12-20", client_action_id: randomUUID() };
  const first = await service.create(actor, body);
  const second = await service.create(actor, body);
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.event.id, first.event.id);
  const rows = await admin.$queryRawUnsafe<Array<{ n: number }>>(
    "SELECT count(*)::int AS n FROM auction_event_changes WHERE tenant_id = $1::uuid AND event_id = $2::uuid", actor.tenantId, first.event.id,
  );
  assert.equal(rows[0].n, 1);
});

test("T-03 -db: UPDATE com versão concorrente grava só uma emenda", async () => {
  const { service, createTenant } = await fixture();
  const actor = { tenantId: await createTenant(), userId: randomUUID(), roles: ["tenant_admin"], permissions: [] } as const;
  const created = await service.create(actor, { name: "Original", auction_on: "2026-12-20", client_action_id: randomUUID() });
  const body = { expectedVersion: 1, name: "Corrigido", auction_on: "2026-12-21" };
  const results = await Promise.allSettled([service.update(actor, created.event.id, body), service.update(actor, created.event.id, body)]);
  assert.deepEqual(results.map((row) => row.status).sort(), ["fulfilled", "rejected"]);
  const detail = await service.get(actor, created.event.id);
  assert.equal(detail.event.version, 2);
  assert.equal(detail.changes.length, 2);
});

test("T-03 -db: linked published edict publishes event in the same transaction", async () => {
  const { service, createTenant, seedProcess } = await fixture();
  const tenantId = await createTenant();
  const actor = { tenantId, userId: randomUUID(), roles: ["tenant_admin"], permissions: [] } as const;
  const processId = await seedProcess(tenantId);
  const created = await service.create(actor, { name: "Edital vinculado", auction_on: "2026-12-20", client_action_id: randomUUID() });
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
  const { service, createTenant } = await fixture();
  const ids = await Promise.all([createTenant(), createTenant(), createTenant()]);
  const actorId = randomUUID();
  const actors = ids.map((tenantId) => ({ tenantId, userId: actorId, roles: ["tenant_admin"], permissions: [] } as const));
  const created = await service.create(actors[0], { name: "Privado", auction_on: "2026-12-20", client_action_id: randomUUID(), tenant_id: ids[1] });
  for (const other of actors.slice(1)) {
    assert.equal((await service.list(other, {})).total, 0);
    await assert.rejects(service.get(other, created.event.id), (error: unknown) => (error as { statusCode?: number }).statusCode === 404);
  }
  assert.equal((await service.list(actors[0], {})).total, 1);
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
    auction_lots_one_active_process_key: "CREATE UNIQUE INDEX auction_lots_one_active_process_key ON public.auction_lots USING btree (tenant_id, process_id) WHERE (status = 'PLANNED'::text)",
    auction_lots_pkey: "CREATE UNIQUE INDEX auction_lots_pkey ON public.auction_lots USING btree (id)",
    auction_lots_tenant_id_event_id_process_id_key: "CREATE UNIQUE INDEX auction_lots_tenant_id_event_id_process_id_key ON public.auction_lots USING btree (tenant_id, event_id, process_id)",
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
    auction_lots_pkey: "PRIMARY KEY (id)",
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
  await assert.rejects(withTenantRls(role!.client, tenantId, (tx) =>
    tx.$executeRawUnsafe("UPDATE auction_event_changes SET reason = 'x' WHERE tenant_id = $1::uuid AND id = $2::uuid", tenantId, change.id)));
  await assert.rejects(withTenantRls(role!.client, tenantId, (tx) =>
    tx.$executeRawUnsafe("DELETE FROM auction_event_changes WHERE tenant_id = $1::uuid AND id = $2::uuid", tenantId, change.id)));
  assert.deepEqual((await repo.changes(tenantId, inserted.event.id))[0], change);
});
