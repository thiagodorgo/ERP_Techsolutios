import assert from "node:assert/strict";
import test from "node:test";

import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { ROLE_PERMISSIONS } from "../src/modules/core-saas/permissions/catalog.js";
import { LegacyArchiveError, LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";
import { legacyArchiveSelectionHash } from "../src/modules/legacy-archive/legacy-archive.audit.js";
import { FakeLegacyArchiveRepository, TENANT_A, USER_ADMIN, USER_FINANCE, memoryApprovalService } from "./legacy-archive-test-support.js";

const filters = { screen: "yard", sourceTable: "status_veiculos" } as const;
const actor: AuthenticatedActor = { tenantId: TENANT_A, userId: USER_FINANCE, roles: ["finance"], permissions: ROLE_PERMISSIONS.finance, explicitPermissions: false };

test("B-LEG-M14-03 E1: qualquer exportação com linha exige aprovação de outro admin", async () => {
  const repository = new FakeLegacyArchiveRepository();
  const service = new LegacyArchiveService(repository, async () => memoryApprovalService());
  await assert.rejects(service.export(actor, filters), (error: unknown) => error instanceof LegacyArchiveError && error.reason === "approval_required");
  assert.equal(repository.exports.length, 1);
  assert.match(JSON.stringify(repository.exports[0].metadata), /"result":"denied"/);
});

test("B-LEG-M14-03 E1b: recorte vazio não consome aprovação, mas deixa auditoria", async () => {
  const repository = new FakeLegacyArchiveRepository();
  repository.records = [];
  const service = new LegacyArchiveService(repository, async () => memoryApprovalService());
  const result = await service.export(actor, filters);
  assert.deepEqual(result.records, []);
  assert.equal(repository.exports.length, 1);
  assert.match(JSON.stringify(repository.exports[0].metadata), /"record_count":0/);
});

test("B-LEG-M14-03 E2: aprovação vinculada ao conjunto gera auditoria allowlisted e é uso único", async () => {
  const repository = new FakeLegacyArchiveRepository();
  const recordIds = repository.records.map((record) => record.id);
  repository.approval = {
    id: "40000000-0000-4000-8000-000000000001",
    entity_type: "legacy_archive_export",
    entity_id: legacyArchiveSelectionHash(filters, recordIds),
    status: "approved",
    requested_by_user_id: USER_FINANCE,
    decided_by_user_id: USER_ADMIN,
    decided_at: new Date(),
  };
  const service = new LegacyArchiveService(repository, async () => memoryApprovalService());
  const exported = await service.export(actor, filters, repository.approval.id);
  assert.equal(exported.records.length, 1);
  assert.equal(repository.exports.length, 1);
  const serialized = JSON.stringify(repository.exports[0]);
  for (const forbidden of ["payload", "tenant_id", "source_key", "storage_key", "token"]) assert.equal(serialized.includes(forbidden), false);
  await assert.rejects(service.export(actor, filters, repository.approval.id), (error: unknown) => error instanceof LegacyArchiveError && error.reason === "approval_already_consumed");
});

test("B-LEG-M14-03 E3: aprovação vencida ou pelo próprio solicitante falha fechada", async () => {
  for (const approval of [
    { decided_by_user_id: USER_ADMIN, decided_at: new Date(Date.now() - 25 * 60 * 60 * 1000) },
    { decided_by_user_id: USER_FINANCE, decided_at: new Date() },
  ]) {
    const repository = new FakeLegacyArchiveRepository();
    repository.approval = {
      id: "40000000-0000-4000-8000-000000000001",
      entity_type: "legacy_archive_export",
      entity_id: legacyArchiveSelectionHash(filters, repository.records.map((record) => record.id)),
      status: "approved",
      requested_by_user_id: USER_FINANCE,
      ...approval,
    };
    const service = new LegacyArchiveService(repository, async () => memoryApprovalService());
    await assert.rejects(service.export(actor, filters, repository.approval.id), (error: unknown) => error instanceof LegacyArchiveError && error.reason === "approval_required");
    const expectedResult = approval.decided_at.getTime() < Date.now() - 24 * 60 * 60 * 1000 ? "expired" : "denied";
    assert.match(JSON.stringify(repository.exports[0].metadata), new RegExp(`"result":"${expectedResult}"`));
  }
});
