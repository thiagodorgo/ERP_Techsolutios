import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { PrismaAuthorityPortalQueueRepository } from "../src/modules/authority/authority-portal-queue.repository.js";
import { PrismaAuthorityUnitRepository } from "../src/modules/authority/authority-unit.repository.js";
import { AuthorityPortalQueueService, type PortalQueueId } from "../src/modules/authority/authority-portal-queue.service.js";
import { AntiAbuse, InMemoryPortalAccessLogRepository, signAuthoritySession } from "../src/modules/portal-shared/index.js";

// Independent contract, deliberately not imported from the implementation.
const queues: Record<PortalQueueId, readonly string[]> = {
  "impound-queue": ["RECEPTION", "ACTIVE_CUSTODY", "AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED", "AUCTIONED"],
  released: ["RELEASED", "RELEASED_FOR_REPAIR"],
  "other-destinations": ["CLOSED", "DIRECT_RECYCLING", "AUCTION_CLOSED"],
  "official-justice": ["JUDICIAL_HOLD"],
};

test("T-05B-D1/D2: dashboard, pagina e SELECT independente por fila e escopo", async (t) => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL de teste é obrigatória");
  const db = createPrismaClient(process.env.DATABASE_URL);
  const suffix = randomUUID();
  const tenants: string[] = [];
  const seedTenant = async (label: string) => {
    const tenant = await db.tenant.create({ data: { name: `Fila ${label} ${suffix}`, slug: `fila-${label}-${suffix}` } });
    tenants.push(tenant.id);
    const [profile] = await db.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
      VALUES (${tenant.id}::uuid, ${label}, 'PUBLIC_AGREEMENT') RETURNING id`;
    return { tenant: tenant.id, profile: profile!.id };
  };
  const unit = async (tenant: string, name: string, parent: string | null) => {
    const [row] = await db.$queryRaw<Array<{ id: string }>>`
      INSERT INTO authority_units (tenant_id, kind, name, parent_unit_id, is_active)
      VALUES (${tenant}::uuid, 'ORGAO', ${name}, ${parent}::uuid, true) RETURNING id`;
    return row!.id;
  };
  let sequence = 0;
  const createProcess = async (owner: { tenant: string; profile: string }, unitId: string | null, status: string) => {
    const code = `T-${suffix}-${sequence++}`;
    const [wo] = await db.$queryRaw<Array<{ id: string }>>`
      INSERT INTO work_orders (tenant_id, code, title, authority_unit_id)
      VALUES (${owner.tenant}::uuid, ${code}, 'Ordem sintetica', ${unitId}::uuid) RETURNING id`;
    const [row] = await db.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes (tenant_id, profile_id, service_order_id, origin_authority, vehicle_unidentified, status, entered_at, vehicle_plate)
      VALUES (${owner.tenant}::uuid, ${owner.profile}::uuid, ${wo!.id}::uuid, 'Autoridade', false, ${status}, now(), 'TST0001') RETURNING id`;
    return row!.id;
  };
  try {
    const a = await seedTenant("a");
    const b = await seedTenant("b");
    const root = await unit(a.tenant, "raiz", null);
    const child = await unit(a.tenant, "filha", root);
    const sibling = await unit(a.tenant, "irma", null);
    const foreign = await unit(b.tenant, "outra", null);
    const expected = new Map<PortalQueueId, string[]>();
    const outside: string[] = [];
    for (const [id, statuses] of Object.entries(queues) as Array<[PortalQueueId, readonly string[]]>) {
      const ids: string[] = [];
      for (const status of statuses) ids.push(await createProcess(a, ids.length % 2 ? child : root, status));
      ids.push(await createProcess(a, child, statuses[0]!));
      expected.set(id, ids);
      outside.push(await createProcess(a, sibling, statuses[0]!), await createProcess(a, null, statuses[0]!), await createProcess(b, foreign, statuses[0]!));
    }
    const credentialId = randomUUID();
    const emptyId = randomUUID();
    const secret = "test-queue-authority-session-secret";
    const service = new AuthorityPortalQueueService({
      tenantId: a.tenant,
      credentials: { async findById(tenant, id) {
        if (tenant !== a.tenant) return undefined;
        if (id === credentialId) return { status: "ACTIVE", authorityUnitId: root };
        if (id === emptyId) return { status: "ACTIVE", authorityUnitId: null };
        return undefined;
      } },
      units: new PrismaAuthorityUnitRepository(db),
      queue: new PrismaAuthorityPortalQueueRepository(db),
      accessLog: new InMemoryPortalAccessLogRepository(),
      antiAbuse: new AntiAbuse({
        ipBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 },
        plateBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 },
        readBucket: { capacity: 1000, refillTokens: 1000, refillIntervalMs: 60_000 },
        baseDifficulty: 2, maxDifficulty: 5, failuresPerStep: 1, failureWindowMs: 60_000,
      }),
      logSecret: "test-queue-log-secret", sessionSecret: secret, minLatencyMs: 0,
    });
    const context = async (id: string, limit: number) => ({
      authorization: `Bearer ${await signAuthoritySession({ credentialId: id }, { secret })}`,
      ip: "127.0.0.1", pagination: { limit, offset: 0 },
    });
    const ctx = await context(credentialId, 1);
    const dashboard = await service.dashboard(ctx);
    assert.equal(dashboard.kind, "ok");
    if (dashboard.kind !== "ok") throw new Error("dashboard indisponível");
    for (const [id, statuses] of Object.entries(queues) as Array<[PortalQueueId, readonly string[]]>) {
      const [count] = await db.$queryRaw<Array<{ total: bigint }>>`
        SELECT count(*)::bigint AS total FROM impound_processes p
        JOIN work_orders w ON w.id = p.service_order_id AND w.tenant_id = p.tenant_id
        WHERE p.tenant_id = ${a.tenant}::uuid AND w.authority_unit_id = ANY(${[root, child]}::uuid[])
          AND p.status = ANY(${statuses}::text[])`;
      const total = Number(count!.total);
      const page = await service.listQueue(ctx, id);
      assert.equal(page.kind, "ok");
      if (page.kind !== "ok") throw new Error("fila indisponível");
      assert.equal(total, expected.get(id)!.length, `${id}: SELECT independente`);
      assert.equal(page.value.total, total, `${id}: total da lista`);
      assert.equal(page.value.items.length, 1, `${id}: limite um`);
      assert.equal(dashboard.value.queues.find((entry) => entry.id === id)?.count, total, `${id}: painel`);
      const all = await service.listQueue(await context(credentialId, 100), id);
      assert.equal(all.kind, "ok");
      if (all.kind !== "ok") throw new Error("fila indisponível");
      assert.deepEqual(new Set(all.value.items.map((row) => row.processId)), new Set(expected.get(id)));
      assert.ok(all.value.items.every((row) => !outside.includes(row.processId)));
      t.diagnostic(`${id}: painel=${total}, lista=${page.value.total}, SELECT=${total}`);
    }
    const empty = await context(emptyId, 1);
    const emptyDashboard = await service.dashboard(empty);
    assert.equal(emptyDashboard.kind, "ok");
    if (emptyDashboard.kind !== "ok") throw new Error("dashboard indisponível");
    assert.ok(emptyDashboard.value.queues.every((entry) => entry.count === 0));
    for (const id of Object.keys(queues) as PortalQueueId[]) {
      const page = await service.listQueue(empty, id);
      assert.equal(page.kind, "ok");
      if (page.kind !== "ok") throw new Error("fila indisponível");
      assert.equal(page.value.total, 0);
      assert.deepEqual(page.value.items, []);
    }
  } finally {
    if (tenants.length) {
      await db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await tx.$executeRaw`DELETE FROM impound_processes WHERE tenant_id = ANY(${tenants}::uuid[])`;
        await tx.$executeRaw`DELETE FROM work_orders WHERE tenant_id = ANY(${tenants}::uuid[])`;
        await tx.$executeRaw`DELETE FROM authority_units WHERE tenant_id = ANY(${tenants}::uuid[])`;
        await tx.$executeRaw`DELETE FROM jurisdiction_profiles WHERE tenant_id = ANY(${tenants}::uuid[])`;
        await tx.$executeRaw`DELETE FROM audit_logs WHERE tenant_id = ANY(${tenants}::uuid[])`;
      });
      await db.tenant.deleteMany({ where: { id: { in: tenants } } });
    }
    await db.$disconnect();
  }
});

