import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { env } from "../src/config/env.js";
import { ensurePermission } from "./helpers/db-permissions.js";

test("T-MO-09/11/12-db console revalida chaves persistidas da mesma sessão e do mesmo job", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url);
  const previousPersistence = env.CORE_SAAS_PERSISTENCE;
  env.CORE_SAAS_PERSISTENCE = "prisma";
  t.after(() => { env.CORE_SAAS_PERSISTENCE = previousPersistence; });
  const [
    { attachAuthenticatedActor }, { signAccessToken }, { createPersistentAuthorizationResolver },
    { createReportRouter }, { MonthlyAuthorityService }, { projectMonthlyAuthorityRow },
  ] = await Promise.all([
    import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    import("../src/modules/auth/services/jwt.service.js"),
    import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js"),
    import("../src/modules/reports/report.routes.js"),
    import("../src/modules/reports/monthly-authority.service.js"),
    import("../src/modules/reports/monthly-authority.types.js"),
  ]);
  const db = createPrismaClient(url);
  t.after(() => db.$disconnect());
  const tenantId = randomUUID();
  const tenant_id = tenantId;
  await db.tenant.create({ data: { id: tenantId, slug: "monthly-rbac-" + tenantId, name: "Organização sintética" } });
  const keys = ["reports:read", "reports:money:read", "reports:export", "parties:read_personal", "fiscal_documents:read"] as const;
  const granted = await Promise.all(keys.map((key) => ensurePermission(db, key)));
  const { user, role, session } = await withTenantRls(db, tenantId, async (tx) => {
    const user = await tx.user.create({ data: { tenant_id, name: "Leitor", email: tenantId + "@example.test", status: "active" } });
    const role = await tx.role.create({ data: { tenant_id, key: "manager", name: "Gestor sintético", scope: "tenant" } });
    await tx.userRoleAssignment.create({ data: { tenant_id, user_id: user.id, role_id: role.id } });
    await tx.rolePermission.createMany({ data: granted.map(({ id }) => ({ role_id: role.id, permission_id: id })) });
    const session = await tx.authSession.create({ data: {
      tenant_id, user_id: user.id, refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 3_600_000),
    } });
    return { user, role, session };
  });
  const token = await signAccessToken({ user_id: user.id, tenant_id, email: user.email, roles: ["manager"], session_id: session.id });
  const authorize = createPersistentAuthorizationResolver(db);
  const projectionKey = (permissions: readonly string[]) => JSON.stringify([
    permissions.includes("parties:read_personal"), permissions.includes("fiscal_documents:read"),
  ]);
  let scheduled: (() => Promise<void>) | undefined;
  const service = new MonthlyAuthorityService({
    async scopeKey(access) {
      return access.kind === "console" ? projectionKey(access.actor.permissions) : "";
    },
    async read(access) {
      assert.equal(access.kind, "console");
      return {
        period: { from: "2026-11-01", through: "2026-11-30" },
        scopeKey: projectionKey(access.actor.permissions),
        total: 1, coverage: {},
        totals: { collected: 1, released: 0, inYard: 1, receivedCents: 0n },
        rows: [projectMonthlyAuthorityRow({
          plate: "AAA1A01",
          ownerDocument: access.actor.permissions.includes("parties:read_personal") ? "00000000000" : null,
          fiscalNumber: access.actor.permissions.includes("fiscal_documents:read") ? "000001" : null,
        }, "America/Sao_Paulo")],
      };
    },
  }, async (actor) => {
    const current = await authorize(actor);
    return { ...actor, roles: current.roles, permissions: current.permissions };
  }, undefined, { schedule(task) { scheduled = task; } }, 0);

  const app = express();
  app.use("/api/v1", attachAuthenticatedActor(), createReportRouter(undefined, undefined, undefined, undefined, async () => service));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const report = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api/v1/reports/monthly-authority-information";
  const headers = { authorization: "Bearer " + token };
  const list = () => fetch(report + "?month=2026-11", { headers });
  const requestExport = () => fetch(report + "/export?month=2026-11", { headers });
  async function readyJob() {
    const requested = await requestExport();
    assert.equal(requested.status, 202);
    const jobUrl = report + "/exports/" + (await requested.json()).data.export_job_id;
    assert.ok(scheduled);
    await scheduled();
    assert.equal((await fetch(jobUrl, { headers })).status, 200);
    return jobUrl;
  }

  for (const permission of granted) {
    const jobUrl = await readyJob();
    await withTenantRls(db, tenantId, (tx) => tx.rolePermission.deleteMany({
      where: { role_id: role.id, permission_id: permission.id },
    }));
    const listed = await list();
    const permitList = permission.key !== "reports:read" && permission.key !== "reports:money:read";
    assert.equal(listed.status, permitList ? 200 : 403, permission.key);
    if (permitList) {
      const { data } = await listed.json();
      assert.equal(data.totals.collected, 1, permission.key);
      if (permission.key === "parties:read_personal") assert.equal(data.items[0]?.ownerDocument, null);
      if (permission.key === "fiscal_documents:read") assert.equal(data.items[0]?.fiscalNumber, null);
    }
    const projectionGate = permission.key === "parties:read_personal" || permission.key === "fiscal_documents:read";
    assert.equal((await fetch(jobUrl, { headers })).status, projectionGate ? 404 : 403, permission.key);
    if (!projectionGate) assert.equal((await requestExport()).status, 403, permission.key);
    await withTenantRls(db, tenantId, (tx) => tx.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } }));
  }
});
