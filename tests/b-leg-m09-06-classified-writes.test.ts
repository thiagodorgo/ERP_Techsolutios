import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Application } from "express";
import type { Permission, Role } from "../src/modules/core-saas/permissions/catalog.js";
import type { AuthenticatedActor, UserPermissionGrant } from "../src/modules/core-saas/types/core-saas.types.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = "dev-only-change-me";
process.env.JWT_EXPIRES_IN = "15m";
const { default: express } = await import("express");
const { app: seedApp } = await import("../src/app.js");
const { signAccessToken } = await import("../src/modules/auth/index.js");
const { attachAuthenticatedActor } = await import("../src/modules/auth/middleware/authenticated-actor.middleware.js");
const { createPersistentRbacContextMiddleware } = await import("../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js");
const { PersistentAuthorizationService } = await import("../src/modules/core-saas/services/persistent-authorization.service.js");
const { CoreSaasRegistry } = await import("../src/modules/core-saas/services/core-saas.service.js");
const { InMemoryCoreSaasStore } = await import("../src/modules/core-saas/store/core-saas.store.js");
const { resolvePermissionsForRoles } = await import("../src/modules/core-saas/permissions/catalog.js");
const { createAuthorityCredentialRouter } = await import("../src/modules/authority/authority-credential.routes.js");
const { AuthorityCredentialService } = await import("../src/modules/authority/authority-credential.service.js");
const { getMemoryAuthorityCredentialRepository } = await import("../src/modules/authority/authority-credential.repository.js");
const { getMemoryAuthorityUnitRepository } = await import("../src/modules/authority/authority-unit.repository.js");
const { InMemoryAuthorityAccessLinkRepository } = await import("../src/modules/authority/authority-access-link.repository.js");
const { AuthorityAccessLinkService } = await import("../src/modules/authority/authority-access-link.service.js");
const { createProviderVehicleRouter } = await import("../src/modules/provider-vehicles/provider-vehicle.routes.js");
const { getMemoryYardRepositoryForTests } = await import("../src/modules/yard/yard.service.js");
const { getMemorySupplierRepositoryForTests } = await import("../src/modules/suppliers/supplier.service.js");

