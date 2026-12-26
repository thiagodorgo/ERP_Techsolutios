import assert from "node:assert/strict";
import test from "node:test";
import { LegacyArchiveError, LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";
import { FINANCIAL_LEGACY_SOURCES, SCREEN_SOURCES, parseLegacyArchiveFilters } from "../src/modules/legacy-archive/legacy-archive.validators.js";
import { isLegacyArchiveSourceTable, payloadSchemaVersion } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { FakeLegacyArchiveRepository, TENANT_A, USER_FINANCE, memoryApprovalService } from "./legacy-archive-test-support.js";

test("evidencia: nova fonte so fica sob portao financeiro", async () => {
  assert.equal(isLegacyArchiveSourceTable("conferencia_evidencia"), true);
  assert.equal(payloadSchemaVersion("conferencia_evidencia" as never), "conferencia_evidencia@1");
  assert.ok(FINANCIAL_LEGACY_SOURCES.includes("conferencia_evidencia" as never));
  assert.ok(SCREEN_SOURCES.yard.includes("conferencia_evidencia" as never));
  assert.equal(parseLegacyArchiveFilters({ screen: "yard", source_table: "conferencia_evidencia" }).sourceTable, "conferencia_evidencia");
  const repository = new FakeLegacyArchiveRepository();
  const service = new LegacyArchiveService(repository, async () => memoryApprovalService());
  const actor = { tenantId: TENANT_A, userId: USER_FINANCE, roles: ["operator"], permissions: ["legacy_archive:read", "legacy_archive:read_yard"], explicitPermissions: true } as never;
  await assert.rejects(service.list(actor, { screen: "yard", sourceTable: "conferencia_evidencia", limit: 50 } as never), (e: unknown) => e instanceof LegacyArchiveError && e.reason === "financial_permission_required");
  assert.deepEqual(repository.calls, []);
});
