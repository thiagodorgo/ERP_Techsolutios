import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import type { LegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation.repository.js";
import { LegacyReconciliationHttpError, LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";
import { syntheticReconciliationSnapshot } from "./legacy-reconcile-test-support.js";

test("B-LEG-M14-09 HTTP: relatório exige módulo+tela, recusa plataforma e devolve só agregados", async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const { createApp } = await import("../src/app.js");
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização sintética", modules: [] });
  const user = core.createUser({ tenantId: tenant.id, name: "Usuário sintético", email: "synthetic@example.invalid", roles: ["finance"] });
  const report = reconcileLegacySnapshot(syntheticReconciliationSnapshot());
  const service = new LegacyReconciliationService(new RouteReconciliationRepository(tenant.id, report), {
    listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
  });
  const app = createApp(new MemoryCoreSaasAdapter(core), { resolveLegacyReconciliationService: async () => service });
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const path = `/api/v1/legacy-import/batches/${report.batchId}/reconciliation`;
  const headers = {
    "x-tenant-id": tenant.id,
    "x-user-id": user.id,
    "x-role": "finance",
    "x-permissions": "legacy_import:read,legacy_import:read_reconciliation",
  };
  try {
    const response = await fetch(`${base}${path}`, { headers });
    assert.equal(response.status, 200);
    const body = await response.json() as { data: { integritySha256: string; status: string; dimensions: Record<string, unknown> } };
    assert.equal(body.data.integritySha256, report.integritySha256);
    assert.equal(body.data.status, "ready");
    assert.deepEqual(Object.keys(body.data.dimensions).sort(), ["counts", "fiscal", "media", "money", "parity"]);
    const serialized = JSON.stringify(body);
    for (const forbidden of ["row-1", "row-2", "settlement-1", "tenant_id", "storage_key", "base64", "payload"]) {
      assert.equal(serialized.includes(forbidden), false, forbidden);
    }

    const onlyModule = await fetch(`${base}${path}`, { headers: { ...headers, "x-permissions": "legacy_import:read" } });
    assert.equal(onlyModule.status, 403);
    const onlyScreen = await fetch(`${base}${path}`, { headers: { ...headers, "x-permissions": "legacy_import:read_reconciliation" } });
    assert.equal(onlyScreen.status, 403);
    const platform = await fetch(`${base}${path}`, {
      headers: { ...headers, "x-role": "platform_admin", "x-permissions": "platform:legacy-import:read" },
    });
    assert.equal(platform.status, 403);

    const invalidBatch = await fetch(`${base}/api/v1/legacy-import/batches/not-a-uuid/reconciliation`, { headers });
    assert.equal(invalidBatch.status, 400);
    const unknownBatch = await fetch(`${base}/api/v1/legacy-import/batches/${randomUUID()}/reconciliation`, { headers });
    assert.equal(unknownBatch.status, 404);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

class RouteReconciliationRepository implements LegacyReconciliationRepository {
  constructor(private readonly tenantId: string, private readonly report: ReturnType<typeof reconcileLegacySnapshot>) {}

  async save(): Promise<void> {}

  async list(tenantId: string, batchId: string) {
    assert.equal(tenantId, this.tenantId);
    if (batchId !== this.report.batchId) return [];
    const now = new Date();
    return (["counts", "money", "fiscal", "media", "parity"] as const).map((dimension) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      import_batch_id: this.report.batchId,
      report_version: this.report.version,
      dimension,
      status: this.report.status,
      result: { data: this.report[dimension], blockers: [] },
      integrity_sha256: this.report.integritySha256,
      generated_by: null,
      created_at: now,
      updated_at: now,
    })) as never;
  }
}

test("B-LEG-M14-09 serviço: sem a chave de tela o próprio serviço recusa, mesmo sem o router", async () => {
  const report = reconcileLegacySnapshot(syntheticReconciliationSnapshot());
  const repository = new RouteReconciliationRepository("tenant-synthetic", report);
  const service = new LegacyReconciliationService(repository);
  const actor = {
    tenantId: "tenant-synthetic",
    userId: "user-synthetic",
    roles: ["finance"],
    permissions: ["legacy_import:read"],
    explicitPermissions: true,
  } as never;

  await assert.rejects(
    service.get(actor, report.batchId),
    (error: unknown) => error instanceof LegacyReconciliationHttpError && error.statusCode === 403 && error.reason === "permission_required",
  );
});
