import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { LEGACY_ARCHIVE_SOURCE_SYSTEM } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { resolveLegacyPermissionMapping } from "../src/modules/legacy-import/legacy-permission-mapping.js";
import { PrismaLegacyUserReconciliationRepository } from "../src/modules/legacy-import/legacy-user-reconciliation-prisma.repository.js";
import {
  LEGACY_USER_COLUMNS,
  reconcileLegacyUser,
  type LegacyUserRow,
} from "../src/modules/legacy-import/legacy-user-reconciliation.js";
import { syntheticLegacyProfileMap } from "./helpers/legacy-permission-map-fixture.js";

const databaseUrl = process.env.DATABASE_URL;
const businessTimeZone = "America/Sao_Paulo";
const profileMap = syntheticLegacyProfileMap([{ legacyProfileKey: "PERFIL-A", categories: "CONS" }]);

function planUser(sourceKey: string, { hasYard = true, hasProfile = true } = {}) {
  const row: LegacyUserRow = {
    ...Object.fromEntries(LEGACY_USER_COLUMNS.map((column) => [column, null])) as LegacyUserRow,
    us_id: sourceKey,
    us_nome: "Pessoa Sintética",
    us_email: `legado-${sourceKey}@example.invalid`,
    us_status: "S",
    us_nivel: "PERFIL-A",
    us_patio: hasYard ? "7" : null,
  };
  return reconcileLegacyUser(row, {
    businessTimeZone,
    cutoverAt: new Date("2026-12-01T15:00:00Z"),
    activityEvidence: { occurredAt: new Date("2026-12-01T14:00:00Z"), sourceRef: "evento", unambiguous: true },
    organizationMapping: { version: "v1", approvedByRole: "group_admin", bothCompaniesResolved: true },
    permissionMapping: resolveLegacyPermissionMapping(row, hasProfile ? profileMap : undefined),
    operationalScopeResolved: hasYard,
  });
}

