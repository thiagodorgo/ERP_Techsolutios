import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";

import { createUsersRouter } from "../src/modules/core-saas/routes/users.routes.js";
import type { ICoreSaasService } from "../src/modules/core-saas/services/core-saas-service.interface.js";
import { CoreSaasError, type AuthenticatedActor, type UserPermissionGrant } from "../src/modules/core-saas/types/core-saas.types.js";
import { getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";
import { composeEffectiveScreenPermissions, getUserScreenPresentation, SCREEN_ACCESS_CATALOG } from "../src/modules/navigation/screen-access.registry.js";
import { resolvePermissionsForRoles } from "../src/modules/core-saas/permissions/catalog.js";

test("C-E1: cada gate individual do catálogo pertence a uma única tela da organização", () => {
  const owners = new Map<string, string>();
  for (const screen of SCREEN_ACCESS_CATALOG.filter(({ id }) => !id.startsWith("platform."))) {
    assert.notEqual(getUserScreenPresentation(screen.id).label, screen.id);
    for (const gate of screen.gatePermissions) {
      assert.ok(!owners.has(gate), `${gate}: ${owners.get(gate)} / ${screen.id}`);
      owners.set(gate, screen.id);
    }
  }
  assert.equal(owners.get("screen:registry.tariffs"), "registry.tariffs");
  assert.equal(owners.get("screen:registry.serviceCatalog"), "registry.serviceCatalog");
});

test("T-E1/2/3/5 · diagnóstico, guarda, ajustes, paridade do menu e 404 fixo", async (t) => {
  const tenantId = "00000000-0000-4000-8000-000000000001";
  const userId = "00000000-0000-4000-8000-000000000002";
  const modules = ["master_data"];
  const roles = ["legacy_management_consultation"] as const;
  const now = new Date();
  const adjustment: UserPermissionGrant = {
    id: "grant", userId, permission: "screen:billing_catalog", effect: "allow", startsAt: now,
    revokedAt: null, expiresAt: null, reason: "Motivo privado", createdAt: now, updatedAt: now,
  };
  let grants: UserPermissionGrant[] = [];
  let status: "active" | "inactive" = "active";
  const service = {
    async getTenantForActor() { return { modules }; },
    async getUserForTenant(id: string, tenant: string) {
      if (id !== userId || tenant !== tenantId) throw new CoreSaasError(404, "NOT_FOUND", "user_not_found", `User not found: ${id}`);
      return { id, tenantId, roles, status };
    },
    async listUserPermissionGrants() { return grants; },
  } as unknown as ICoreSaasService;
  const app = express();
  app.use((req, _, next) => {
    const role = req.get("x-test-role") ?? "tenant_admin";
    req.tenantContext = { userId, tenantId, roles: [role], permissions: [], explicitPermissions: true } as AuthenticatedActor;
    next();
  });
  app.use("/users", createUsersRouter(service));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  if (!server.listening) await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/users`;
  const path = `${base}/${userId}/screen-access`;
  for (const role of ["manager", "auditor", "platform_admin"]) {
    assert.equal((await fetch(path, { headers: { "x-test-role": role } })).status, 403);
  }
  const missing = await fetch(`${base}/00000000-0000-4000-8000-000000000003/screen-access`);
  assert.equal(missing.status, 404);
  const existingContract = await fetch(`${base}/00000000-0000-4000-8000-000000000004/permission-grants`);
  assert.deepEqual(await missing.json(), await existingContract.json());

  for (const allowed of [false, true]) {
    grants = allowed ? [adjustment] : [];
    const response = await fetch(path);
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.deepEqual(Object.keys(payload.data).sort(), ["catalogVersion", "screens", "target"]);
    assert.deepEqual(payload.data.target, { state: "active" });
    const item = payload.data.screens.find(({ screenId }: { screenId: string }) => screenId === "registry.tariffs");
    assert.deepEqual(Object.keys(item).sort(), [
      "adjustable", "adjustment", "adjustmentExpiresAt", "adjustmentId", "blockedByAction", "default", "label", "moduleLabel", "result", "screenId",
    ]);
    assert.equal(item.label, "Tarifas");
    assert.equal(item.moduleLabel, "Cadastros");
    assert.equal(item.default, "closed");
    assert.equal(item.result, allowed ? "open" : "closed");
    const permissions = composeEffectiveScreenPermissions([...resolvePermissionsForRoles(roles), ...grants.map(({ permission }) => permission)], modules, []);
    const menu = getMenuForCurrentUser({ userId, tenantId, roles, permissions, enabledModules: modules });
    assert.equal(menu.some(({ id }) => id === "registry.tariffs"), item.result === "open");
    assert.doesNotMatch(JSON.stringify(payload), /screen:|Motivo privado|relatedEndpoints/);
  }
  grants = [{ ...adjustment, permission: "screen:registry.tariffs", effect: "deny" }, adjustment];
  const denied = await (await fetch(path)).json();
  const item = denied.data.screens.find(({ screenId }: { screenId: string }) => screenId === "registry.tariffs");
  assert.equal(item.adjustment, "disabled");
  assert.equal(item.result, "closed");

  status = "inactive";
  const inactive = await (await fetch(path)).json();
  assert.deepEqual(inactive.data.target, { state: "inactive" });
  assert.ok(inactive.data.screens.every(({ result }: { result: string }) => result === "closed"));
});
