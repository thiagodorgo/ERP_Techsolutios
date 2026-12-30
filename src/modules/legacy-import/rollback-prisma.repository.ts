import type { LegacyCutoverEvent, Prisma, PrismaClient } from "@prisma/client";
import { isDeepStrictEqual } from "node:util";
import { withTenantRls } from "../../database/rls.js";
import { validateCutoverEventMetadata, type CutoverEventType } from "./cutover-events.js";
import { computeRollbackEventIntegrity, type RollbackExecuteContext } from "./rollback.repository.js";
import {
  advanceBeforeOpenReopening, executeBeforeOpenRollback, foldRollbackState, LegacyRollbackConflict,
  type BeforeOpenReopeningAction, type RollbackScope,
} from "./rollback.service.js";
import { readCutoverPolicy } from "./cutover-write-gate.js";

type Scope = { readonly tenantId: string; readonly importBatchId: string; readonly rollbackId: string };
type Executor = Pick<Prisma.TransactionClient, "legacyCutoverEvent">;
type PreparedEvent = Pick<LegacyCutoverEvent, "event_ref" | "client_action_id" | "source_occurred_at" |
  "actor_user_id" | "reason_code" | "reason_note" | "integrity_sha256"> & {
  readonly phase: "BEFORE_OPEN";
  readonly event_type: CutoverEventType;
  readonly metadata: unknown;
};

export function readRollbackEvents(tx: Executor, scope: Scope) {
  return tx.legacyCutoverEvent.findMany({
    where: { tenant_id: scope.tenantId, import_batch_id: scope.importBatchId, rollback_id: scope.rollbackId },
    orderBy: { sequence_no: "asc" },
  });
}

/** Recebe apenas o evento preparado pelo servidor na unidade exclusiva de corte.
 * A alçada e a transição operacional pertencem ao chamador dessa unidade.
 */
export async function appendRollbackEvent(tx: Executor, scope: Scope, event: PreparedEvent) {
  const events = await readRollbackEvents(tx, scope);
  const metadata = validateCutoverEventMetadata(event.event_type, event.metadata);
  const data = {
    phase: event.phase, event_type: event.event_type, event_ref: event.event_ref,
    client_action_id: event.client_action_id, source_occurred_at: event.source_occurred_at,
    actor_user_id: event.actor_user_id, reason_code: event.reason_code, reason_note: event.reason_note,
    metadata, integrity_sha256: event.integrity_sha256,
  };
  if (data.phase !== "BEFORE_OPEN" || !/^[a-f0-9]{64}$/.test(data.integrity_sha256) ||
      !/^[a-zA-Z0-9_-]{1,80}$/.test(data.event_ref) || !data.client_action_id.trim()) {
    throw new Error("legacy_rollback_invalid_event");
  }
  const history = events.map((row, index) => {
    if (row.sequence_no !== index + 1 || row.phase !== data.phase ||
        row.previous_hash !== (events[index - 1]?.integrity_sha256 ?? null)) {
      throw new Error("legacy_rollback_invalid_chain");
    }
    return { eventType: row.event_type, metadata: row.metadata };
  });
  const prior = events.find((row) => row.client_action_id === data.client_action_id);
  if (prior) {
    if (!Object.entries(data).every(([key, value]) => isDeepStrictEqual(prior[key as keyof LegacyCutoverEvent], value))) {
      throw new Error("idempotency_conflict");
    }
    return prior;
  }
  foldRollbackState(data.phase, [...history, { eventType: data.event_type, metadata }]);
  return tx.legacyCutoverEvent.create({
    data: {
      ...data, tenant_id: scope.tenantId, import_batch_id: scope.importBatchId, rollback_id: scope.rollbackId,
      sequence_no: events.length + 1, previous_hash: events.at(-1)?.integrity_sha256 ?? null,
    },
  });
}

/**
 * Executor Prisma da volta antes da abertura. Todas as portas operam na mesma
 * unidade transacional do chamador; a composição preserva a trava exclusiva da
 * virada e a atomicidade (CA-2812-2 / T-05).
 */
export type RevalidateRollbackApprovals = (
  tx: Prisma.TransactionClient,
  scope: RollbackScope,
  events: readonly LegacyCutoverEvent[],
) => Promise<boolean>;

export type BeforeOpenReopeningAuthority = {
  revalidateGroupManager(tx: Prisma.TransactionClient, scope: RollbackScope, actorUserId: string): Promise<boolean>;
  verifyTechnicalConfirmation(tx: Prisma.TransactionClient, scope: RollbackScope, confirmationRef: string): Promise<boolean>;
};

