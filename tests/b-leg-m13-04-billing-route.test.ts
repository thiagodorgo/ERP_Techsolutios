import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { createApp } from "../src/app.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";

test("faturamento exige leitura e dinheiro; exportação exige export", async (t) => {
  const app = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore())));
  const server = app.listen(0);
  t.after(() => new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/reports/billing`;
  const headers = { "x-tenant-id": "11111111-1111-4111-8111-111111111111", "x-user-id": "33333333-3333-4333-8333-333333333333", "x-role": "manager" };
  const query = "?view=vehicles&from=2026-01-01&to=2026-01-31";
  const denied = await fetch(base + query, { headers: { ...headers, "x-permissions": "reports:read" } });
  assert.equal(denied.status, 403);
  const deniedExport = await fetch(base + "/export" + query + "&format=csv", { headers: { ...headers, "x-permissions": "reports:read,reports:money:read" } });
  assert.equal(deniedExport.status, 403);
  const invalid = await fetch(base + "?view=invalid", { headers: { ...headers, "x-permissions": "reports:read,reports:money:read" } });
  assert.equal(invalid.status, 400);
  const unavailable = await fetch(base + query, { headers: { ...headers, "x-permissions": "reports:read,reports:money:read" } });
  assert.equal(unavailable.status, 503);
});
