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

test("B-LEG-M14-09 HTTP: relatório exige módulo+tela, recusa plataforma e devolve só agregados", async (t) => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const { createApp } = await import("../src/app.js");
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização sintética", modules: [] });
  const user = core.createUser({ tenantId: tenant.id, name: "Usuário sintético", email: "synthetic@example.invalid", roles: ["finance"] });
  const report = reconcileLegacySnapshot(syntheticReconciliationSnapshot());
  const repository = new RouteReconciliationRepository(tenant.id, report);
  const service = new LegacyReconciliationService(repository, {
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
    const original = body.data;
    assert.equal(Object.hasOwn(original, "m05PayoutSummary"), false);
    const summary = { version: 1, rowsRead: 8, rowsArchived: 7, draftsCreated: 3, issuesByCode: { M05_E01: 1, M05_E02: 2, M05_E03: 3, M05_E04: 4, M05_E05: 5, M05_E06: 6 } };
    repository.checkpoint = { ...summary, privateField: "private-marker", issuesByCode: { ...summary.issuesByCode, privateField: "private-marker" } };
    const withSummary = await (await fetch(`${base}${path}`, { headers })).json() as { data: typeof original & { m05PayoutSummary: unknown } };
    assert.deepEqual(withSummary.data.m05PayoutSummary, summary);
    assert.equal(withSummary.data.status, "blocked");
    assert.equal(JSON.stringify(withSummary).includes("private-marker"), false);
    repository.secondVersion = true;
    const selected = await (await fetch(`${base}${path}?version=legacy_reconciliation%402`, { headers })).json() as { data: { version: string; status: string; m05PayoutSummary: unknown; reports?: unknown } };
    assert.equal(selected.data.version, "legacy_reconciliation@2");
    assert.deepEqual(selected.data.m05PayoutSummary, summary);
    assert.equal(selected.data.status, "blocked");
    assert.equal(selected.data.reports, undefined);
    repository.secondVersion = false;
    const { version: _version, ...unversioned } = summary;
    for (const query of ["", `?version=${encodeURIComponent(report.version)}`]) {
      const mode = query ? "por versão" : "padrão";
      const read = async (checkpoint: unknown) => {
        repository.checkpoint = checkpoint;
        const response = await fetch(`${base}${path}${query}`, { headers });
        assert.equal(response.status, 200);
        return (await response.json() as { data: typeof original }).data;
      };
      await t.test(`CA-09/J1-01: resumo presente sem versão identificável bloqueia GET ${mode}`, async () => {
        for (const malformed of [unversioned, { ...summary, version: null }, { ...summary, version: "1" }, null, [], false]) {
          assert.deepEqual(await read(malformed), {
            ...original,
            status: "blocked",
            m05PayoutSummaryBlockReason: "resumo de versão não reconhecida",
          });
        }
      });
      await t.test(`CA-09/J1-02: resumo v1 inválido bloqueia GET ${mode}`, async () => {
        for (const malformed of [
          { ...summary, rowsRead: -1 }, { ...summary, rowsArchived: 1.5 }, { ...summary, draftsCreated: "3" },
          { ...summary, issuesByCode: { M05_E01: 1 } },
          { ...summary, issuesByCode: { ...summary.issuesByCode, M05_E06: -1 } },
        ]) {
          assert.deepEqual(await read(malformed), { ...original, status: "blocked" });
        }
      });
      await t.test(`CA-09/J1-02: lote histórico sem resumo conserva GET ${mode}`, async () => {
        assert.deepEqual(await read(undefined), original);
      });
      await t.test(`CA-09/J2-01: resumo com versão futura ou desconhecida bloqueia GET ${mode} com motivo`, async () => {
        for (const checkpoint of [
          { ...summary, version: 2, rowsArchived: summary.rowsRead },
          { ...summary, version: 2 },
          { ...summary, version: 2, rowsRead: -1 },
          { version: 2 },
          { ...summary, version: 0 },
          { ...summary, version: "2" },
          unversioned,
        ]) {
          const data = await read(checkpoint);
          assert.equal(data.status, "blocked");
          assert.deepEqual(data, {
            ...original,
            status: "blocked",
            m05PayoutSummaryBlockReason: "resumo de versão não reconhecida",
          });
        }
      });
    }
    repository.checkpoint = undefined;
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
  checkpoint: unknown;
  secondVersion = false;
  private readonly now = new Date();
  constructor(private readonly tenantId: string, private readonly report: ReturnType<typeof reconcileLegacySnapshot>) {}

  async save(): Promise<void> {}

  async payoutSummary(tenantId: string, batchId: string) {
    assert.equal(tenantId, this.tenantId);
    return batchId === this.report.batchId ? this.checkpoint : undefined;
  }

  async list(tenantId: string, batchId: string) {
    assert.equal(tenantId, this.tenantId);
    if (batchId !== this.report.batchId) return [];
    const now = this.now;
    const rows = (["counts", "money", "fiscal", "media", "parity"] as const).map((dimension) => ({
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
    }));
    return (this.secondVersion ? [...rows, ...[...rows, { ...rows[0]!, dimension: "geography", result: { data: {}, blockers: [] } }].map((row) => ({ ...row, report_version: "legacy_reconciliation@2" }))] : rows) as never;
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
