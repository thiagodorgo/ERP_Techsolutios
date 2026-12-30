import type { LegacyImportBatch, LegacyImportIssue, Prisma, PrismaClient } from "@prisma/client";

import { acquireScopedTransactionLock } from "../../database/financial-period-lock.js";
import { withTenantRls } from "../../database/rls.js";
import { canGrantUserAccessScopes, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { assertAssignableRole, isValidPermission, RoleNotAssignableError } from "../core-saas/permissions/catalog.js";
import { assertTenantMayGrant } from "../core-saas/permissions/fleet-grant-authority.js";
import { assertRoleAssignmentWithinHierarchy, assertTenantAdminAssignmentAllowed } from "../core-saas/services/tenant-admin-guard.js";
import { CoreSaasError, type AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import { canCompleteLegacyCriteria } from "./legacy-import-yard-completion-prisma.js";
import { prepareLegacyUserSelection, projectLegacyUserDecisions, type RunLegacyImportInput } from "./import-batch.runner.js";
import { legacyImportBatchIdentityMismatch } from "./legacy-import-approved-source.js";
import type { LegacyImportApprovedSource } from "./legacy-import-approved-source.port.js";
import type { LegacyImportUserCompletionAnswers } from "./legacy-import-issues.repository.js";
import { LEGACY_ARCHIVE_SOURCE_SYSTEM } from "../legacy-archive/legacy-archive.types.js";
import type { LegacyImportIssueDto } from "./legacy-import-issues.types.js";
import { legacyIssueKeyRef, LegacyImportIssueError } from "./legacy-import-issues.service.js";
import { readApprovedInput } from "./legacy-import-run.runtime.js";
import { positiveLegacyId } from "./legacy-import-yard-selection.js";
import { completeCutoverUserInTransaction } from "./legacy-user-reconciliation-prisma.repository.js";
import { isLegacyUserAuthorityReviewReason, normalizeLegacyUserEmail, type LegacyUserRow } from "./legacy-user-reconciliation.js";
import { approvedCompanyProfiles, resolveLegacyPermissionMapping, type LegacyPermissionMapping } from "./legacy-permission-mapping.js";

function mayGrantProfile(actor: AuthenticatedActor, mapping: Pick<LegacyPermissionMapping, "roleKeys" | "permissionKeys">) {
  const { roleKeys, permissionKeys } = mapping;
  if (!roleKeys.length) return false;
  const assignment = { actorRoles: actor.roles, currentRoles: [], nextRoles: roleKeys };
  try {
    roleKeys.forEach(assertAssignableRole);
    assertTenantAdminAssignmentAllowed(assignment);
    assertRoleAssignmentWithinHierarchy(assignment);
    // A rota de concessão avulsa exige administrador da organização.
    if (permissionKeys.length && !actor.roles.includes("tenant_admin")) return false;
    for (const key of permissionKeys) {
      if (!isValidPermission(key) || !actor.permissions.includes(key)) return false;
      assertTenantMayGrant(key, "allow");
    }
    return true;
  } catch (error) {
    if (error instanceof RoleNotAssignableError || (error instanceof CoreSaasError && error.statusCode === 403)) return false;
    throw error;
  }
}

export function completeLegacyUserHold(
  client: PrismaClient,
  source: LegacyImportApprovedSource,
  actor: AuthenticatedActor,
  issueId: string,
  answers: LegacyImportUserCompletionAnswers,
  scope: EffectiveUserAccessScope,
  readCutoverDate?: () => string | undefined,
) {
  if (!canCompleteLegacyCriteria(actor, scope, "user")) {
    throw new LegacyImportIssueError(403, "legacy_import_user_complete_forbidden");
  }
  const { tenantId, userId } = actor;
  return withTenantRls(client, tenantId, async (tx) => {
    await acquireScopedTransactionLock(tx, 'legacy_user_review:' + tenantId, "exclusive");
    const [hold] = await tx.$queryRaw<Array<{ import_batch_id: string; source_key_ref: string; state: string; reason: string }>>`
      SELECT i.import_batch_id, i.source_key_ref, i.state, i.reason FROM legacy_import_issues i
      WHERE i.tenant_id = ${tenantId}::uuid AND i.id = ${issueId}::uuid
        AND i.source_table = 'usuarios' AND i.issue_code = 'hold_missing_criteria' AND i.severity = 'review'
      FOR UPDATE`;
    if (!hold || isLegacyUserAuthorityReviewReason(hold.reason)) throw new LegacyImportIssueError(404, "issue_not_found");

    const origins = await tx.$queryRaw<Array<{ source_system: string; source_key: string }>>`
      SELECT r.source_system, r.source_key FROM historical_records r
      WHERE r.tenant_id = ${tenantId}::uuid AND r.source_table = 'usuarios'
        AND encode(sha256(convert_to(r.source_system || chr(10) || r.source_table || chr(10) || r.source_key, 'UTF8')), 'hex') = ${hold.source_key_ref}
      LIMIT 2`;
    const [origin] = origins;
    if (!origin || origins.length !== 1) throw new LegacyImportIssueError(409, "legacy_import_user_original_unavailable");

    const audit = (action: string, metadata: { state: string; user_id?: string }) => tx.auditLog.create({
      data: { tenant_id: tenantId, actor_user_id: userId, action, entity: "legacy_import_issue", entity_id: issueId, metadata },
    });
    const maps = (sourceTable: string, sourceKey: string) => tx.legacyRecordMap.findMany({
      where: { tenant_id: tenantId, source_system: origin.source_system, source_table: sourceTable, source_key: sourceKey },
    });
    if (hold.state !== "open") {
      const users = (await maps("usuarios", origin.source_key)).filter(({ target_model }) => target_model === "User");
      await audit("legacy_import.issue.complete_after_decision", { state: hold.state });
      return users.length === 1 ? users[0]!.target_id : null;
    }

    const batch = await tx.legacyImportBatch.findUnique({ where: { tenant_id_id: { tenant_id: tenantId, id: hold.import_batch_id } } });
    const original = await readCompletionSource(source, actor, batch, origin.source_system, readCutoverDate);
    const selection = prepareLegacyUserSelection(original, original.tables);
    const row = selection.rows.find(({ us_id }) => us_id === origin.source_key);
    if (!row || !selection.sourceKeys.includes(origin.source_key)) {
      throw new LegacyImportIssueError(409, "legacy_import_user_original_unavailable");
    }

    const repository = {
      listRecordMapsBySource: (_tenantId: string, sourceSystem: string, table: string, key: string) =>
        sourceSystem === origin.source_system ? maps(table, key) : Promise.resolve([]),
    };
    const originalRows = await projectLegacyUserDecisions(repository, original, selection, new Map());
    const before = originalRows.find(({ decision }) => decision.sourceKey === origin.source_key);
    if (!before || before.decision.isAuthority) throw new LegacyImportIssueError(409, "legacy_import_user_individual_review_required");

    const email = before.decision.normalizedEmail;
    const emailInUse = Boolean(answers.email && email && (
      selection.rows.some(({ us_id, us_email }) => us_id !== row.us_id && normalizeLegacyUserEmail(us_email) === email) ||
      await tx.user.findFirst({ where: { tenant_id: tenantId, email }, select: { id: true } })
    ));
    const corrected = applyUserCompletion(original, row, before, emailInUse, answers);
    const correctedSelection = prepareLegacyUserSelection(corrected, corrected.tables);
    const decisions = await projectLegacyUserDecisions(repository, corrected, correctedSelection, new Map());
    const current = decisions.find(({ decision }) => decision.sourceKey === origin.source_key);
    if (!current) throw new LegacyImportIssueError(422, "operational_scope_unresolved");

    const { decision } = current;
    if (decision.mappedRoleKeys.length && !mayGrantProfile(actor, {
      roleKeys: decision.mappedRoleKeys, permissionKeys: decision.mappedPermissionKeys,
    })) {
      throw new LegacyImportIssueError(403, "legacy_import_user_profile_forbidden");
    }
    if (!canGrantUserAccessScopes(scope, current.yardIds.map((resourceId) => ({ scopeType: "YARD", resourceId })))) {
      throw new LegacyImportIssueError(403, "scope_not_grantable");
    }

    const id = await completeCutoverUserInTransaction(tx, tenantId, {
      importBatchId: hold.import_batch_id, actorUserId: userId,
      businessTimeZone: corrected.userProjection!.businessTimeZone,
      yardIds: current.yardIds,
      decision: { ...current.decision, historicalPayload: before.decision.historicalPayload },
    });
    await audit("legacy_import.issue.completed", { state: "resolved", user_id: id });
    return id;
  }, { isolationLevel: "ReadCommitted", timeout: 30_000 });
}

export async function readLegacyUserCompletionFields(
  tx: Prisma.TransactionClient, source: LegacyImportApprovedSource,
  actor: AuthenticatedActor, issues: readonly LegacyImportIssue[], readCutoverDate?: () => string | undefined,
) {
  const completions = new Map<string, NonNullable<LegacyImportIssueDto["completion"]>>();
  const batchIssues = new Map<string, LegacyImportIssue[]>();
  for (const issue of issues) {
    if (issue.source_table !== "usuarios" || issue.state !== "open" ||
        issue.issue_code !== "hold_missing_criteria" || issue.severity !== "review" ||
        isLegacyUserAuthorityReviewReason(issue.reason)) continue;
    const group = batchIssues.get(issue.import_batch_id) ?? [];
    group.push(issue);
    batchIssues.set(issue.import_batch_id, group);
  }
  for (const [batchId, group] of batchIssues) {
    const batch = await tx.legacyImportBatch.findUnique({ where: { tenant_id_id: { tenant_id: actor.tenantId, id: batchId } } });
    let input: RunLegacyImportInput;
    try {
      input = await readCompletionSource(source, actor, batch, LEGACY_ARCHIVE_SOURCE_SYSTEM, readCutoverDate);
    } catch {
      // A pendência continua na lista, inclusive se a aprovação já não estiver disponível.
      continue;
    }
    const selection = prepareLegacyUserSelection(input, input.tables);
    const rows = new Map(selection.rows.map((row) => [String(row.us_id), row]));
    const issuesByRef = new Map(group.map((issue) => [issue.source_key_ref, issue]));
    const decisions = await projectLegacyUserDecisions({
      listRecordMapsBySource: (tenantId, sourceSystem, sourceTable, sourceKey) => tx.legacyRecordMap.findMany({
        where: { tenant_id: tenantId, source_system: sourceSystem, source_table: sourceTable, source_key: sourceKey },
      }),
    }, input, selection, new Map());
    const candidateEmails = new Set<string>();
    for (const { decision } of decisions) {
      const ref = legacyIssueKeyRef(input.sourceSystem, "usuarios", decision.sourceKey);
      if (issuesByRef.has(ref) && decision.normalizedEmail) candidateEmails.add(decision.normalizedEmail);
    }
    const owners = candidateEmails.size ? await tx.user.findMany({
      where: { tenant_id: actor.tenantId, email: { in: [...candidateEmails] } }, select: { email: true },
    }) : [];
    const emailsInUse = new Set(owners.map(({ email }) => email));
    const emailCounts = new Map<string, number>();
    for (const { us_email } of selection.rows) {
      const email = normalizeLegacyUserEmail(us_email);
      if (email) emailCounts.set(email, (emailCounts.get(email) ?? 0) + 1);
    }
    const profileMap = input.userProjection!.profileMap;
    const profileOptions = approvedCompanyProfiles(profileMap)
      .filter((profile) => mayGrantProfile(actor, profile))
      .map(({ legacyProfileKey }) => ({ id: legacyProfileKey, name: "Perfil " + legacyProfileKey }));
    const target = input.targetYardLegacyId!;
    const yard = input.tables.find(({ name }) => name === "patios")?.rows.find(({ pa_id }) => positiveLegacyId(pa_id) === target);
    const yardName = typeof yard?.pa_descricao === "string" ? yard.pa_descricao.trim() : "";
    const yardRef = legacyIssueKeyRef(input.sourceSystem, "patios", selection.projectableYards.get(target) ?? target);
    let approvedYardOptions: Awaited<ReturnType<typeof readMaterializedYardOptions>> | undefined;
    for (const { decision, availableYardIds } of decisions) {
      const ref = legacyIssueKeyRef(input.sourceSystem, "usuarios", decision.sourceKey);
      const issue = issuesByRef.get(ref);
      const row = rows.get(decision.sourceKey);
      if (!issue || !row || decision.isAuthority || !decision.organizationMappingVersion ||
          decision.status === "blocked_historical" || decision.reason === "activity_evidence_not_auditable") continue;
      const email = decision.normalizedEmail;
      const fields: string[] = [];
      if (!decision.name) fields.push("name");
      if (!email || emailsInUse.has(email) || (emailCounts.get(email) ?? 0) > 1) fields.push("email");
      const mapping = resolveLegacyPermissionMapping(row, profileMap);
      if (mapping.resolved && !mayGrantProfile(actor, mapping)) continue;
      const missingProfile = !mapping.resolved;
      if (missingProfile) {
        if (!profileOptions.length) continue;
        fields.push("legacyProfileKey");
      }
      let yardOptions: readonly { id: string; name: string }[] | undefined;
      if (!availableYardIds.length) {
        if (!canChooseLegacyYards(row)) continue;
        approvedYardOptions ??= await readMaterializedYardOptions(tx, input, selection.projectableYards);
        const sector = positiveLegacyId(row.us_setor);
        const sectorYards = sector ? new Set(input.userProjection!.yardLegacyIdsBySector.get(sector)?.map(positiveLegacyId)) : null;
        yardOptions = approvedYardOptions.filter(({ id }) => !sectorYards || sectorYards.has(id));
        if (!yardOptions.some(({ id }) => id === input.targetYardLegacyId)) continue;
        fields.push("yardLegacyIds");
      }
      completions.set(issue.id, {
        kind: "user", label: decision.name ?? "Usuário sem nome", fields,
        yardRef, yardName: yardName || "Pátio sem nome",
        ...(yardOptions && { yardOptions }),
        ...(missingProfile && { profileOptions }),
      });
    }
  }
  return completions;
}

async function readMaterializedYardOptions(
  tx: Prisma.TransactionClient, input: RunLegacyImportInput, approvedYards: ReadonlyMap<string, string>,
) {
  const maps = await tx.legacyRecordMap.findMany({
    where: {
      tenant_id: input.tenantId, source_system: input.sourceSystem, source_table: "patios",
      source_key: { in: [...approvedYards.values()] }, target_model: "Yard",
    },
    select: { source_key: true, target_id: true },
  });
  const mappedYards = new Map<string, Set<string>>();
  for (const { source_key, target_id } of maps) {
    const ids = mappedYards.get(source_key) ?? new Set<string>();
    ids.add(target_id);
    mappedYards.set(source_key, ids);
  }
  return (input.tables.find(({ name }) => name === "patios")?.rows ?? []).flatMap((row) => {
    const id = positiveLegacyId(row.pa_id);
    const key = id ? approvedYards.get(id) : undefined;
    if (!id || !key || mappedYards.get(key)?.size !== 1) return [];
    const name = typeof row.pa_descricao === "string" ? row.pa_descricao.trim() : "";
    return [{ id, name: name || "Pátio " + id }];
  });
}

function canChooseLegacyYards(row: LegacyUserRow) {
  const direct = String(row.us_patio ?? "").trim();
  const sector = String(row.us_setor ?? "").trim();
  return direct === "0" || sector === "0" || (!direct && !sector);
}

async function readCompletionSource(
  source: LegacyImportApprovedSource, actor: AuthenticatedActor, batch: LegacyImportBatch | null,
  sourceSystem: string, readCutoverDate?: () => string | undefined,
) {
  if (!batch?.target_yard_legacy_id || batch.dry_run) throw new LegacyImportIssueError(409, "legacy_import_user_original_unavailable");
  const input = await readApprovedInput(source, actor, { targetYardLegacyId: batch.target_yard_legacy_id, dryRun: true }, readCutoverDate);
  if (!input.userProjection || !input.tables.some(({ name }) => name === "usuarios") ||
      input.sourceSystem !== sourceSystem || legacyImportBatchIdentityMismatch(batch, input)) {
    throw new LegacyImportIssueError(409, "legacy_import_source_mismatch");
  }
  return input;
}

function applyUserCompletion(
  original: RunLegacyImportInput, row: LegacyUserRow,
  before: Awaited<ReturnType<typeof projectLegacyUserDecisions>>[number], emailInUse: boolean,
  answers: LegacyImportUserCompletionAnswers,
): RunLegacyImportInput {
  const sourceKey = String(row.us_id).trim();
  const projection = original.userProjection!;
  const mapping = resolveLegacyPermissionMapping(row, projection.profileMap);
  if ((answers.name && before.decision.name) ||
      (answers.email && before.decision.normalizedEmail && !emailInUse) ||
      (answers.legacyProfileKey && mapping.resolved) ||
      (answers.yardLegacyIds && before.availableYardIds.length)) {
    throw new LegacyImportIssueError(422, "user_completion_field_not_missing");
  }
  const choices = new Map(projection.chosenYardLegacyIdsByUser);
  const direct = String(row.us_patio ?? "").trim();
  const sector = String(row.us_setor ?? "").trim();
  if (answers.yardLegacyIds) {
    const target = positiveLegacyId(original.targetYardLegacyId);
    const chosen = answers.yardLegacyIds.map(positiveLegacyId);
    if (!target || !chosen.includes(target) || chosen.some((yard) => yard === null) || !canChooseLegacyYards(row)) {
      throw new LegacyImportIssueError(422, "operational_scope_unresolved");
    }
    choices.set(positiveLegacyId(sourceKey)!, answers.yardLegacyIds);
  }

  const correctedRow = {
    ...row,
    ...(answers.name && { us_nome: answers.name }),
    ...(answers.email && { us_email: answers.email }),
    ...(answers.legacyProfileKey && { us_nivel: answers.legacyProfileKey }),
    ...(answers.yardLegacyIds && !direct && !sector && { us_patio: "0" }),
  };
  return {
    ...original, userProjection: { ...projection, chosenYardLegacyIdsByUser: choices },
    tables: original.tables.map((table) => table.name === "usuarios" ? {
      ...table, rows: table.rows.map((candidate) => String(candidate.us_id ?? "").trim() === sourceKey ? correctedRow : candidate),
    } : table),
  };
}
