import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createApp } from "../src/app.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";

test("Perfis de acesso recebe ajustes ativos e classificações do acervo", async () => {
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = registry.createTenant({ name: "Organização sintética" });
  const admin = registry.createUser({ tenantId: tenant.id, name: "Admin Exemplo", email: "admin@example.invalid", roles: ["tenant_admin"] });
  const user = registry.createUser({ tenantId: tenant.id, name: "Pessoa Exemplo", email: "pessoa@example.invalid", roles: ["viewer"] });
  const actor: AuthenticatedActor = {
    tenantId: tenant.id, userId: admin.id, roles: ["tenant_admin"], permissions: ["users.manage"], explicitPermissions: false,
  };
  registry.upsertUserPermissionGrant({
    tenantId: tenant.id, userId: user.id, permission: "dashboard:read", effect: "deny", reason: "Ajuste sintético",
  }, actor);
  const service = Object.assign(new MemoryCoreSaasAdapter(registry), {
    async listLegacyRoleUsage(tenantId: string, _visibleUserIds: readonly string[], wholeCompany: boolean) {
      assert.equal(tenantId, tenant.id);
      assert.equal(wholeCompany, true);
      return [
        { label: "23", roles: [], status: "unmatched", accounts: 2 },
        { label: "31", roles: ["viewer"], status: "mapped", accounts: 1 },
      ] as const;
    },
  });
  const server = createApp(service).listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const headers = { "x-user-id": admin.id, "x-tenant-id": tenant.id, "x-role": "tenant_admin" };
    const response = await fetch(origin + "/api/v1/roles?include=userCounts", { headers });
    assert.equal(response.status, 200);
    const body = await response.json() as {
      data: { role: string; adjustedUserCount?: number }[];
      usage?: { adjustedUsers?: number; legacyProfiles?: { status: string; accounts: number }[] };
    };
    assert.equal(body.usage?.adjustedUsers, 1, "a leitura agrega o ajuste ativo");
    assert.equal(body.data.find(({ role }) => role === "viewer")?.adjustedUserCount, 1);
    assert.equal(body.data.find(({ role }) => role === "tenant_admin")?.adjustedUserCount, 0);
    assert.ok(body.usage?.legacyProfiles?.some(({ status, accounts }) => status === "unmatched" && accounts === 2));
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

