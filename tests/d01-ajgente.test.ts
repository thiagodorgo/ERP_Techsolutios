import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { once } from "node:events";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { createUsersRouter } from "../src/modules/core-saas/routes/users.routes.js";

test("AJ-404 · concessão usa resposta uniforme inclusive com UUID em maiúsculas", async () => {
  const registry = new CoreSaasRegistry();
  const tenant = registry.createTenant({ name: "OrganizaÃ§Ã£o de teste" });
  const actor = registry.createUser({ tenantId: tenant.id, name: "Administrador", email: "admin@example.test", roles: ["tenant_admin"] });
  const app = express();
  app.use(express.json());
  app.use((request, _response, next) => {
    request.tenantContext = { tenantId: tenant.id, userId: actor.id, roles: ["tenant_admin"], permissions: ["users.manage"] };
    next();
  });
  app.use("/users", createUsersRouter(new MemoryCoreSaasAdapter(registry)));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address() as import("node:net").AddressInfo;
    const bodies = [];
    for (const id of ["AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"]) {
      const response = await fetch(`http://127.0.0.1:${address.port}/users/${id}/permission-grants`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ permission: "customers:read", effect: "allow", reason: "Teste" }),
      });
      assert.equal(response.status, 404);
      bodies.push(await response.json());
    }
    assert.deepEqual(bodies[0], bodies[1]);
    assert.equal(bodies[0].error.message, "User was not found for this organization.");
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});


test("AJ-HIST · recusa de perfil na liberação registra histórico", async (t) => {
  const { env } = await import("../src/config/env.js");
  process.env.DATABASE_URL ??= "postgresql://fixture:fixture@127.0.0.1:1/fixture";
  const { prisma } = await import("../src/database/prisma.js");
  const { requireIndividualGrantRole } = await import("../src/modules/core-saas/permissions/individual-grant-policy.js");
  const { getDefaultJobQueue } = await import("../src/infra/jobs/job.queue.js");
  t.mock.method(getDefaultJobQueue(), "enqueue", async () => ({ id: "fixture" }));
  const mode = env.CORE_SAAS_PERSISTENCE;
  const transaction = prisma.$transaction;
  const rows: any[] = [];
  const tx = { $executeRaw: async () => 0, auditLog: { create: async ({ data }: any) => {
    rows.push(data); return { ...data, id: "audit", created_at: new Date() };
  } } };
  prisma.$transaction = (async (work: any) => work(tx)) as typeof prisma.$transaction;
  env.CORE_SAAS_PERSISTENCE = "prisma";
  let status = 0;
  let next = false;
  try {
    await requireIndividualGrantRole({
      tenantContext: { tenantId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", userId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", roles: ["auditor"], permissions: [] },
      method: "POST", path: "/person/permission-grants", header: () => undefined,
    } as any, { status(code: number) { status = code; return this; }, json() {} } as any, () => { next = true; });
    assert.equal(status, 403);
    assert.equal(next, false);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].action, "permission.denied");
    assert.equal(rows[0].metadata.reason, "individual_grant_role_required");
  } finally {
    env.CORE_SAAS_PERSISTENCE = mode;
    prisma.$transaction = transaction;
  }
});


test("AJ-IP · login mantém origem por pessoa e separa pessoas distintas", async () => {
  const { entrar } = await import("./helpers/users-seg-desativado-sessao.js");
  const origins: string[] = [];
  const app = express();
  app.post("/api/v1/auth/login", (request, response) => {
    origins.push(request.socket.remoteAddress ?? "");
    response.json({ data: { access_token: "fixture", refresh_token: "fixture", session_id: "fixture" } });
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address() as import("node:net").AddressInfo;
    const h = { baseUrl: `http://127.0.0.1:${address.port}` } as any;
    for (const email of ["a@example.test", "b@example.test", "a@example.test"]) {
      await entrar(h, { email, password: "fixture" });
    }
    assert.equal(origins[0], origins[2]);
    assert.notEqual(origins[0], origins[1]);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