test("T-05B-D3: seleção no Postgres inclui somente autorizações vigentes com vínculo explícito", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL de teste é obrigatória");
  const db = createPrismaClient(process.env.DATABASE_URL);
  const { buildTransactionalProviderVehicleService } = await import("../src/modules/provider-vehicles/provider-vehicle.service.js");
  const rollback = new Error("descartar fixture T-05B-D3");
  try {
    await assert.rejects(db.$transaction(async (tx) => {
      const suffix = randomUUID();
      const tenant = await tx.tenant.create({ data: { name: "Seleção de transporte", slug: `transporte-${suffix}` } });
      const user = await tx.user.create({ data: { tenant_id: tenant.id, name: "Operador sintético", email: `${suffix}@example.invalid` } });
      await tx.userAccessScope.create({ data: {
        tenant_id: tenant.id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id,
      } });
      const party = await tx.party.create({ data: {
        tenant_id: tenant.id, kind: "PERSON", display_name: "Transportador sintético", document_type: "NONE",
      } });
      await tx.partyKind.create({ data: { tenant_id: tenant.id, party_id: party.id, kind: "AUTHORIZED_TRANSPORTER" } });
      const seed = (plate: string, until: string | null, active = true, linked = true) => tx.providerVehicle.create({ data: {
        tenant_id: tenant.id, kind: "RAMPA", plate, transporter_party_id: linked ? party.id : null,
        is_active: active, authorized_until: until ? new Date(until) : null,
      } });
      const current = await seed("SYN2B01", "2026-12-28T00:00:00Z");
      await seed("SYN2B02", "2026-12-27T00:00:00Z");
      await seed("SYN2B03", null);
      await seed("SYN2B04", "2026-12-29T00:00:00Z", false);
      await seed("SYN2B05", "2026-12-29T00:00:00Z", true, false);
      const service = buildTransactionalProviderVehicleService(tx, () => new Date("2026-12-28T18:00:00Z"));
      const actor = { tenantId: tenant.id, userId: user.id, roles: ["tenant_admin"] as const, permissions: ["provider_vehicles:read"] as const };
      const query = { authorization: "CURRENT", limit: "1" };
      const result = await service.list(actor, query);
      assert.deepEqual(result.items.map(({ id }) => id), [current.id]);
      assert.equal(result.total, 1);
      await tx.party.update({ where: { id: party.id }, data: { is_active: false } });
      const revoked = await service.list(actor, query);
      assert.deepEqual(revoked.items, []);
      assert.equal(revoked.total, 0);
      throw rollback;
    }), (error: unknown) => error === rollback);
  } finally {
    await db.$disconnect();
  }
});
