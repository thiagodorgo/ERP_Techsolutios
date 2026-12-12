import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { LEGACY_ACCESS_ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/legacy-access.catalog.js";

test("T-35 nenhuma chave de ação fiscal nasce herdada", () => {
  for (const [role, permissions] of Object.entries({ ...ROLE_PERMISSIONS, ...LEGACY_ACCESS_ROLE_PERMISSIONS })) {
    for (const key of ["fiscal_documents:refresh", "fiscal_documents:archive_rejected"]) {
      assert.equal(permissions.includes(key as never), false, `${role} herdou ${key}`);
    }
  }
});

test("T-09 ações fiscais públicas permanecem fechadas para papéis e complemento legado", async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.LOG_LEVEL = "silent";
  const [{ createApp }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }, { MemoryCoreSaasAdapter }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
  ]);
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização fiscal de teste", modules: ["patios"] });
  const roles = ["tenant_admin", "manager", "finance", "auditor", "legacy_complement_manage_fiscal_documents"];
  const actors = roles.map((role) => ({
    role,
    user: core.createUser({ tenantId: tenant.id, name: `Ator ${role}`, email: `${randomUUID()}@example.invalid`, roles: [role] }),
  }));
  const server: Server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    for (const { role, user } of actors) {
      for (const action of ["refresh", "cancel", "archive"]) {
        const response = await fetch(`${baseUrl}/api/v1/fiscal/documents/${randomUUID()}/${action}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tenant-id": tenant.id,
            "x-user-id": user.id,
            "x-role": role,
          },
          body: JSON.stringify({ client_action_id: randomUUID(), reason: "Motivo de teste" }),
          signal: AbortSignal.timeout(15_000),
        });
        const body = await response.json() as { error?: { reason?: string } };
        assert.equal(response.status, 403, `${role} ${action}: ${JSON.stringify(body)}`);
        assert.equal(body.error?.reason, "fiscal_action_pending_approval", `${role} ${action}`);
      }
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
