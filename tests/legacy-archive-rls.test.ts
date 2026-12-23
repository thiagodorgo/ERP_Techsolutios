import assert from "node:assert/strict";
import test from "node:test";

import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";
import { FakeLegacyArchiveRepository, TENANT_A, TENANT_B, USER_ADMIN, historicalRecord, memoryApprovalService } from "./legacy-archive-test-support.js";

test("B-LEG-M14-03 I1: lista e detalhe nunca atravessam a organização do ator", async () => {
  const repository = new FakeLegacyArchiveRepository();
  repository.records = [
    historicalRecord({ tenant_id: TENANT_A, id: "30000000-0000-4000-8000-000000000001" }),
    historicalRecord({ tenant_id: TENANT_B, id: "30000000-0000-4000-8000-000000000002" }),
  ];
  const service = new LegacyArchiveService(repository, async () => memoryApprovalService());
  const actor: AuthenticatedActor = { tenantId: TENANT_A, userId: USER_ADMIN, roles: ["tenant_admin"], permissions: ROLE_PERMISSIONS.tenant_admin, explicitPermissions: false };
  const page = await service.list(actor, { screen: "yard", sourceTable: "status_veiculos", limit: 50 });
  assert.deepEqual(page.records.map((record) => record.id), ["30000000-0000-4000-8000-000000000001"]);
  await assert.rejects(service.get(actor, "30000000-0000-4000-8000-000000000002", { screen: "yard", sourceTable: "status_veiculos" }), /Registro não encontrado/);
  assert.ok(repository.calls.every((call) => call.endsWith(TENANT_A)));
});

test("B-LEG-M14-03 I2: repositório Prisma fixa tenant explícito e usa withTenantRls", async () => {
  const source = await import("node:fs/promises").then((fs) => fs.readFile(new URL("../src/modules/legacy-archive/legacy-archive-prisma.repository.ts", import.meta.url), "utf8"));
  assert.match(source, /withTenantRls\(this\.client, tenantId/);
  assert.match(source, /function buildWhere[\s\S]*?tenant_id: tenantId,[\s\S]*?source_table: filters\.sourceTable/);
  assert.match(source, /where\.business_date = \{ gte: filters\.businessDateFrom, lt: filters\.businessDateTo \}/);
  assert.doesNotMatch(source, /findMany\(\{\s*orderBy/);
});
