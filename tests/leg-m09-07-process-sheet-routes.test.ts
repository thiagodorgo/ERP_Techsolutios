import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { createApp } from "../src/app.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";

test("T-DFE-08 HTTP planilha e download usam impound:read; relatório comum mantém suas permissões", async () => {
  const app = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const tenantId = randomUUID();
  const userId = randomUUID();
  const get = (path: string, permissions: string) => fetch(`${base}${path}`, { headers: {
    "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "manager", "x-permissions": permissions,
  } });
  try {
    assert.equal((await get("/impound-processes", "impound:read")).status, 200);
    const exportPath = "/reports/process-movements/export?profile=process_sheet&format=csv";
    const file = await get(exportPath, "impound:read");
    assert.equal(file.status, 200);
    assert.equal((await file.text()).replace(/^\ufeff/, "").split("\r\n")[0]!.split(";").length, 14);
    assert.equal((await get(exportPath, "reports:read,reports:export")).status, 403);
    const job = `/reports/process-movements/exports/${randomUUID()}?profile=process_sheet`;
    assert.equal((await get(job, "impound:read")).status, 404, "a permissão da lista alcança o download; job ausente continua ausente");
    assert.equal((await get(job, "reports:read,reports:export")).status, 403);
    assert.equal((await get("/reports/process-movements/export?format=csv", "impound:read")).status, 403);
    assert.equal((await get("/reports/process-movements/export?format=csv", "reports:read")).status, 403);
    assert.equal((await get("/reports/process-movements/export?format=csv", "reports:read,reports:export")).status, 200);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
