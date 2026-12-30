import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { createAuthorityUnitRouter } from "../src/modules/authority/authority-unit.routes.js";
import { createPersistentRbacContextMiddleware } from "../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js";
import type { Permission } from "../src/modules/core-saas/permissions/catalog.js";
import { getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";

const units = "screen:registry.authorityUnits";
const credentials = "screen:registry.authorityCredentials";
const unitId = "22222222-2222-4222-8222-222222222222";
const yardId = "33333333-3333-4333-8333-333333333333";

test("T-M09-UNIDADES tela e rotas exigem a concessão; credenciais só altera o pátio preferido", async (t) => {
  let permissions: Permission[] = ["authority_units:read", "authority_units:create", "authority_units:update"];
  let calls = 0;
  const unit = { id: unitId, tenantId: unitId, kind: "UOP", name: "Unidade sintética", parentUnitId: null,
    defaultYardId: yardId, isActive: true, createdBy: null, updatedBy: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"), updatedAt: new Date("2026-01-01T00:00:00.000Z") };
  const service = {
    async list() { calls++; return [unit]; }, async get() { calls++; return unit; },
    async create() { calls++; return unit; }, async update() { calls++; return unit; },
    async listUnitYards() { calls++; return {}; }, async replaceUnitYards() { calls++; return {}; },
  };
  const router = createAuthorityUnitRouter(async () => service as never);
  router.stack[1]!.handle = createPersistentRbacContextMiddleware({ resolveAuthorization: async () => ({
    source: "persistent_rbac", roles: ["tenant_admin"], permissions,
  }) });
  const app = express();
  app.use(express.json());
  app.use((request, _response, next) => {
    request.actor = { tenantId: unitId, userId: yardId, roles: ["tenant_admin"], permissions: [], authType: "jwt" } as never;
    next();
  });
  app.use("/api/v1", router);
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/authority-units`;
  const call = (method = "GET", path = "", body?: object) => fetch(base + path, {
    method, headers: { "content-type": "application/json" }, ...(body && { body: JSON.stringify(body) }),
  });
  for (const [method, path] of [["GET", ""], ["GET", `/${unitId}`], ["POST", ""], ["PATCH", `/${unitId}`],
    ["GET", `/${unitId}/yards`], ["PUT", `/${unitId}/yards`]]) {
    assert.equal((await call(method, path, method !== "GET" ? {} : undefined)).status, 403, `${method} ${path}`);
  }
  assert.equal(calls, 0, "nenhuma consulta nem gravação chega ao serviço sem a tela");
  permissions.push(units);
  assert.equal((await call()).status, 200);
  assert.equal((await call("POST", "", { name: unit.name })).status, 201);
  assert.equal((await call("PATCH", `/${unitId}`, { name: unit.name })).status, 200);
  permissions = permissions.filter((key) => key !== units);
  permissions.push(credentials);
  assert.equal((await call("PATCH", `/${unitId}`, { default_yard_id: yardId })).status, 200, "consumidor já existente de credenciais");
  const before = calls;
  assert.equal((await call("PATCH", `/${unitId}`, { default_yard_id: yardId, name: "Outro nome" })).status, 403);
  assert.equal(calls, before);
  const menu = (keys: Permission[]) => getMenuForCurrentUser({ tenantId: unitId, roles: ["tenant_admin"], permissions: keys,
    enabledModules: ["patios"], organizationWide: true } as never).map(({ id }) => id);
  assert.equal(menu(permissions).includes("registry.authorityUnits"), false);
  assert.equal(menu([...permissions, units]).includes("registry.authorityUnits"), true);
  assert.equal(menu(["authority_units:read"]).includes("patios.authorityUnitYards"), false);
  permissions = ["authority_units:read", "authority_units:update", "screen:patios.authorityUnitYards"];
  assert.equal((await call()).status, 200, "a tela de vínculos conserva o consumidor da chave própria já existente");
  assert.equal((await call("PUT", `/${unitId}/yards`, { yard_ids: [yardId] })).status, 200);
});
