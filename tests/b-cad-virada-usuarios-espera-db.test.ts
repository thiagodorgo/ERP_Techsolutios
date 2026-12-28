import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { LEGACY_ARCHIVE_SOURCE_SYSTEM } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { PrismaLegacyImportIssueRepository } from "../src/modules/legacy-import/legacy-import-issues-prisma.repository.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { resolveLegacyPermissionMapping } from "../src/modules/legacy-import/legacy-permission-mapping.js";
import { PrismaLegacyUserReconciliationRepository } from "../src/modules/legacy-import/legacy-user-reconciliation-prisma.repository.js";
import {
  legacyUserPermissionSheet,
  legacyUserPermissionSheet,
  LEGACY_USER_COLUMNS,
  reconcileLegacyUser,
  type LegacyUserRow,
} from "../src/modules/legacy-import/legacy-user-reconciliation.js";
import { syntheticLegacyProfileMap } from "./helpers/legacy-permission-map-fixture.js";

const databaseUrl = process.env.DATABASE_URL;
const businessTimeZone = "America/Sao_Paulo";
const profileMap = syntheticLegacyProfileMap([{ legacyProfileKey: "PERFIL-A", categories: "CONS" }]);

function planUser(sourceKey: string, { hasYard = true, hasProfile = true, authority = false, hasActivity = true } = {}) {
  const row: LegacyUserRow = {
    ...Object.fromEntries(LEGACY_USER_COLUMNS.map((column) => [column, null])) as LegacyUserRow,
    us_id: sourceKey,
    us_nome: "Pessoa Sintética",
    us_email: `legado-${sourceKey}@example.invalid`,
    us_status: "S",
    us_nivel: "PERFIL-A",
    us_patio: hasYard ? "7" : null,
    us_autoridade: authority ? "42" : null,
  };
  return reconcileLegacyUser(row, {
    businessTimeZone,
    cutoverAt: new Date("2026-12-01T15:00:00Z"),
    activityEvidence: hasActivity
      ? { occurredAt: new Date("2026-12-01T14:00:00Z"), sourceRef: "evento", unambiguous: true }
      : undefined,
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
    const { batch, nextBatch, commonBatch, existingUser } = await withTenantRls(client, tenant.id, async (tx) => ({
      batch: await tx.legacyImportBatch.create({ data: { ...batchData, target_yard_legacy_id: "7" } }),
      nextBatch: await tx.legacyImportBatch.create({ data: { ...batchData, target_yard_legacy_id: "8" } }),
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
    await assert.rejects(persist(changedInput), { message: "legacy_user_cutover_replay_divergence" });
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
    const linked = await persist(cases[2].decision, nextBatch.id);
    assert.equal(linked?.status, "awaiting_invitation");
    assert.equal(linked?.user_id, m11.user_id);
    const afterReplay = await readIssues();
    const closed = afterReplay.find((issue) => issue.source_key_ref === ref("3"))!;
    assert.equal(closed.state, "resolved");
    assert.equal(closed.reason, "permission_mapping_unresolved");
    assert.equal(closed.resolved_by, m11.user_id);
    assert.ok(closed.resolution_note);
    assert.ok(closed.resolved_at);
    assert.deepEqual(afterReplay.filter((issue) => issue.id !== closed.id), savedIssues.filter((issue) => issue.id !== closed.id));
    assert.deepEqual(await persist(cases[2].decision, nextBatch.id), linked);
    assert.deepEqual(await readIssues(), afterReplay);

    const authority = planUser("5", { authority: true });
    const review = await persist(authority);
    assert.equal(review?.status, "authority_review");
    assert.equal(review?.reason, "authority_requires_individual_review");
    assert.equal(review?.next_action, "review_authority_individually");
    assert.equal(review?.user_id, null);
    assert.deepEqual(await persist(authority), review);
    const reviewHolds = (await readIssues()).filter((issue) => issue.source_key_ref === ref("5"));
    assert.deepEqual(reviewHolds.map(({ issue_code, severity, state, reason }) => [issue_code, severity, state, reason]), [
      ["hold_missing_criteria", "review", "open", "authority_requires_individual_review"],
    ]);

    await withTenantRls(client, tenant.id, async (tx) => {
      const historical = await tx.historicalRecord.findUniqueOrThrow({
        where: { tenant_id_source_table_source_key: { tenant_id: tenant.id, source_table: "usuarios", source_key: "2" } },
      });
      await tx.legacyUserReconciliation.create({
        data: {
          tenant_id: tenant.id,
          source_system: LEGACY_ARCHIVE_SOURCE_SYSTEM,
          source_table: "usuarios",
          source_key: "2",
          import_batch_id: batch.id,
          status: "scope_pending",
          reason: "operational_scope_unresolved",
          next_action: "review_operational_scope",
          business_timezone: businessTimeZone,
          cutoff_at: cases[1].decision.cutoffAt,
          historical_record_id: historical.id,
        },
      });
      assert.equal(await tx.legacyUserReconciliation.count({ where: { ...where, source_key: "5" } }), 0);
      assert.equal(await tx.user.count({ where }), 2);
      assert.equal(await tx.userInvitation.count({ where }), 0);
    });
    const { PrismaCoreSaasService } = await import("../src/modules/core-saas/services/prisma-core-saas.service.js");
    const listed = await new PrismaCoreSaasService(undefined, client).listLegacyUserSummariesForTenant(tenant.id);
    assert.deepEqual(listed.map(({ reference }) => reference), (await readDecisions()).map(({ id }) => id));
    assert.deepEqual(listed.map(({ reference }) => reference).sort(), [common.id, m11.id].sort());

    for (const { sourceKey, initialActivity } of [
      { sourceKey: "6", initialActivity: false },
      { sourceKey: "7", initialActivity: true },
    ]) {
      const initial = planUser(sourceKey, { hasActivity: initialActivity });
      const result = await persist(initial);
      assert.equal(result?.status ?? null, initialActivity ? "awaiting_invitation" : null);
      const readEffects = () => withTenantRls(client, tenant.id, async (tx) => ({
        users: await tx.user.findMany({ where, orderBy: { id: "asc" } }),
        maps: await tx.legacyRecordMap.findMany({ where: { ...where, source_key: sourceKey }, orderBy: { target_model: "asc" } }),
        invitations: await tx.userInvitation.count({ where }),
        receipts: await tx.auditLog.findMany({
          where: { ...where, action: "legacy_import.user_cutover_decided", entity_id: batch.id },
          orderBy: { id: "asc" },
        }),
      }));
      const effects = await readEffects();
      assert.deepEqual(effects.maps.map(({ target_model }) => target_model),
        initialActivity ? ["HistoricalRecord", "User"] : ["HistoricalRecord"]);
      assert.equal(effects.invitations, 0);
      assert.deepEqual(await persist(initial), result);
      const changed = planUser(sourceKey, { hasActivity: !initialActivity });
      await assert.rejects(persist(changed), { message: "legacy_user_cutover_replay_divergence" });
      assert.deepEqual(await readEffects(), effects);
      assert.equal((await persist(changed, nextBatch.id))?.status, "awaiting_invitation");
    }

    const authorityOrigin = {
      ...planUser("8", { authority: true, hasActivity: false }),
      historicalPayload: { ...planUser("8").historicalPayload, us_cod: "review-code" },
    };
    const openReview = await persist(authorityOrigin);
    assert.equal(openReview?.status, "authority_review");
    const aliasByEmail = { ...planUser("9"), normalizedEmail: authorityOrigin.normalizedEmail };
    const candidateByCode = planUser("10");
    const aliasByCode = {
      ...candidateByCode,
      historicalPayload: { ...candidateByCode.historicalPayload, us_cod: "review-code" },
    };
    const sharedMapUser = await withTenantRls(client, tenant.id, (tx) => tx.user.create({
      data: { ...where, name: "Vínculo sintético", email: "vinculo@example.invalid", document_key: "52998224725" },
    }));
    const aliasByMap = planUser("11");
    await withTenantRls(client, tenant.id, async (tx) => {
      for (const sourceKey of [authorityOrigin.sourceKey, aliasByMap.sourceKey]) {
        await tx.legacyRecordMap.create({ data: {
          ...where, source_system: LEGACY_ARCHIVE_SOURCE_SYSTEM, source_table: "usuarios",
          source_key: sourceKey, source_key_normalized: sourceKey, target_model: "User",
          target_id: sharedMapUser.id, relation_type: "1:N", import_batch_id: batch.id,
        } });
      }
    });
    const reviewEffects = () => withTenantRls(client, tenant.id, async (tx) => ({
      users: await tx.user.count({ where }),
      maps: await tx.legacyRecordMap.count({ where }),
      invitations: await tx.userInvitation.count({ where }),
      issues: await tx.legacyImportIssue.findMany({ where, orderBy: { id: "asc" } }),
    }));
    const beforeReviewReplay = await reviewEffects();
    for (const candidate of [planUser("8"), aliasByEmail, aliasByCode, aliasByMap]) {
      assert.deepEqual(await persist(candidate, nextBatch.id), openReview);
      assert.deepEqual(await persist(candidate, nextBatch.id), openReview);
    }
    assert.deepEqual(await reviewEffects(), beforeReviewReplay);
    const reviewIssue = beforeReviewReplay.issues.find((issue) => issue.source_key_ref === ref("8"));
    assert.ok(reviewIssue);
    const issueRepository = new PrismaLegacyImportIssueRepository(client);
    const input = {
      state: "resolved" as const, resolutionNote: "Identidade e vínculo conferidos",
      actorUserId: existingUser.id, canReconcilePayouts: false,
    };
    const candidate = planUser("8");
    const sheet = legacyUserPermissionSheet(candidate);
    const permissionReview = {
      sheet_version: sheet.version,
      permissions: sheet.permissions.map((key) => ({ key, decision: "approved" as const })),
    };
    assert.ok(permissionReview.permissions.length > 0);
    for (const review of ["accepted", undefined, {
      ...permissionReview, permissions: permissionReview.permissions.slice(1),
    }, {
      ...permissionReview, sheet_version: "f".repeat(64),
    }] as const) {
      await issueRepository.resolveIssue(tenant.id, reviewIssue.id, review === "accepted"
        ? { ...input, state: "accepted" }
        : { ...input, permissionReview: review });
      const before = await reviewEffects();
      assert.deepEqual(await persist(candidate, nextBatch.id), openReview);
      assert.deepEqual(await persist(candidate, commonBatch.id), openReview);
      const after = await reviewEffects();
      const reopened = after.issues.find((issue) => issue.id === reviewIssue.id);
      const previous = before.issues.find((issue) => issue.id === reviewIssue.id);
      assert.ok(reopened && previous);
      assert.ok(reopened.updated_at >= previous.updated_at);
      assert.deepEqual(after, {
        ...before,
        issues: before.issues.map((issue) => issue.id === reviewIssue.id ? {
          ...issue, updated_at: reopened.updated_at,
          state: "open", resolved_by: null, resolved_at: null, resolution_note: null, updated_by: null,
        } : issue),
      });
    }
    await issueRepository.resolveIssue(tenant.id, reviewIssue.id, { ...input, state: "accepted" });
    const approved = await issueRepository.resolveIssue(tenant.id, reviewIssue.id, { ...input, permissionReview });
    const beforeAlias = await reviewEffects();
    assert.deepEqual(await persist(aliasByCode, nextBatch.id), openReview);
    assert.deepEqual(await reviewEffects(), beforeAlias);
    const eligible = await persist(candidate, nextBatch.id);
    assert.equal(eligible?.status, "awaiting_invitation");
    assert.deepEqual(await persist(candidate, nextBatch.id), eligible);
    assert.deepEqual((await reviewEffects()).issues.find((issue) => issue.id === reviewIssue.id), approved);

    const oldOrigin = planUser("153", { authority: true, hasActivity: false });
    assert.equal((await persist(oldOrigin, commonBatch.id))?.status, "authority_review");
    const oldIssue = await withTenantRls(client, tenant.id, async (tx) => {
      const row = await tx.legacyImportIssue.findFirstOrThrow({
        where: { ...where, import_batch_id: commonBatch.id, source_key_ref: ref("153") },
      });
      return tx.legacyImportIssue.update({
        where: { tenant_id_id: { ...where, id: row.id } },
        data: { reason: "permission_mapping_unresolved" },
      });
    });
    await issueRepository.resolveIssue(tenant.id, oldIssue.id, { ...input, state: "accepted" });
    const correctedOrigin = planUser("153");
    const oldBefore = await reviewEffects();
    for (const lot of [nextBatch.id, commonBatch.id, nextBatch.id]) {
      assert.equal((await persist(correctedOrigin, lot))?.status, "authority_review");
      const effects = await reviewEffects();
      const sameOriginIssues = effects.issues.filter((issue) => issue.source_key_ref === ref("153"));
      assert.equal(sameOriginIssues.length, 1);
      assert.equal(sameOriginIssues[0]?.id, oldIssue.id);
      assert.equal(sameOriginIssues[0]?.state, "open");
      assert.equal(sameOriginIssues[0]?.reason, "permission_mapping_unresolved;authority_without_recent_proof");
      assert.equal(effects.users, oldBefore.users);
      assert.equal(effects.maps, oldBefore.maps);
      assert.equal(effects.invitations, oldBefore.invitations);
    }
    const correctedSheet = legacyUserPermissionSheet(correctedOrigin);
    await issueRepository.resolveIssue(tenant.id, oldIssue.id, {
      ...input,
      permissionReview: {
        sheet_version: correctedSheet.version,
        permissions: correctedSheet.permissions.map((key) => ({ key, decision: "approved" })),
      },
    });
    assert.equal((await persist(correctedOrigin, commonBatch.id))?.status, "awaiting_invitation");
  } finally {
    await withTenantRls(client, tenant.id, async (tx) => {
      await tx.auditLog.deleteMany({ where });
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
