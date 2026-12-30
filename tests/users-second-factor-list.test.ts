import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createApp } from "../src/app.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";

test("Usuários informa a situação do segundo fator para quem pode gerir", async () => {
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = registry.createTenant({ name: "Organização sintética" });
  const admin = registry.createUser({ tenantId: tenant.id, name: "Admin Exemplo", email: "admin@example.invalid", roles: ["tenant_admin"] });
  const enabled = registry.createUser({ tenantId: tenant.id, name: "Conta ativa", email: "com@example.invalid", roles: ["viewer"] });
  const pending = registry.createUser({ tenantId: tenant.id, name: "Conta pendente", email: "sem@example.invalid", roles: ["viewer"] });
  const service = Object.assign(new MemoryCoreSaasAdapter(registry), {
    async listUsersWithSecondFactor(tenantId: string, userIds: readonly string[]) {
      assert.equal(tenantId, tenant.id);
      assert.ok(userIds.includes(enabled.id));
      assert.ok(userIds.includes(pending.id));
      return [enabled.id];
    },
  });
  const server = createApp(service).listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/users`;
    const read = async (role: string) => {
      const response = await fetch(url, { headers: { "x-user-id": admin.id, "x-tenant-id": tenant.id, "x-role": role } });
      assert.equal(response.status, 200);
      const { data } = await response.json() as { data: { id: string; secondFactorConfigured?: boolean }[] };
      return new Map(data.map(({ id, secondFactorConfigured }) => [id, secondFactorConfigured]));
    };
    const managed = await read("tenant_admin");
    assert.equal(managed.get(enabled.id), true, "a lista indica o segundo fator ativo");
    assert.equal(managed.get(pending.id), false, "a lista distingue conta sem segundo fator");
    assert.ok([...await read("manager")].every(([, status]) => status === undefined), "só quem tem permissão recebe a situação");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

