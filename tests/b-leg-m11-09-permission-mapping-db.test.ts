import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { PrismaLegacyUserReconciliationRepository } from "../src/modules/legacy-import/legacy-user-reconciliation-prisma.repository.js";
import { resolveLegacyPermissionMapping } from "../src/modules/legacy-import/legacy-permission-mapping.js";
import {
  LEGACY_USER_COLUMNS,
  reconcileLegacyUser,
  type LegacyUserRow,
} from "../src/modules/legacy-import/legacy-user-reconciliation.js";
import { syntheticLegacyProfileMap } from "./helpers/legacy-permission-map-fixture.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const databaseUrl = process.env.DATABASE_URL;
const businessTimeZone = "America/Sao_Paulo";

const postgres = {
  skip: databaseUrl ? false : "Executado no backend-postgres do CI.",
};

async function fixture(t: test.TestContext) {
  const admin = createPrismaClient(databaseUrl!);
  const role = await createEphemeralRole(admin, databaseUrl!);
  const slug = `legacy-profile-${randomUUID()}`;
  const tenant = await admin.tenant.create({ data: { name: "Revisão de autoridade", slug } });
  const where = { tenant_id: tenant.id };
  t.after(async () => {
    try {
      await admin.legacyUserReconciliation.deleteMany({ where });
      await admin.legacyRecordMap.deleteMany({ where });
      await admin.historicalRecord.deleteMany({ where });
      await admin.legacyImportIssue.deleteMany({ where });
      await admin.legacyImportBatch.deleteMany({ where });
      await admin.user.deleteMany({ where });
      await admin.tenant.delete({ where: { id: tenant.id } });
    } finally {
      await role.drop();
      await admin.$disconnect();
    }
  });
  const imports = new PrismaLegacyImportRepository(role.client);
  const reconciliations = new PrismaLegacyUserReconciliationRepository(role.client);
  const batch = await imports.createBatch(tenant.id, {
    sourceSnapshot: "snapshot-sintetico",
    extractorVersion: "1",
    transformerVersion: "m11-09@1",
    dictionaryVersion: "m14-04@1",
    scope: "people",
  });
  const empty = Object.fromEntries(LEGACY_USER_COLUMNS.map((column) => [column, null])) as LegacyUserRow;
  return { tenant, where, role, reconciliations, batch, empty };
}

test("B-LEG-M11-09 T-12: persiste a revisão de autoridade sem criar usuário", postgres, async (t) => {
  const { tenant, where, role, reconciliations, batch, empty } = await fixture(t);
  const row: LegacyUserRow = {
    ...empty,
    us_id: "LEG-001",
    us_nome: "Pessoa Sintética",
    us_email: "autoridade@example.invalid",
    us_status: "S",
    us_autoridade: "42",
  };
  const decision = reconcileLegacyUser(row, {
    cutoverAt: new Date("2026-12-01T15:00:00Z"),
    businessTimeZone,
    organizationMapping: { version: "mapa-v1", approvedByRole: "group_admin", bothCompaniesResolved: true },
    permissionMapping: resolveLegacyPermissionMapping(row, undefined),
    operationalScopeResolved: true,
  });

  const saved = await reconciliations.persist(tenant.id, { importBatchId: batch.id, businessTimeZone, decision });
  const readBack = await reconciliations.listByTenant(tenant.id);
  assert.equal(readBack.length, 1);
  const { id, status, reason, next_action, user_id } = readBack[0]!;
  assert.deepEqual({ id, status, reason, next_action, user_id }, {
    id: saved.id,
    status: "authority_review",
    reason: "authority_without_recent_proof",
    next_action: "review_authority_individually",
    user_id: null,
  });
  const users = await withTenantRls(role.client, tenant.id, (tx) => tx.user.count({ where }));
  assert.equal(users, 0);
});

const profileMap = syntheticLegacyProfileMap([
  { legacyProfileKey: "12", categories: "CONS+PAGAR", capabilities: ["P08", "F06", "F07"], undetermined: ["F10", "F11"] },
]);

function suggestion(empty: LegacyUserRow, key: string, mapped = true) {
  const row = {
    ...empty,
    us_id: key,
    us_nome: "Pessoa Sintética",
    us_email: "perfil@example.invalid",
    us_status: "S",
    us_nivel: " 12 ",
  };
  return reconcileLegacyUser(row, {
    cutoverAt: new Date("2026-12-01T15:00:00Z"),
    businessTimeZone,
    activityEvidence: { occurredAt: new Date("2026-11-01T15:00:00Z"), sourceRef: key, unambiguous: true },
    organizationMapping: { version: "mapa-v1", approvedByRole: "group_admin", bothCompaniesResolved: true },
    permissionMapping: resolveLegacyPermissionMapping(row, mapped ? profileMap : undefined),
    operationalScopeResolved: true,
  });
}