test("T-18-db · CA-F10-4: virada guarda critérios pendentes e preserva a decisão no replay", {
  skip: databaseUrl ? false : "Executado no backend-postgres do CI.",
}, async (t) => {
  const client = createPrismaClient(databaseUrl!);
  t.after(() => client.$disconnect());
  const tenant = await client.tenant.create({
    data: { name: "Virada de usuários", slug: `virada-usuarios-${randomUUID()}` },
  });
  const where = { tenant_id: tenant.id };

  try {
    const batchData = {
      ...where,
      source_snapshot: "snapshot-sintetico",
      extractor_version: "1",
      transformer_version: "m11@1",
      dictionary_version: "1",
      scope: "people",
    };
    const { batch, commonBatch, existingUser } = await withTenantRls(client, tenant.id, async (tx) => ({
      batch: await tx.legacyImportBatch.create({ data: { ...batchData, target_yard_legacy_id: "7" } }),
      commonBatch: await tx.legacyImportBatch.create({ data: batchData }),
      existingUser: await tx.user.create({
        data: { ...where, name: "Usuário Atual", email: "legado-1@example.invalid" },
      }),
    }));
    const repo = new PrismaLegacyUserReconciliationRepository(client);
    const persist = (decision: ReturnType<typeof planUser>, importBatchId = batch.id) =>
      repo.persist(tenant.id, { importBatchId, businessTimeZone, decision });
    const ref = (key: string) => legacyIssueKeyRef(LEGACY_ARCHIVE_SOURCE_SYSTEM, "usuarios", key);

    const collision = planUser("1");
    assert.equal(collision.status, "awaiting_invitation");
    const cases = [
      { decision: collision, reason: "email_conflicts_with_current_user" },
      { decision: planUser("2", { hasYard: false }), reason: "operational_scope_unresolved" },
      { decision: planUser("3", { hasProfile: false }), reason: "permission_mapping_unresolved" },
    ] as const;

    for (const expected of cases) {
      assert.equal(await persist(expected.decision), null);
      assert.equal(await persist(expected.decision), null);
    }
    const common = await persist(planUser("4", { hasYard: false }), commonBatch.id);
    assert.ok(common);
    assert.equal(common.status, "scope_pending");
    assert.equal(common.user_id, null);

    await withTenantRls(client, tenant.id, async (tx) => {
      const issues = await tx.legacyImportIssue.findMany({ where });
      assert.deepEqual(issues.map((issue) => [
        issue.source_key_ref, issue.import_batch_id, issue.source_table, issue.issue_code, issue.severity, issue.state, issue.reason,
      ]).sort(), cases.map(({ decision, reason }) => [
        ref(decision.sourceKey), batch.id, "usuarios", "hold_missing_criteria", "review", "open", reason,
      ]).sort());
      const collisionIssue = issues.find((issue) => issue.source_key_ref === ref("1"))!;
      await tx.legacyImportIssue.update({
        where: { tenant_id_id: { ...where, id: collisionIssue.id } },
        data: { state: "accepted", resolution_note: "Revisão humana", resolved_by: existingUser.id, resolved_at: new Date() },
      });
    });

    const readDecisions = () => repo.listByTenant(tenant.id);
    const readIssues = () => withTenantRls(client, tenant.id, (tx) =>
      tx.legacyImportIssue.findMany({ where, orderBy: { source_key_ref: "asc" } }));
    const savedDecisions = await readDecisions();
    const savedIssues = await readIssues();
    const changedInput = planUser("1", { hasProfile: false });
    assert.equal(changedInput.status, "permission_pending");
    assert.equal(await persist(changedInput), null);
    assert.deepEqual(savedDecisions, [common]);
    assert.deepEqual(await readDecisions(), savedDecisions);
    assert.deepEqual(await readIssues(), savedIssues);

    await withTenantRls(client, tenant.id, async (tx) => {
      const stored = await tx.legacyUserReconciliation.findMany({ where });
      assert.deepEqual(stored, [common]);
      const history = await tx.historicalRecord.findMany({
        where,
        orderBy: { source_key: "asc" },
        select: { id: true, source_key: true, import_batch_id: true, record_class: true },
      });
      assert.deepEqual(history.map(({ source_key, import_batch_id, record_class }) => [source_key, import_batch_id, record_class]), [
        ["1", batch.id, "historical"], ["2", batch.id, "historical"], ["3", batch.id, "historical"], ["4", commonBatch.id, "historical"],
      ]);
      const maps = await tx.legacyRecordMap.findMany({
        where,
        orderBy: { source_key: "asc" },
        select: { source_key: true, target_model: true, target_id: true, import_batch_id: true },
      });
      assert.deepEqual(maps, history.map(({ id, source_key, import_batch_id }) => ({
        source_key, target_model: "HistoricalRecord", target_id: id, import_batch_id,
      })));
      assert.deepEqual(await tx.user.findMany({ where, select: { id: true } }), [{ id: existingUser.id }]);
      assert.equal(await tx.userInvitation.count({ where }), 0);
    });

    const readyForM11 = planUser("3");
    const m11 = await persist(readyForM11, commonBatch.id);
    assert.ok(m11);
    assert.equal(m11.status, "awaiting_invitation");
    assert.equal(m11.reason, "eligible_recent_activity");
    assert.equal(m11.import_batch_id, commonBatch.id);
    assert.ok(m11.user_id);
    assert.deepEqual(await persist(readyForM11, commonBatch.id), m11);
    assert.equal(await persist(cases[2].decision), null);
    assert.deepEqual(await readIssues(), savedIssues);
  } finally {
    await withTenantRls(client, tenant.id, async (tx) => {
      await tx.legacyImportIssue.deleteMany({ where });
      await tx.legacyUserReconciliation.deleteMany({ where });
      await tx.legacyRecordMap.deleteMany({ where });
      await tx.historicalRecord.deleteMany({ where });
      await tx.legacyImportBatch.deleteMany({ where });
      await tx.user.deleteMany({ where });
    });
    await client.tenant.delete({ where: { id: tenant.id } });
  }
});
