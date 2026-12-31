import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

test("PV-10 as três rotas exigem checklist_runs:read", async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização do painel" });
  const user = core.createUser({ tenantId: tenant.id, name: "Gestora", email: "painel-vistorias@example.com", roles: ["tenant_admin"] });
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const get = async (path: string, permissions: string) => {
      const headers = { "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": "tenant_admin", "x-permissions": permissions };
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1${path}`, { headers });
      return { status: response.status, body: (await response.json()) as any };
    };
    const detail = `/checklist-runs/${randomUUID()}/overview`;
    const sheet = `/checklist-runs/${randomUUID()}/print`;
    for (const path of ["/checklist-runs/overview", detail, sheet]) assert.equal((await get(path, "work_orders:read")).status, 403, path);
    const allowed = await get("/checklist-runs/overview?status=", "checklist_runs:read");
    assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
    assert.deepEqual(Object.keys(allowed.body.data).sort(), ["byType", "completedLast7Days", "counters", "generatedAt", "items", "nextCursor"]);
    assert.equal((await get(detail, "checklist_runs:read")).status, 404);
    const missing = await get(sheet, "checklist_runs:read");
    assert.equal(missing.status, 404);
    assert.equal(missing.body.reason ?? missing.body.error?.reason, "checklist_run_not_found");
    assert.equal((await get("/checklist-runs/overview?range=30d", "checklist_runs:read")).status, 400);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
