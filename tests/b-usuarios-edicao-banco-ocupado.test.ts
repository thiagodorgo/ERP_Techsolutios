import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";

test("P-VOTOS-2512-40: contenção na edição de usuário ou alcance responde 503", async (t) => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const { createUsersRouter } = await import("../src/modules/core-saas/routes/users.routes.js");
  const { getMemoryUserAccessScopeStoreForTests } = await import("../src/modules/core-saas/services/user-access-scope.service.js");
  const tenantId = "10000000-0000-4000-8000-000000000001";
  const userId = "20000000-0000-4000-8000-000000000001";
  const timeout = Object.assign(new Error("Transaction expired"), { code: "P2028" });
  const service = {
    async getUserForTenant() {
      return { id: userId, tenantId };
    },
    async updateUser() {
      throw timeout;
    },
  };
  const scopes = getMemoryUserAccessScopeStoreForTests();
  await scopes.replace({
    tenantId, userId, actorUserId: userId,
    scopes: [{ scopeType: "ORGANIZATION", resourceId: null }],
  });
  t.mock.method(scopes, "replace", async () => { throw timeout; });
  const app = express();
  app.use(express.json());
  app.use((request, _response, next) => {
    request.tenantContext = { tenantId, userId, roles: ["tenant_admin"], permissions: ["users.manage"] };
    next();
  });
  app.use("/users", createUsersRouter(service as unknown as Parameters<typeof createUsersRouter>[0]));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/users/${userId}`;

  for (const { url, method, body } of [
    { url: base, method: "PATCH", body: { name: "Nome atualizado" } },
    { url: `${base}/access-scope`, method: "PUT", body: { scopes: [{ scope_type: "ORGANIZATION" }] } },
  ]) {
    await t.test(method, async () => {
      const response = await fetch(url, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = await response.json();
      assert.equal(response.status, 503, JSON.stringify(payload));
      assert.equal(response.headers.get("Retry-After"), "2");
      assert.deepEqual(payload.error, {
        code: "SERVICE_UNAVAILABLE",
        reason: "user_edit_busy",
        message: "O sistema está ocupado. Tente de novo em instantes.",
      });
    });
  }
});