test("B-LEG-M11-09 T-06: persist grava a sugestão sem atribuição, sem concessão e sem duplicar", postgres, async (t) => {
  const { tenant, where, role, reconciliations, batch, empty } = await fixture(t);
  const input = { importBatchId: batch.id, businessTimeZone };
  const mapped = suggestion(empty, "LEG-101");
  const pending = suggestion(empty, "LEG-102", false);
  assert.deepEqual(mapped.mappedRoleKeys, ["legacy_consultation"]);
  assert.ok(mapped.mappedPermissionKeys.length > 0);
  assert.deepEqual(mapped.withheldCapabilities, ["F10", "F11"]);
  assert.equal(pending.permissionMappingIssue, "map_missing");
  const saved = await reconciliations.persist(tenant.id, { ...input, decision: mapped });
  assert.equal(saved.status, "awaiting_invitation");
  assert.ok(saved.user_id);
  const unresolved = await reconciliations.persist(tenant.id, { ...input, decision: pending });
  assert.equal(unresolved.status, "permission_pending");
  assert.equal(unresolved.user_id, null);
  assert.deepEqual(unresolved.mapped_role_keys, []);
  assert.deepEqual(unresolved.mapped_permission_keys, []);
  assert.deepEqual(unresolved.withheld_capabilities, []);

  const collision = await reconciliations.persist(tenant.id, { ...input, decision: suggestion(empty, "LEG-103") });
  assert.equal(collision.status, "identity_pending");
  assert.equal(collision.reason, "email_conflicts_with_current_user");
  assert.equal(collision.next_action, "review_identity");
  assert.equal(collision.user_id, null);

  for (const [decision, original] of [[mapped, saved], [pending, unresolved]] as const) {
    const replay = await reconciliations.persist(tenant.id, {
      ...input, decision: suggestion(empty, decision.sourceKey, decision === pending),
    });
    assert.deepEqual(replay, original);
    assert.equal(replay.legacy_profile_key, decision.legacyProfileKey);
    assert.equal(replay.permission_mapping_version, decision.permissionMappingVersion);
    assert.equal(replay.permission_mapping_issue, decision.permissionMappingIssue);
    assert.deepEqual(replay.mapped_role_keys, decision.mappedRoleKeys);
    assert.deepEqual(replay.mapped_permission_keys, decision.mappedPermissionKeys);
    assert.deepEqual(replay.withheld_capabilities, decision.withheldCapabilities);
  }
  const rows = await reconciliations.listByTenant(tenant.id);
  assert.equal(rows.length, 3);
  await withTenantRls(role.client, tenant.id, async (tx) => {
    assert.deepEqual(await tx.user.findMany({ where, select: { id: true, status: true } }), [{ id: saved.user_id, status: "inactive" }]);
    assert.equal(await tx.userRoleAssignment.count({ where }), 0);
    assert.equal(await tx.userPermissionGrant.count({ where }), 0);
    const history = await tx.historicalRecord.findMany({ where });
    assert.equal(history.length, 3);
    for (const record of history) assert.equal((record.payload as Record<string, unknown>).us_nivel, " 12 ");
  });
});

test("B-LEG-M11-09 T-09: organização B não lê nem recebe o mapeamento da A", postgres, async (t) => {
  const a = await fixture(t);
  const b = await fixture(t);
  const decision = suggestion(a.empty, "LEG-201");
  const saved = await a.reconciliations.persist(a.tenant.id, { importBatchId: a.batch.id, businessTimeZone, decision });
  assert.equal(saved.tenant_id, a.tenant.id);
  assert.deepEqual(saved.mapped_role_keys, ["legacy_consultation"]);
  assert.deepEqual(await a.reconciliations.listByTenant(b.tenant.id), []);
  const other = await a.reconciliations.persist(b.tenant.id, {
    importBatchId: b.batch.id, businessTimeZone, decision: suggestion(b.empty, decision.sourceKey, false),
  });
  assert.equal(other.tenant_id, b.tenant.id);
  assert.notEqual(other.id, saved.id);
  assert.equal(other.status, "permission_pending");
  assert.deepEqual(other.mapped_role_keys, []);
  assert.deepEqual(other.mapped_permission_keys, []);
  assert.deepEqual(await a.reconciliations.listByTenant(b.tenant.id), [other]);
  assert.deepEqual(await a.reconciliations.listByTenant(a.tenant.id), [saved]);
});