test("T-R4-G0-01 a 04: concessões explícitas nas oito escritas com o mesmo JWT", async (t) => {
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = registry.createTenant({ name: "Organização sintética", modules: ["patios"] });
  const employee = registry.createUser({ tenantId: tenant.id, name: "Funcionário sintético", email: "funcionario@example.test", roles: ["inventory"] });
  const admin: AuthenticatedActor = { tenantId: tenant.id, userId: randomUUID(), roles: ["tenant_admin"], permissions: resolvePermissionsForRoles(["tenant_admin"]) };
  const adjust = (permission: Permission, effect: "allow" | "deny") => registry.upsertUserPermissionGrant({
    tenantId: tenant.id, userId: employee.id, permission, effect,
    ...(effect === "allow" && permission.startsWith("screen:") ? { accessMode: "use" as const } : {}),
    expiresAt: effect === "allow" ? new Date(Date.now() + 86_400_000) : null, reason: "Julgamento em memória",
  }, admin);
  const restore = (grant: UserPermissionGrant) => registry.revokeUserPermissionGrant(grant.id, tenant.id, admin, employee.id);
  let assignedRole: Role = "inventory";
  let omitScreens = false;
  const resolveAuthorization = new PersistentAuthorizationService(
    { listByUserForTenant: async () => [{ role: { id: assignedRole, key: assignedRole } }] },
    { listPermissionsByRoleId: async () => resolvePermissionsForRoles([assignedRole])
      .filter((key) => !omitScreens || !key.startsWith("screen:registry.")).map((key) => ({ permission: { key } })) },
    { findStatusForTenant: async () => ({ status: "active" }) },
    { listByUserForTenant: async (id, tenantId) => [...registry.listUserPermissionGrants(id, tenantId).map((grant) => ({
      effect: grant.effect, starts_at: grant.startsAt, expires_at: grant.expiresAt, revoked_at: grant.revokedAt,
      permission: { key: grant.permission }, access_policy: grant.accessPolicy,
    })), ...(omitScreens ? ["screen:registry.authorityCredentials", "screen:registry.providerVehicles"].map(key => ({
      effect: "deny", starts_at: new Date(0), expires_at: null, revoked_at: null, permission: { key },
    })) : [])] },
    undefined,
    () => ["patios"],
  );
  const repository = getMemoryAuthorityCredentialRepository();
  let delivered = 0;
  const credentials = new AuthorityCredentialService(repository, undefined, getMemoryAuthorityUnitRepository(), {
    scopeReader: { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] },
    accessLinks: new AuthorityAccessLinkService({
      links: new InMemoryAuthorityAccessLinkRepository(repository),
      portalUrl: "https://portal.example.test",
      delivery: { isAvailable: () => true, admit: () => true, send: async () => { delivered++; } },
    }),
  });
  const routers = [createAuthorityCredentialRouter(async () => credentials), createProviderVehicleRouter()];
  for (const router of routers) {
    assert.equal(router.stack[0].handle.name, "tenantContextMiddleware");
    assert.equal(router.stack[1].route, undefined);
    router.stack[1].handle = createPersistentRbacContextMiddleware({
      resolveAuthorization: (input) => resolveAuthorization.resolveForActor(input),
    });
  }
  const app = express();
  app.use(express.json());
  app.use("/api/v1", attachAuthenticatedActor(), ...routers);
  const start = async (application: Application) => {
    const server = application.listen(0, "127.0.0.1");
    t.after(() => new Promise<void>((done, fail) => server.close((error) => error ? fail(error) : done())));
    await once(server, "listening");
    return "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api/v1";
  };
  const url = await start(app);
  const seedUrl = await start(seedApp);
  const token = await signAccessToken({ user_id: employee.id, tenant_id: tenant.id, email: employee.email, roles: ["manager"] });
  const post = async (path: string, body: unknown, seed = false, screenPath?: string) => {
    const headers = seed
      ? { "x-tenant-id": tenant.id, "x-user-id": admin.userId, "x-roles": "tenant_admin" }
      : { authorization: "Bearer " + token };
    const response = await fetch((seed ? seedUrl : url) + path, {
      method: "POST", headers: { ...headers, "content-type": "application/json", ...(screenPath ? { "x-screen-path": screenPath } : {}) }, body: JSON.stringify(body ?? {}),
    });
    const json = await response.json() as { error?: { reason?: string }; data?: { id?: string } };
    return { status: response.status, reason: json.error?.reason, id: json.data?.id };
  };
  const yard = await getMemoryYardRepositoryForTests().createYard({ tenantId: tenant.id, branchId: randomUUID(), name: "Pátio sintético", address: "Teste" });
  const suppliers = getMemorySupplierRepositoryForTests();
  suppliers.accessDirectory.grant(tenant.id, employee.id, { type: "ORGANIZATION", resourceId: null });
  const supplier = await suppliers.create({ tenantId: tenant.id, name: "Prestador sintético", status: "active" });
  let index = 10;
  const newCredential = () => ({
    authority_name: "Órgão sintético", authority_unit_name: "Unidade sintética", yard_id: yard.id,
    agent_phone: "11988887777", agent_email: "agente@example.test", username: "credencial." + (++index),
  });
  const seed = await post("/authority-credentials", newCredential(), true);
  assert.equal(seed.status, 201, seed.reason);
  for (const role of ["super_admin", "platform_admin", "tenant_admin"] as const) {
    assignedRole = role;
    omitScreens = true;
    for (const screenPath of [undefined, "/cadastros/credenciais-autoridade", "/cadastros/reboques", "/outra-tela"]) {
      const result = await post("/authority-credentials", newCredential(), false, screenPath);
      assert.deepEqual([result.status, result.reason], [403, "screen_permission_required"], `${role}: ${screenPath}`);
      const vehicle = await post("/provider-vehicles", {}, false, screenPath);
      assert.deepEqual([vehicle.status, vehicle.reason], [403, "screen_permission_required"], `${role}: ${screenPath}`);
    }
  }
  assignedRole = "inventory";
  omitScreens = false;
  const cases = [
    ...["create", "access-link", "rotate-password", "suspend", "reactivate", "revoke", "photo-upload"].map((name) => ({
      name, action: "authority_credentials:manage", screen: "screen:registry.authorityCredentials",
      expected: name === "rotate-password" ? 409 : name === "create" ? 201 : 200,
    })),
    { name: "vehicle", action: "provider_vehicles:create", screen: "screen:registry.providerVehicles", expected: 201 },
  ] as const;
  for (const { name, action, screen, expected } of cases) {
    const base = name === "vehicle" ? "/provider-vehicles" : "/authority-credentials";
    const withTarget = !["create", "vehicle"].includes(name);
    const perform = async () => {
      const body = name === "vehicle"
        ? { kind: "RAMPA", supplier_id: supplier.id, yard_id: yard.id, authorized_until: "2099-12-31", plate: "TST2A" + (++index) }
        : name === "create" ? newCredential() : name === "photo-upload" ? { can_upload_photos: true } : {};
      let path = base;
      if (withTarget) {
        const seeded = await post(base, newCredential(), true);
        assert.equal(seeded.status, 201, seeded.reason);
        if (name === "reactivate") assert.equal((await post(base + "/" + seeded.id + "/suspend", {}, true)).status, 200);
        path += "/" + seeded.id + "/" + name;
      }
      const { status, reason } = await post(path, body);
      return [status, reason] as const;
    };
    const initial = await perform();
    const grantScreen = adjust(screen, "allow");
    const screenUse = await perform();
    const grantAct = adjust(action, "allow");
    const both = await perform();
    const deny = adjust(screen, "deny");
    const blocked = await perform();
    restore(deny);
    restore(grantScreen);
    const actOnly = await perform();
    const effective = await resolveAuthorization.resolveForActor({ tenantId: tenant.id, userId: employee.id });
    restore(grantAct);
    t.diagnostic(`${name} [nenhum, tela Usar, ambos, tela negada, tela revogada] ${JSON.stringify([initial, screenUse, both, blocked, actOnly])}`);
    assert.deepEqual([initial[0], screenUse[0], both[0], blocked[0]], [403, expected, expected, 403]);
    assert.equal(blocked[1], "screen_permission_required");
    assert.equal(effective.permissions.includes(action), true);
    assert.equal(effective.permissions.includes(screen), false);
    assert.deepEqual(actOnly, [403, "screen_permission_required"], name);
    if (name === "rotate-password") assert.equal(both[1], "password_by_link_only");
  }
  assert.ok(delivered > 0);
});