function prismaRollbackExecutor(
  tx: Prisma.TransactionClient,
  scope: Scope,
  context: RollbackExecuteContext,
  revalidate?: RevalidateRollbackApprovals,
) {
  const now = context.sourceOccurredAt ?? new Date();
  return {
    async readEvents() {
      const events = await readRollbackEvents(tx, scope);
      return events.map((row) => ({ eventType: row.event_type, metadata: row.metadata }));
    },
    async append(eventType: CutoverEventType, metadata: Record<string, unknown>) {
      const events = await readRollbackEvents(tx, scope);
      const previousHash = events.at(-1)?.integrity_sha256 ?? null;
      const client_action_id = `${scope.rollbackId}:execute:${eventType}`;
      const eventRef = `${scope.rollbackId}_${eventType}`;
      const integrity_sha256 = computeRollbackEventIntegrity({
        eventType, eventRef, clientActionId: client_action_id, sourceOccurredAt: now.toISOString(),
        actorUserId: context.actorUserId, reasonCode: context.reasonCode, reasonNote: context.reasonNote,
        metadata, previousHash,
      });
      await appendRollbackEvent(tx, scope, {
        phase: "BEFORE_OPEN", event_type: eventType, event_ref: eventRef, client_action_id,
        source_occurred_at: now, actor_user_id: context.actorUserId, reason_code: context.reasonCode,
        reason_note: context.reasonNote, metadata, integrity_sha256,
      });
    },
    async readCurrentCutover() {
      const state = await readCutoverPolicy(tx, scope.tenantId, "exclusive");
      return state ? { mode: state.operational_mode, phase: state.phase, batchId: state.import_batch_id } : undefined;
    },
    async revalidateApprovals() {
      if (!revalidate) return false;
      const events = await readRollbackEvents(tx, scope);
      return revalidate(tx, scope, events);
    },
    async markBatchRolledBack(tenantId: string, batchId: string) {
      const result = await tx.legacyImportBatch.updateMany({
        where: { tenant_id: tenantId, id: batchId, state: { not: "rolled_back" } },
        data: { state: "rolled_back" },
      });
      if (result.count !== 1) throw new LegacyRollbackConflict("legacy_rollback_batch_conflict");
    },
    async deactivateCutover(tenantId: string) {
      const policy = await tx.legacyCutoverState.updateMany({
        where: {
          tenant_id: tenantId, import_batch_id: scope.importBatchId,
          is_current: true, phase: "BEFORE_OPEN", operational_mode: "FROZEN_FOR_LOAD",
        },
        data: { operational_mode: "FROZEN_FOR_ROLLBACK", policy_version: { increment: 1 } },
      });
      if (policy.count !== 1) throw new LegacyRollbackConflict("legacy_rollback_batch_conflict");
    },
  };
}

/** Volta antes da abertura na unidade RLS da organização, sob a trava exclusiva da virada. */
export function runPrismaRollbackBeforeOpen(
  client: PrismaClient, scope: RollbackScope, context: RollbackExecuteContext, revalidate?: RevalidateRollbackApprovals,
) {
  return withTenantRls(client, scope.tenantId, (tx) =>
    executeBeforeOpenRollback(prismaRollbackExecutor(tx, scope, context, revalidate), scope),
  { isolationLevel: "ReadCommitted" });
}

/** Serviço Prisma da volta: leitura do estado dobrado e execução antes da abertura. */
export function createPrismaLegacyRollbackService(
  client: PrismaClient, revalidate?: RevalidateRollbackApprovals, reopening?: BeforeOpenReopeningAuthority,
) {
  return {
    async readState(tenantId: string, batchId: string, rollbackId: string) {
      const events = await withTenantRls(client, tenantId, (tx) =>
        readRollbackEvents(tx, { tenantId, importBatchId: batchId, rollbackId }));
      const phase = events[0]?.phase === "AFTER_OPEN" ? "AFTER_OPEN" : "BEFORE_OPEN";
      const state = foldRollbackState(phase, events.map((row) => ({ eventType: row.event_type, metadata: row.metadata })));
      return { batchId, rollbackId, state };
    },
    async executeBeforeOpen(tenantId: string, batchId: string, rollbackId: string, context: RollbackExecuteContext) {
      return runPrismaRollbackBeforeOpen(client, { tenantId, importBatchId: batchId, rollbackId }, context, revalidate);
    },
    async advanceBeforeOpen(
      tenantId: string, batchId: string, rollbackId: string,
      action: BeforeOpenReopeningAction, context: RollbackExecuteContext,
    ) {
      const scope = { tenantId, importBatchId: batchId, rollbackId };
      return withTenantRls(client, tenantId, (tx) => advanceBeforeOpenReopening({
        ...prismaRollbackExecutor(tx, scope, context, revalidate),
        revalidateGroupManager: () => reopening?.revalidateGroupManager(tx, scope, context.actorUserId) ?? Promise.resolve(false),
        verifyTechnicalConfirmation: (ref) => reopening?.verifyTechnicalConfirmation(tx, scope, ref) ?? Promise.resolve(false),
      }, scope, action), { isolationLevel: "ReadCommitted" });
    },
  };
}
