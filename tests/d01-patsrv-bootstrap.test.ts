import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import type { Permission } from "../src/modules/core-saas/permissions/catalog.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

test("T-HTTP: bootstrap usa ator autenticado e reflete retirada de permissão", async () => {
  const [
    { default: express }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }, { MemoryCoreSaasAdapter },
    { createMobileRouter }, { attachAuthenticatedActor }, { signAccessToken }, { resolveUserAccessScope },
  ] = await Promise.all([
    import("express"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/mobile/mobile.routes.js"),
    import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    import("../src/modules/auth/services/jwt.service.js"),
    import("../src/modules/core-saas/access-scope/user-access-scope.js"),
  ]);
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = registry.createTenant({ name: "Operação de teste", modules: ["patios"] });
  const user = registry.createUser({ tenantId: tenant.id, name: "Operador", email: "yard@example.com", roles: ["operator"] });
  let permissions: Permission[] = ["impound:read", "impound:receive"];
  let reads = 0;
  const app = express();
  app.use("/api/v1", attachAuthenticatedActor(), createMobileRouter(new MemoryCoreSaasAdapter(registry), {
    resolveAuthorization: async () => ({ roles: ["operator"], permissions, source: "persistent_rbac" }),
    readYardContext: async (actor) => {
      reads++;
      assert.equal(actor.tenantId, tenant.id);
      assert.equal(actor.userId, user.id);
      return {
        scope: resolveUserAccessScope([{ type: "YARD", resourceId: "yard-a" }]),
        yards: [
          { id: "yard-a", name: "Pátio A", tenantId: tenant.id },
          { id: "yard-b", name: "Pátio B", tenantId: tenant.id },
        ],
      };
    },
  }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const token = await signAccessToken({ user_id: user.id, tenant_id: tenant.id, email: user.email, roles: ["operator"] });
    const read = async () => {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/mobile/bootstrap`, {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(response.status, 200);
      return (await response.json()).data.access;
    };
    const allowed = await read();
    assert.deepEqual(allowed.yard, { enabled: true, reason: null, yards: [{ id: "yard-a", name: "Pátio A" }] });
    assert.equal(allowed.channel.mobile_app.allowed, true);
    assert.equal(allowed.channel.tow_app.allowed, false);
    permissions = [];
    const denied = await read();
    assert.deepEqual(denied.yard, { enabled: false, reason: "profile_without_yard_operation", yards: [] });
    assert.equal(denied.channel.mobile_app.allowed, false);
    assert.equal(reads, 1);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
