import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createCensusPrismaClient } from "./helpers/census-db.js";
import type { PrismaClient } from "@prisma/client";
import type { PrismaCoreSaasService } from "../src/modules/core-saas/services/prisma-core-saas.service.js";

process.env.CORE_SAAS_PERSISTENCE = "prisma";

async function fixture(run: (ctx: { client: PrismaClient; service: PrismaCoreSaasService; tenantA: string; tenantB: string; userA: string; ids: string[] }) => Promise<void>) {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL do banco descartável é obrigatório");
  const client = createCensusPrismaClient(process.env.DATABASE_URL);
  const suffix = randomUUID();
  const a = await client.tenant.create({ data: { name: "Audit A", slug: `audit-a-${suffix}`, modules: ["audit"] } });
  const b = await client.tenant.create({ data: { name: "Audit B", slug: `audit-b-${suffix}` } });
  try {
    const u = await client.user.create({ data: { tenant_id: a.id, name: "Audit user", email: `${suffix}@example.test` } });
    const ids = Array.from({ length: 8 }, () => randomUUID());
    await client.auditLog.createMany({ data: [
      ...ids.slice(0, 4).map((id, i) => ({ id, tenant_id: a.id, actor_user_id: u.id, action: "financial_entry.deleted", entity: "entry", created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, i)) })),
      { id: ids[4]!, tenant_id: b.id, action: "financial_entry.deleted", entity: "entry", created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, 5)) },
      { id: ids[5]!, tenant_id: a.id, actor_user_id: u.id, action: "other.deleted", entity: "other", created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, 6)) },
      { id: ids[6]!, tenant_id: a.id, actor_user_id: u.id, action: "financial_title.status_changed", entity: "title", metadata: { status: "cancelled" }, created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, 7)) },
      { id: ids[7]!, tenant_id: a.id, actor_user_id: u.id, action: "financial_title.status_changed", entity: "title", metadata: { status: "paid" }, created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, 8)) },
    ] });
    (globalThis as { prisma?: PrismaClient }).prisma = client;
    const { PrismaCoreSaasService } = await import("../src/modules/core-saas/services/prisma-core-saas.service.js");
    await run({ client, service: new PrismaCoreSaasService(undefined, client), tenantA: a.id, tenantB: b.id, userA: u.id, ids });
  } finally {
    await client.auditLog.deleteMany({ where: { tenant_id: { in: [a.id, b.id] } } });
    await client.user.deleteMany({ where: { tenant_id: { in: [a.id, b.id] } } });
    await client.tenant.deleteMany({ where: { id: { in: [a.id, b.id] } } });
    await client.$disconnect();
  }
}

test("T-B03-db exige audit read com sessao e permissoes persistidas", async () => fixture(async ({ client, service, tenantA, userA }) => {
  const role = await client.role.create({ data: { tenant_id: tenantA, key: "viewer", name: "Viewer", scope: "tenant" } });
  await client.userRoleAssignment.create({ data: { tenant_id: tenantA, user_id: userA, role_id: role.id } });
  const session = await client.authSession.create({ data: { tenant_id: tenantA, user_id: userA, refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 3_600_000) } });
  try {
    const [{ createApp }, { signAccessToken }, { getBaseUrl, closeServer }] = await Promise.all([
      import("../src/app.js"), import("../src/modules/auth/services/jwt.service.js"), import("./helpers/auth-identity-fixture.js"),
    ]);
    const user = await client.user.findUniqueOrThrow({ where: { id: userA }, select: { email: true } });
    const token = await signAccessToken({ user_id: userA, tenant_id: tenantA, email: user.email, roles: ["viewer"], session_id: session.id });
    const server = createApp(service).listen(0, "127.0.0.1");
    try {
      const baseUrl = await getBaseUrl(server);
      const response = await fetch(`${baseUrl}/api/v1/audit-events?eventClass=financial_adjustment`, { headers: { authorization: `Bearer ${token}` } });
      assert.equal(response.status, 403);
      const body = await response.json() as { error: { reason: string } };
      assert.equal(body.error.reason, "permission_required");
    } finally {
      await closeServer(server);
    }
  } finally {
    await client.authSession.deleteMany({ where: { tenant_id: tenantA, user_id: userA } });
    await client.userRoleAssignment.deleteMany({ where: { tenant_id: tenantA, user_id: userA } });
    await client.role.delete({ where: { id: role.id } });
  }
}));

test("T-B11-db faz pushdown tenant ator periodo e familia", async () => fixture(async ({ service, tenantA, userA, ids }) => {
  const filters = { actorId: userA, from: new Date("2026-01-01T00:00:01Z"), to: new Date("2026-01-01T00:00:02Z") };
  assert.deepEqual(await service.listFinancialAuditActorIds(tenantA, filters), [userA]);
  assert.deepEqual(await service.listFinancialAuditActorIds(tenantA, { action: "other.deleted" }), []);
  assert.deepEqual(await service.listFinancialAuditActorIds(tenantA, {
    action: "financial_title.status_changed", from: new Date("2026-01-01T00:00:08Z"),
  }), []);
  const result = await service.getFinancialAuditEvents(tenantA, { ...filters, visibleActorIds: [userA], limit: 50, offset: 0 });
  assert.deepEqual(result.events.map((e) => e.id), [ids[2], ids[1]]);
  assert.equal(result.total, 2);
  const cancelled = await service.getFinancialAuditEvents(tenantA, { visibleActorIds: [userA], action: "financial_title.status_changed", limit: 50, offset: 0 });
  assert.deepEqual(cancelled.events.map((e) => e.id), [ids[6]]);
  const unseen = await service.getFinancialAuditEvents(tenantA, { visibleActorIds: [], limit: 50, offset: 0 });
  assert.deepEqual([unseen.total, unseen.events.length], [0, 0]);
}));

test("T-B12-db isola organizacoes na auditoria financeira", async () => fixture(async ({ service, tenantA, userA, ids }) => {
  const result = await service.getFinancialAuditEvents(tenantA, { visibleActorIds: [userA], limit: 50, offset: 0 });
  assert.equal(result.events.some((e) => e.id === ids[4]), false);
  assert.equal(result.total, 5);
}));

test("T-B13-db pagina sem lacuna nem duplicacao", async () => fixture(async ({ service, tenantA, userA, ids }) => {
  const first = await service.getFinancialAuditEvents(tenantA, { visibleActorIds: [userA], limit: 2, offset: 0 });
  const second = await service.getFinancialAuditEvents(tenantA, { visibleActorIds: [userA], limit: 2, offset: 2 });
  const third = await service.getFinancialAuditEvents(tenantA, { visibleActorIds: [userA], limit: 2, offset: 4 });
  assert.deepEqual([...first.events, ...second.events, ...third.events].map((e) => e.id), [ids[6], ids[3], ids[2], ids[1], ids[0]]);
  assert.equal(first.total, 5);
  assert.equal(second.total, 5);
}));
