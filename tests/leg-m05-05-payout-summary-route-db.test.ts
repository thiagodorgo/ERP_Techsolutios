import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import { PrismaLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation-prisma.repository.js";
import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";
import { syntheticReconciliationSnapshot } from "./legacy-reconcile-test-support.js";

test("B-LEG-M05-05 T-09 -db: GET publica o resumo e bloqueia diferença de uma linha", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório");
  const client = createPrismaClient(process.env.DATABASE_URL);
  const tenantIds: string[] = [];
  try {
    process.env.LOG_LEVEL = "silent";
    process.env.CORE_SAAS_PERSISTENCE = "memory";
    const { createApp } = await import("../src/app.js");
    const store = new InMemoryCoreSaasStore();
    const core = new CoreSaasRegistry(store);
    const memoryTenant = core.createTenant({ name: "Organização sintética", modules: [] });
    const user = core.createUser({ tenantId: memoryTenant.id, name: "Usuário sintético", email: "synthetic@example.invalid", roles: ["finance"] });
    const suffix = randomUUID();
    const tenant = await client.tenant.create({ data: { name: `m05-${suffix}`, slug: `m05-${suffix}` } });
    tenantIds.push(tenant.id);
    store.saveTenant({ ...memoryTenant, id: tenant.id });
    store.saveUser({ ...user, tenantId: tenant.id });
    const other = await client.tenant.create({ data: { name: `m05-other-${suffix}`, slug: `m05-other-${suffix}` } });
    tenantIds.push(other.id);
    const summary = { version: 1, rowsRead: 8, rowsArchived: 7, draftsCreated: 3, issuesByCode: { M05_E01: 1, M05_E02: 2, M05_E03: 3, M05_E04: 4, M05_E05: 5, M05_E06: 6 } };
    const batch = await client.legacyImportBatch.create({ data: {
      tenant_id: tenant.id, source_snapshot: "synthetic", extractor_version: "v1", transformer_version: "v1", dictionary_version: "v1", scope: "archive",
      checkpoint: { m05PayoutSummary: { ...summary, privateField: "private-marker" } },
    } });
    const repository = new PrismaLegacyReconciliationRepository(client);
    assert.equal(await repository.payoutSummary(other.id, batch.id), undefined);
    assert.equal(await repository.payoutSummary(tenant.id, randomUUID()), undefined);
    const report = reconcileLegacySnapshot({ ...syntheticReconciliationSnapshot(), batchId: batch.id });
    assert.equal(report.status, "ready");
    await repository.save(tenant.id, null, report);
    const service = new LegacyReconciliationService(repository, { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] });
    const app = createApp(new MemoryCoreSaasAdapter(core), { resolveLegacyReconciliationService: async () => service });
    const server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    try {
      const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/legacy-import/batches/${batch.id}/reconciliation`;
      const read = async (query: string) => {
        const response = await fetch(`${endpoint}${query}`, { headers: {
          "x-tenant-id": tenant.id, "x-user-id": user.id, "x-role": "finance", "x-permissions": "legacy_import:read,legacy_import:read_reconciliation",
        } });
        assert.equal(response.status, 200);
        const body = await response.json() as { data: { status: string; version: string; m05PayoutSummary: unknown; m05PayoutSummaryBlockReason?: string } };
        assert.equal(JSON.stringify(body).includes("private-marker"), false);
        assert.equal(body.data.version, report.version);
        return body.data;
      };
      const versionQuery = `?version=${encodeURIComponent(report.version)}`;
      for (const query of ["", versionQuery]) {
        const data = await read(query);
        assert.deepEqual(data.m05PayoutSummary, summary);
        assert.equal(data.status, "blocked");
      }
      const { version: _version, ...unversioned } = summary;
      const unrecognizedVersion = "resumo de versão não reconhecida";
      for (const [malformed, reason] of [
        [{ ...summary, rowsArchived: "8" }, undefined],
        [unversioned, unrecognizedVersion],
        [null, unrecognizedVersion],
        [{ ...summary, version: 2 }, unrecognizedVersion],
        [{ version: "2" }, unrecognizedVersion],
      ] as const) {
        await client.legacyImportBatch.update({
          where: { id: batch.id },
          data: { checkpoint: { m05PayoutSummary: malformed } },
        });
        for (const query of ["", versionQuery]) {
          const data = await read(query);
          assert.equal(data.m05PayoutSummary, undefined);
          assert.equal(data.status, "blocked");
          assert.equal(data.m05PayoutSummaryBlockReason, reason);
        }
      }
      await client.legacyImportBatch.update({ where: { id: batch.id }, data: { checkpoint: {} } });
      for (const query of ["", versionQuery]) {
        const data = await read(query);
        assert.equal(data.m05PayoutSummary, undefined);
        assert.equal(data.status, "ready");
        assert.equal(data.m05PayoutSummaryBlockReason, undefined);
      }
      const balanced = { ...summary, rowsArchived: 8 };
      await client.legacyImportBatch.update({ where: { id: batch.id }, data: { checkpoint: { m05PayoutSummary: balanced } } });
      const data = await read(versionQuery);
      assert.deepEqual(data.m05PayoutSummary, balanced);
      assert.equal(data.status, "ready");
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  } finally {
    await client.legacyReconciliationResult.deleteMany({ where: { tenant_id: { in: tenantIds } } });
    await client.legacyImportBatch.deleteMany({ where: { tenant_id: { in: tenantIds } } });
    await client.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await client.$disconnect();
  }
});
