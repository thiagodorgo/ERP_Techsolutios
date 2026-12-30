import assert from "node:assert/strict";
import test from "node:test";

import express from "express";

import { closeServer, getBaseUrl } from "./helpers/auth-identity-fixture.js";

process.env.NODE_ENV = "test";
process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET ??= "frota-platform-memory-test-secret";

const { createPlatformRouter } = await import("../src/modules/platform/platform.routes.js");
const { attachAuthenticatedActor } = await import("../src/modules/auth/middleware/authenticated-actor.middleware.js");
const { signAccessToken } = await import("../src/modules/auth/services/jwt.service.js");

test("CA-19 rotas de Frota aceitam seleção nominal e recusam lote inválido sem chamar a escrita", async () => {
  const tenantId = "frota-organization";
  const userId = "frota-user";
  const actorId = "platform-user";
  const screens = ["screen:fleet.fuel", "screen:fleet.maintenance"];
  const people = [{ userId, name: "Pessoa ativa", roles: ["tenant_admin"], grantedScreens: [], revocableScreens: [], deniedScreens: [], inaccessibleScreens: [] }];
  const calls: unknown[] = [];
  const service = {
    list: async (tenant: string) => {
      assert.equal(tenant, tenantId);
      return people;
    },
    grant: async (...args: unknown[]) => { calls.push(["grant", ...args]); },
    revoke: async (...args: unknown[]) => { calls.push(["revoke", ...args]); },
  };
  const app = express();
  app.use(express.json());
  app.use("/api/v1/platform", attachAuthenticatedActor(),
    createPlatformRouter(undefined, undefined, undefined, undefined, undefined, async () => service));
  const server = app.listen(0, "127.0.0.1");
  try {
    const base = await getBaseUrl(server);
    const url = `/api/v1/platform/tenants/${tenantId}/fleet-access`;
    const headersFor = async (role: string) => ({
      authorization: `Bearer ${await signAccessToken({ user_id: actorId, tenant_id: "platform-home", email: "actor@frota.test", roles: [role] })}`,
    });
    const platform = await headersFor("platform_admin");
    const tenant = await headersFor("tenant_admin");
    const readOnly = {
      "x-user-id": actorId, "x-role": "platform_admin", "x-permissions": "platform:tenants:read",
    };
    async function request(path: string, method: string, headers: Record<string, string>, body?: unknown) {
      const response = await fetch(base + path, {
        method, headers: { "content-type": "application/json", ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const json = response.headers.get("content-type")?.includes("json") ? await response.json() : undefined;
      return { status: response.status, json };
    }
    const list = await request(url, "GET", platform);
    assert.equal(list.status, 200);
    assert.deepEqual(list.json, { data: people });
    const readOnlyList = await request(url, "GET", readOnly);
    assert.equal(readOnlyList.status, 200);
    assert.deepEqual(readOnlyList.json, { data: people });
    assert.equal((await request(url, "GET", tenant)).status, 403);
    const write = (method: string, headers: Record<string, string>, body: unknown) =>
      request(`${url}/${userId}`, method, headers, body);
    const validBody = { screens, reason: " motivo nominal " };
    for (const method of ["PUT", "DELETE"]) {
      for (const unauthorized of [tenant, readOnly]) {
        const result = await write(method, unauthorized, validBody);
        assert.equal(result.status, 403);
        assert.equal(result.json.error.reason, "platform_permission_required");
      }
      const mixed = await write(method, platform, { screens: [screens[0], "todas"], reason: "motivo" });
      assert.equal(mixed.status, 422);
      assert.equal(mixed.json.error.reason, "fleet_screen_unknown");
      const blank = await write(method, platform, { screens, reason: " " });
      assert.equal(blank.status, 400);
      assert.equal(blank.json.error.reason, "invalid_field");
    }
    assert.deepEqual(calls, []);
    assert.equal((await write("PUT", platform, validBody)).status, 204);
    assert.equal((await write("DELETE", platform, validBody)).status, 204);
    assert.deepEqual(calls, [
      ["grant", tenantId, userId, actorId, { screens, reason: "motivo nominal" }],
      ["revoke", tenantId, userId, actorId, { screens, reason: "motivo nominal" }],
    ]);
  } finally {
    await closeServer(server);
  }
});
