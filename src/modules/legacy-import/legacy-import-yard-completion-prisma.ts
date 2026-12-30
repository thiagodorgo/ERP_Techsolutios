import type { Prisma } from "@prisma/client";

import { acquireScopedTransactionLock } from "../../database/financial-period-lock.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import { LegacyImportIssueError } from "./legacy-import-issues.service.js";
import { isUuid } from "./reconciliation.service.js";

const ISSUE_CODE = "hold_missing_criteria";
const SOURCE_TABLE = "patios";
const AUTOMATIC_NOTE = "Critérios completados e cadastro de pátio conferido.";
const COMPLETE_AFTER_DECISION = "legacy_import.issue.complete_after_decision";

type YardCompletionInput = {
  readonly actor: AuthenticatedActor;
  readonly scope: Pick<EffectiveUserAccessScope, "organizationWide">;
  readonly issueId: string;
};

type YardHoldOrigin = {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly importBatchId: string;
  readonly sourceKeyRef: string;
};

type CreateYardAndMap = (tx: Prisma.TransactionClient, origin: YardHoldOrigin) => Promise<void>;

type YardCompletionResult =
  | { readonly kind: "completed"; readonly yardId: string }
  | { readonly kind: "already_decided"; readonly yardId: string | null };

export function canCompleteLegacyCriteria(
  actor: AuthenticatedActor,
  scope: Pick<EffectiveUserAccessScope, "organizationWide">,
  kind: "yard" | "user",
) {
  const canRun =
    (actor.roles.includes("platform_admin") && actor.permissions.includes("platform:legacy-import:run")) ||
    (actor.roles.includes("tenant_admin") && actor.permissions.includes("legacy_import:run"));
  const creationPermission = kind === "yard" ? "yard:create" : "users.manage";
  return canRun && actor.permissions.includes("legacy_import:hold_resolve")
    && actor.permissions.includes(creationPermission) && scope.organizationWide
    && isUuid(actor.tenantId) && isUuid(actor.userId);
}

/**
 * O chamador seleciona a organização no contexto autenticado e abre o tx com RLS.
 * O callback só roda para espera aberta sem mapa. Ele lê o original da espera
 * no acervo, aplica os critérios e grava Yard e LegacyRecordMap nesse mesmo tx.
 * O chamador traduz already_decided sem destino após o commit da auditoria.
 */
export async function completeLegacyYardInTransaction(
  tx: Prisma.TransactionClient,
  { actor, scope, issueId }: YardCompletionInput,
  createYardAndMap: CreateYardAndMap,
): Promise<YardCompletionResult> {
  const { tenantId, userId } = actor;
  if (!canCompleteLegacyCriteria(actor, scope, "yard")) {
    throw new LegacyImportIssueError(403, "legacy_import_yard_complete_forbidden");
  }
  if (!isUuid(issueId)) throw new LegacyImportIssueError(400, "issue_id_invalid");

  const hold = await tx.legacyImportIssue.findFirst({
    where: { tenant_id: tenantId, id: issueId, source_table: SOURCE_TABLE, issue_code: ISSUE_CODE },
    select: { import_batch_id: true, source_key_ref: true },
  });
  if (!hold) throw new LegacyImportIssueError(404, "issue_not_found");

  // A origem pode aparecer em mais de um lote. A trava é da origem na organização.
  const lockKey = `legacy-import-yard-complete:${tenantId}:${hold.source_key_ref}`;
  await acquireScopedTransactionLock(tx, lockKey, "exclusive");
  // A decisão genérica disputa a linha, sem precisar conhecer o fluxo de complete.
  const [issue] = await tx.$queryRaw<Array<{ state: string }>>`
    SELECT state FROM legacy_import_issues
    WHERE tenant_id = ${tenantId}::uuid AND id = ${issueId}::uuid
      AND source_table = ${SOURCE_TABLE} AND issue_code = ${ISSUE_CODE}
      AND source_key_ref = ${hold.source_key_ref}
    FOR UPDATE`;
  if (!issue) throw new LegacyImportIssueError(404, "issue_not_found");

  let maps = await readYardMaps(tx, tenantId, hold.source_key_ref);
  if (issue.state !== "open") {
    await tx.auditLog.create({
      data: {
        tenant_id: tenantId,
        actor_user_id: userId,
        action: COMPLETE_AFTER_DECISION,
        entity: "legacy_import_issue",
        entity_id: issueId,
        metadata: { issue_code: ISSUE_CODE, state: issue.state },
      },
    });
    return { kind: "already_decided", yardId: maps.length === 1 ? maps[0]!.yard_id : null };
  }

  if (maps.length === 0) {
    await createYardAndMap(tx, {
      tenantId, actorUserId: userId, importBatchId: hold.import_batch_id, sourceKeyRef: hold.source_key_ref,
    });
    maps = await readYardMaps(tx, tenantId, hold.source_key_ref);
  }
  const yardId = maps.length === 1 ? maps[0]!.yard_id : null;
  if (!yardId) throw new LegacyImportIssueError(409, "legacy_import_yard_destination_unavailable");

  const changed = await tx.legacyImportIssue.updateMany({
    where: { tenant_id: tenantId, id: issueId, source_table: SOURCE_TABLE, issue_code: ISSUE_CODE, state: "open" },
    data: {
      state: "resolved",
      resolution_note: AUTOMATIC_NOTE,
      resolved_by: userId,
      resolved_at: new Date(),
      updated_by: userId,
    },
  });
  if (changed.count !== 1) throw new LegacyImportIssueError(409, "issue_already_decided");
  await tx.auditLog.create({
    data: {
      tenant_id: tenantId,
      actor_user_id: userId,
      action: "legacy_import.issue.decided",
      entity: "legacy_import_issue",
      entity_id: issueId,
      metadata: { issue_code: ISSUE_CODE, previous_state: issue.state, next_state: "resolved" },
    },
  });
  return { kind: "completed", yardId };
}

function readYardMaps(tx: Prisma.TransactionClient, tenantId: string, sourceKeyRef: string) {
  // Mesmo formato de legacyIssueKeyRef e da seleção existente de pendências.
  return tx.$queryRaw<Array<{ yard_id: string | null }>>`
    SELECT y.id AS yard_id
    FROM legacy_record_maps m
    LEFT JOIN yards y ON y.tenant_id = m.tenant_id AND y.id = m.target_id
    WHERE m.tenant_id = ${tenantId}::uuid AND m.source_table = ${SOURCE_TABLE} AND m.target_model = 'Yard'
      AND encode(sha256(convert_to(m.source_system || chr(10) || m.source_table || chr(10) || m.source_key, 'UTF8')), 'hex')
        = ${sourceKeyRef}
    LIMIT 2`;
}
