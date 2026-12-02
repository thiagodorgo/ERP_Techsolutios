import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { LegacyImportIssuesService } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import type { LegacyImportIssueRepository } from "../src/modules/legacy-import/legacy-import-issues.repository.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";

test("B-LEG-M14-06 HTTP: lista exige as duas chaves e não expõe payload nem chave original", async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const { createApp } = await import("../src/app.js");
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização sintética", modules: [] });
  const user = core.createUser({ tenantId: tenant.id, name: "Usuário sintético", email: "synthetic@example.invalid", roles: ["finance"] });
  const service = new LegacyImportIssuesService(new RouteIssueRepository(tenant.id));
  const app = createApp(new MemoryCoreSaasAdapter(core), { resolveLegacyImportIssuesService: async () => service });
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const headers = {
    "x-tenant-id": tenant.id,
    "x-user-id": user.id,
    "x-role": "finance",
    "x-permissions": "legacy_import:read,legacy_import:read_holds",
  };
  try {
    const response = await fetch(`${base}/api/v1/legacy-import/issues`, { headers });
    assert.equal(response.status, 200);
    const serialized = JSON.stringify(await response.json());
    assert.match(serialized, /opaque-reference/);
    for (const forbidden of ["payload", "source_key\"", "tenant_id", "base64", "storage_key"]) {
      assert.equal(serialized.includes(forbidden), false, forbidden);
    }
    const onlyRead = await fetch(`${base}/api/v1/legacy-import/issues`, {
      headers: { ...headers, "x-permissions": "legacy_import:read" },
    });
    assert.equal(onlyRead.status, 403);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

class RouteIssueRepository implements LegacyImportIssueRepository {
  constructor(private readonly tenantId: string) {}
  async list(tenantId: string) {
    assert.equal(tenantId, this.tenantId);
    const now = new Date();
    return [{
      id: randomUUID(), tenant_id: tenantId, import_batch_id: randomUUID(), source_table: "veiculos",
      source_key_ref: "opaque-reference", issue_code: "DATE_IMPOSSIBLE", severity: "review", state: "open",
      reason: "Data inválida preservada para decisão humana.", resolution_note: null, resolved_by: null,
      resolved_at: null, created_by: null, updated_by: null, created_at: now, updated_at: now,
    }] as never;
  }
  async countOpenBlockingIssues() { return 0; }
  async resolveIssue(): Promise<never> { throw new Error("not_used"); }
}
