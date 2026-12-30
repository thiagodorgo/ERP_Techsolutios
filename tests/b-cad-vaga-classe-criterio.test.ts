import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import type { YardActorContext } from "../src/modules/yard/yard.types.js";
import { createMemoryYardService, resetYardRuntimeForTests } from "../src/modules/yard/yard.service.js";
import { exigenciasDoPatio, seedMemoryFilial } from "./helpers/yard-branch-memory-seed.js";

test("F13 exige tipo de área e classe de vaga explícitos antes de gravar", async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.JWT_SECRET = "dev-only-change-me";
  delete process.env.DATABASE_URL;
  delete process.env.REDIS_URL;
  const { createApp } = await import("../src/app.js");
  const { signAccessToken } = await import("../src/modules/auth/index.js");
  const { CANONICAL_MODULE_KEYS } = await import("../src/modules/platform/platform-modules.service.js");
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = registry.createTenant({ name: "Critérios", modules: [...CANONICAL_MODULE_KEYS] });
  const email = `teste-${randomUUID()}@example.com`;
  const user = registry.createUser({ tenantId: tenant.id, name: "Admin", email, roles: ["tenant_admin"] });
  const token = await signAccessToken({ user_id: user.id, tenant_id: tenant.id, email, roles: ["tenant_admin"] });
  resetYardRuntimeForTests();
  const service = createMemoryYardService();
  const actor: YardActorContext = { tenantId: tenant.id, userId: user.id, roles: ["tenant_admin"], permissions: ["yard:read", "yard:create"] };
  const yard = await service.create(actor, { ...exigenciasDoPatio(), branch_id: seedMemoryFilial(tenant.id), name: "Pátio", address: "Rua" });
  const server = createApp(new MemoryCoreSaasAdapter(registry)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
    const post = (path: string, body: Record<string, unknown>) => fetch(base + path, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const areasPath = `/yards/${yard.id}/areas`;
    for (const data of [{ name: "Sem tipo" }, { name: "Tipo em branco", kind: "  " }]) {
      const response = await post(areasPath, data);
      const result = await response.json();
      assert.equal(response.status, 400, JSON.stringify(result));
      assert.equal(result.error.reason, "invalid_kind");
      assert.equal((await service.listAreas(actor, yard.id)).length, 0);
    }
    const created = await post(areasPath, { kind: "block", name: "Área" });
    assert.equal(created.status, 201, await created.text());
    const [area] = await service.listAreas(actor, yard.id);
    assert.equal(area.kind, "BLOCK");
    const spotsPath = `/yard-areas/${area.id}/spots`;
    for (const body of [{ code: "A" }, { code: "B", vehicle_class: "  " }]) {
      const response = await post(spotsPath, body);
      assert.equal(response.status, 422, await response.text());
      assert.equal((await service.listSpots(actor, area.id)).length, 0);
    }
    for (const vehicleClass of [false, 0, {}, ["TRUCK"]]) {
      const response = await post(spotsPath, { code: "INVÁLIDA", vehicleClass });
      assert.equal(response.status, 400, await response.text());
      assert.equal((await service.listSpots(actor, area.id)).length, 0);
    }
    for (const [code, vehicleClass] of [["C", "ANY"], ["D", "TRUCK"]]) {
      const response = await post(spotsPath, { code, vehicle_class: vehicleClass });
      assert.equal(response.status, 201, await response.text());
    }
    assert.deepEqual((await service.listSpots(actor, area.id)).map((spot) => spot.vehicleClass).sort(), ["ANY", "TRUCK"]);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
