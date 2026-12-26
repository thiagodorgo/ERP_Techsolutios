import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { LegacyArchiveService } from "../src/modules/legacy-archive/legacy-archive.service.js";
import type { LegacyArchiveReadRepository } from "../src/modules/legacy-archive/legacy-archive-prisma.repository.js";
import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";

const actor = {
  tenantId: randomUUID(), userId: randomUUID(), roles: ["finance"],
  permissions: ["legacy_archive:read", "legacy_archive:read_financial", "legacy_import:read", "legacy_import:read_reconciliation"],
} as unknown as AuthenticatedActor;

test("reconciliation report answers one 404 to actors without organization scope", async () => {
  let reads = 0;
  const repository = { save: async () => {}, list: async () => { reads++; return []; } };
  const yardReader = { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: randomUUID() }] };
  const organizationReader = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };
  const denied = new LegacyReconciliationService(repository, yardReader);
  const organization = new LegacyReconciliationService(repository, organizationReader);
  const reason = { statusCode: 404, reason: "reconciliation_not_found" };
  await assert.rejects(denied.get(actor, randomUUID()), reason);
  assert.equal(reads, 0);
  await assert.rejects(organization.get(actor, randomUUID()), reason);
  assert.equal(reads, 1);
});

test("M03 archive and reconciliation readers refuse to run without a scope reader", async () => {
  let reads = 0;
  const repository = {
    findById: async () => { reads++; return null; },
  } as unknown as LegacyArchiveReadRepository;
  const archive = new LegacyArchiveService(repository);
  const reconciliation = new LegacyReconciliationService({ save: async () => {}, list: async () => { reads++; return []; } });
  const reason = { statusCode: 503, reason: "scope_reader_unavailable" };
  await assert.rejects(archive.get(actor, randomUUID(), { screen: "yard", sourceTable: "conta_corrente" }), reason);
  await assert.rejects(reconciliation.get(actor, randomUUID()), reason);
  assert.equal(reads, 0);
});
