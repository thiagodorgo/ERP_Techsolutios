import type { LegacyCutoverEvent, Prisma, PrismaClient } from "@prisma/client";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { withTenantRls } from "../../database/rls.js";
import { CoreSaasError } from "../core-saas/types/core-saas.types.js";
import { readPrismaCutoverDrain } from "./cutover-admission-prisma.js";
import { validateCutoverEventMetadata, type CutoverEventType, type CutoverPhase } from "./cutover-events.js";
import {
  computeRollbackEventIntegrity, stableRollbackEvent, type RollbackExecuteContext, type RollbackStamp,
} from "./rollback.repository.js";
import {
  buildRollbackReentryPackage,
  advanceBeforeOpenReopening, executeAfterOpenRollback, executeBeforeOpenRollback, foldRollbackState, LegacyRollbackConflict,
  assertAfterOpenApprovals, measureAfterOpenReconciliation, canRefreshFinanceAfterFreeze, prepareAfterOpenCapture, prepareAfterOpenFinalization,
  readStoredAfterOpenCapture, readStoredAfterOpenReconciliation,
  type AfterOpenAction, type AfterOpenResult, type AfterOpenRollbackPorts, type BeforeOpenReopeningAction,
  type RollbackReconciliation, type RollbackCapture, type RollbackScope,
} from "./rollback.service.js";
import { saveRemeasuredReconciliationTx } from "./reconciliation-prisma.repository.js";
import { readCutoverPolicy } from "./cutover-write-gate.js";
import { validateRollbackClientActionId } from "./rollback.validators.js";
import { readConfirmedImpoundDispatches } from "./rollback-dispatch-prisma.js";
import type { RollbackActor } from "./rollback-authority.js";
import { availableRollbackActions, describeRollback, ROLLBACK_PENDING_MESSAGES, type RollbackPending } from "./rollback-read-model.js";

type Scope = { readonly tenantId: string; readonly importBatchId: string; readonly rollbackId: string };
type Executor = Pick<Prisma.TransactionClient, "legacyCutoverEvent">;
type PreparedEvent = Pick<LegacyCutoverEvent, "event_ref" | "client_action_id" | "source_occurred_at" |
  "actor_user_id" | "reason_code" | "reason_note" | "integrity_sha256"> & {
  readonly phase: "BEFORE_OPEN";
  readonly event_type: CutoverEventType;
  readonly metadata: unknown;
};

function ledgerEvents(rows: readonly LegacyCutoverEvent[]) {
  return rows.map((row, index) => {
    if (row.sequence_no !== index + 1 || row.phase !== rows[0]?.phase ||
        row.previous_hash !== (rows[index - 1]?.integrity_sha256 ?? null)) {
      throw new Error("legacy_rollback_invalid_chain");
    }
    return {
      tenantId: row.tenant_id, importBatchId: row.import_batch_id, rollbackId: row.rollback_id,
      eventType: row.event_type, metadata: row.metadata, sourceOccurredAt: row.source_occurred_at,
    };
  });
}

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
  const history = ledgerEvents(events);
  if (events.length && events[0]?.phase !== data.phase) throw new Error("legacy_rollback_invalid_chain");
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

export type AfterOpenRollbackSources = Pick<
  AfterOpenRollbackPorts,
  "revalidateApprovals" | "verifyDrain" | "readFacts" | "verifyReentry" | "readReconciliation" | "measureReconciliation"
>;

export type ResolveAfterOpenRollbackSources = (
  tx: Prisma.TransactionClient, scope: RollbackScope, actorUserId: string,
) => AfterOpenRollbackSources;

export type RollbackIntakeAuthority = {
  revalidateStamp(
    tx: Prisma.TransactionClient, scope: RollbackScope,
    stamp: { readonly eventType: RollbackStamp; readonly actorUserId: string; readonly events: readonly LegacyCutoverEvent[] },
  ): Promise<boolean>;
  readPreOpenRehearsal(
    tx: Prisma.TransactionClient, scope: RollbackScope, events: readonly LegacyCutoverEvent[],
  ): Promise<string | undefined>;
  /** Situação atual de quem consulta, para a tela oferecer só os atos ao alcance dela. */
  readActor?(tx: Prisma.TransactionClient, tenantId: string, userId: string): Promise<RollbackActor>;
};

type IntakeAction = { readonly eventType: "REQUESTED"; readonly phase: CutoverPhase }
  | { readonly eventType: RollbackStamp };

type IntakeResult = {
  readonly batchId: string;
  readonly rollbackId: string;
  readonly phase: CutoverPhase;
  readonly status: IntakeAction["eventType"];
};

function requestRollbackId(tenantId: string, batchId: string, clientActionId: string): string {
  const digest = createHash("sha256").update(stableRollbackEvent([tenantId, batchId, clientActionId])).digest();
  digest[6] = (digest[6]! & 0x0f) | 0x80;
  digest[8] = (digest[8]! & 0x3f) | 0x80;
  const hex = digest.subarray(0, 16).toString("hex");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

const priorIntakeStatus = {
  REQUESTED: "NOT_REQUESTED",
  PLATFORM_APPROVED: "REQUESTED",
  GROUP_APPROVED: "PLATFORM_APPROVED",
  FINANCE_APPROVED: "GROUP_APPROVED",
} as const;

function rollbackUnavailable(): CoreSaasError {
  const reason = "legacy_rollback_unavailable";
  return new CoreSaasError(503, reason, reason, reason);
}

function runPrismaRollbackIntake(
  client: PrismaClient, scope: Scope, context: RollbackExecuteContext, action: IntakeAction, authority?: RollbackIntakeAuthority,
): Promise<IntakeResult> {
  return withTenantRls(client, scope.tenantId, async (tx) => {
    const policy = await readCutoverPolicy(tx, scope.tenantId, "exclusive");
    const rows = await readRollbackEvents(tx, scope);
    const events = ledgerEvents(rows);
    const observedPhase = rows[0]?.phase ?? policy?.phase;
    const phase = action.eventType === "REQUESTED" ? action.phase : observedPhase;
    if (phase !== "BEFORE_OPEN" && phase !== "AFTER_OPEN") {
      throw new LegacyRollbackConflict("legacy_rollback_invalid_transition");
    }
    const result: IntakeResult = { batchId: scope.importBatchId, rollbackId: scope.rollbackId, phase, status: action.eventType };
    if (replayedAction(rows, scope, action.eventType, context, {})) {
      if (phase !== observedPhase) throw new LegacyRollbackConflict("idempotency_conflict");
      return result;
    }
    if (!authority) throw rollbackUnavailable();
    if (!policy || policy.import_batch_id !== scope.importBatchId) {
      throw new LegacyRollbackConflict("legacy_rollback_batch_conflict");
    }
    const capture = readStoredAfterOpenCapture(scope, events)?.capture;
    const reconciliation = readStoredAfterOpenReconciliation(scope, capture, events);
    const { status } = foldRollbackState(phase, events, capture, reconciliation);
    const frozen = policy.operational_mode === "FROZEN_FOR_ROLLBACK";
    const allowed = frozen
      ? phase === "AFTER_OPEN" && action.eventType === "FINANCE_APPROVED" && canRefreshFinanceAfterFreeze(status)
      : status === priorIntakeStatus[action.eventType];
    if (phase !== policy.phase || phase !== observedPhase || !allowed) {
      throw new LegacyRollbackConflict("legacy_rollback_invalid_transition");
    }
    // Depois do congelamento, o carimbo do Financeiro só se renova quando o vigente deixou de valer.
    const signed = frozen ? rows.map((row) => row.event_type).lastIndexOf("FINANCE_APPROVED") : -1;
    const signer = rows[signed]?.actor_user_id;
    if (signer && await authority.revalidateStamp(tx, scope, {
      eventType: "FINANCE_APPROVED", actorUserId: signer, events: rows.slice(0, signed),
    })) throw new LegacyRollbackConflict("legacy_rollback_invalid_transition");
    if (action.eventType !== "REQUESTED" && !await authority.revalidateStamp(tx, scope, {
      eventType: action.eventType, actorUserId: context.actorUserId, events: rows,
    })) throw new LegacyRollbackConflict("legacy_rollback_not_approved");

    if (phase === "AFTER_OPEN") {
      await appendAfterOpenEvents(tx, scope, context, rows, action.eventType, [{ eventType: action.eventType, metadata: {} }], capture, reconciliation);
      return result;
    }
    const executor = prismaRollbackExecutor(tx, scope, context);
    await executor.append(action.eventType, {});
    if (action.eventType === "GROUP_APPROVED" || action.eventType === "FINANCE_APPROVED") {
      const rehearsalRef = await authority.readPreOpenRehearsal(tx, scope, await readRollbackEvents(tx, scope));
      if (rehearsalRef) await executor.append("PREOPEN_READY", { rehearsalRef });
    }
    return result;
  }, { isolationLevel: "ReadCommitted" });
}

function actionId(scope: Scope, eventType: CutoverEventType, context: RollbackExecuteContext): string {
  return validateRollbackClientActionId(context.clientActionId ?? `${scope.rollbackId}:execute:${eventType}`);
}

function replayedAction(
  events: readonly LegacyCutoverEvent[], scope: Scope, eventType: CutoverEventType,
  context: RollbackExecuteContext, metadata: Record<string, unknown>,
): boolean {
  const prior = events.find((event) => event.client_action_id === actionId(scope, eventType, context));
  if (!prior) return false;
  if (prior.event_type !== eventType || prior.actor_user_id !== context.actorUserId ||
      prior.reason_code !== context.reasonCode || (prior.reason_note ?? "") !== context.reasonNote ||
      stableRollbackEvent(prior.metadata) !== stableRollbackEvent(metadata)) {
    throw new LegacyRollbackConflict("idempotency_conflict");
  }
  return true;
}

function replayAfterOpen(
  rows: readonly LegacyCutoverEvent[], scope: Scope, action: AfterOpenAction, context: RollbackExecuteContext,
): boolean {
  const prior = rows.find((event) => event.client_action_id === actionId(scope, action.eventType, context));
  if (!prior) return false;
  const metadata = validateCutoverEventMetadata(prior.event_type, prior.metadata);
  if (prior.phase !== "AFTER_OPEN" || prior.event_type !== action.eventType ||
      prior.actor_user_id !== context.actorUserId || prior.reason_code !== context.reasonCode ||
      (prior.reason_note ?? "") !== context.reasonNote ||
      (action.eventType === "REENTRY_CONFIRMED" &&
        (action.factRef !== metadata.factRef || action.destinationRef !== metadata.destinationRef))) {
    throw new LegacyRollbackConflict("idempotency_conflict");
  }
  return true;
}

async function appendAfterOpenEvents(
  tx: Prisma.TransactionClient, scope: Scope, context: RollbackExecuteContext,
  rows: readonly LegacyCutoverEvent[], primary: CutoverEventType,
  writes: Parameters<AfterOpenRollbackPorts["append"]>[0], capture?: RollbackCapture, reconciliation?: RollbackReconciliation,
) {
  if (rows.length > 0 && rows[0]?.phase !== "AFTER_OPEN") {
    throw new LegacyRollbackConflict("legacy_rollback_invalid_transition");
  }
  const pending = writes.map(({ eventType, metadata }) =>
    ({ ...scope, eventType, metadata: validateCutoverEventMetadata(eventType, metadata) }));
  foldRollbackState("AFTER_OPEN", [...ledgerEvents(rows), ...pending], capture, reconciliation);
  const sourceOccurredAt = context.sourceOccurredAt ?? new Date();
  const primaryId = actionId(scope, primary, context);
  let previousHash = rows.at(-1)?.integrity_sha256 ?? null;
  const data = pending.map(({ eventType, metadata }, offset) => {
    const eventRef = createHash("sha256").update(stableRollbackEvent([scope, primaryId, offset])).digest("hex");
    // The public client ID grammar excludes "~", keeping generated ledger entries in their own namespace.
    const clientActionId = eventType === primary ? primaryId : `internal~${eventRef}`;
    const integrity = computeRollbackEventIntegrity({
      eventType, eventRef, clientActionId, sourceOccurredAt: sourceOccurredAt.toISOString(), actorUserId: context.actorUserId,
      reasonCode: context.reasonCode, reasonNote: context.reasonNote, metadata, previousHash,
    });
    const row = {
      phase: "AFTER_OPEN", event_type: eventType, metadata, tenant_id: scope.tenantId, import_batch_id: scope.importBatchId,
      rollback_id: scope.rollbackId, event_ref: eventRef, client_action_id: clientActionId, source_occurred_at: sourceOccurredAt,
      sequence_no: rows.length + offset + 1, previous_hash: previousHash, integrity_sha256: integrity,
      actor_user_id: context.actorUserId, reason_code: context.reasonCode, reason_note: context.reasonNote,
    };
    previousHash = integrity;
    return row;
  });
  await tx.legacyCutoverEvent.createMany({ data });
}

function resolveAfterOpenReadPorts(
  tx: Prisma.TransactionClient, scope: Scope, actorUserId: string, resolve: ResolveAfterOpenRollbackSources,
): AfterOpenRollbackSources {
  const sources = resolve(tx, scope, actorUserId);
  return {
    ...sources,
    async verifyDrain(frozenAt) {
      const drain = await readPrismaCutoverDrain(tx, scope.tenantId, "FROZEN_FOR_ROLLBACK");
      return drain.ready && await sources.verifyDrain(frozenAt);
    },
    async readFacts(t0) {
      const facts = await sources.readFacts(t0);
      const dispatches = await readConfirmedImpoundDispatches(tx, scope.tenantId, t0);
      return [...facts, ...dispatches];
    },
  };
}

function runPrismaRollbackAfterOpen(
  client: PrismaClient, scope: Scope, context: RollbackExecuteContext, action: AfterOpenAction, resolve?: ResolveAfterOpenRollbackSources,
): Promise<AfterOpenResult> {
  return withTenantRls(client, scope.tenantId, async (tx) => {
    const policy = await readCutoverPolicy(tx, scope.tenantId, "exclusive");
    const rows = await readRollbackEvents(tx, scope);
    const events = ledgerEvents(rows);
    if (replayAfterOpen(rows, scope, action, context)) return { phase: "AFTER_OPEN", status: action.eventType };
    if (rows.length && rows[0]?.phase !== "AFTER_OPEN") throw new LegacyRollbackConflict("legacy_rollback_invalid_transition");
    if (!resolve) throw rollbackUnavailable();
    return executeAfterOpenRollback({
      ...resolveAfterOpenReadPorts(tx, scope, context.actorUserId, resolve),
      state: policy ? { mode: policy.operational_mode, phase: policy.phase, batchId: policy.import_batch_id, t0: policy.t0 } : null,
      events,
      async freezeWrites() {
        const state = await tx.legacyCutoverState.updateMany({
          where: {
            tenant_id: scope.tenantId, import_batch_id: scope.importBatchId,
            is_current: true, phase: "AFTER_OPEN", operational_mode: "OPEN", policy_version: policy?.policy_version,
          },
          data: { operational_mode: "FROZEN_FOR_ROLLBACK", policy_version: { increment: 1 } },
        });
        if (state.count !== 1) throw new LegacyRollbackConflict("legacy_rollback_batch_conflict");
      },
      append: (writes, capture, reconciliation) =>
        appendAfterOpenEvents(tx, scope, context, rows, action.eventType, writes, capture, reconciliation),
    }, scope, action);
  }, { isolationLevel: "ReadCommitted" });
}

/** Mede e grava a conciliação posterior aos destinos como versão nova, sob a trava exclusiva da virada. */
function runPrismaRollbackRemeasure(
  client: PrismaClient, scope: Scope, actorUserId: string, resolve?: ResolveAfterOpenRollbackSources,
) {
  return withTenantRls(client, scope.tenantId, async (tx) => {
    const policy = await readCutoverPolicy(tx, scope.tenantId, "exclusive");
    if (!resolve) throw rollbackUnavailable();
    const report = await measureAfterOpenReconciliation({
      ...resolveAfterOpenReadPorts(tx, scope, actorUserId, resolve),
      state: policy ? { mode: policy.operational_mode, phase: policy.phase, batchId: policy.import_batch_id, t0: policy.t0 } : null,
      events: ledgerEvents(await readRollbackEvents(tx, scope)),
    }, scope);
    const measurement = await saveRemeasuredReconciliationTx(tx, scope.tenantId, actorUserId, report);
    return { measurement, status: report.status, integritySha256: report.integritySha256 };
  }, { isolationLevel: "ReadCommitted" });
}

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
      const client_action_id = eventType === "PREOPEN_READY" ? `internal~${scope.rollbackId}` : actionId(scope, eventType, context);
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
  return withTenantRls(client, scope.tenantId, async (tx) => {
    const executor = prismaRollbackExecutor(tx, scope, context, revalidate);
    const cutover = await executor.readCurrentCutover();
    // The exclusive lock covers replay lookup and the append. The unique
    // tenant/rollback/action key remains the final constraint on insertion.
    if (replayedAction(await readRollbackEvents(tx, scope), scope, "PREOPEN_EXECUTED", context, {})) {
      return { status: "executed", phase: "BEFORE_OPEN" } as const;
    }
    return executeBeforeOpenRollback({ ...executor, readCurrentCutover: async () => cutover }, scope);
  }, { isolationLevel: "ReadCommitted" });
}

async function readCurrentRollback(
  client: PrismaClient, tenantId: string, actorUserId: string, resolve?: ResolveAfterOpenRollbackSources,
  intake?: RollbackIntakeAuthority,
) {
  return withTenantRls(client, tenantId, async (tx) => {
    const policy = await readCutoverPolicy(tx, tenantId, "shared");
    if (!policy || (policy.phase !== "BEFORE_OPEN" && policy.phase !== "AFTER_OPEN")) return null;
    const phase = policy.phase;
    const frozen = policy.operational_mode === "FROZEN_FOR_ROLLBACK";
    const kind = frozen ? phase === "AFTER_OPEN" ? "WRITES_FROZEN" : "PREOPEN_EXECUTED" : "REQUESTED";
    const current = await tx.legacyCutoverEvent.findFirst({
      where: { tenant_id: tenantId, import_batch_id: policy.import_batch_id, phase, event_type: kind },
      orderBy: [{ source_occurred_at: "desc" }, { id: "desc" }],
      select: { rollback_id: true },
    });
    const actor = await intake?.readActor?.(tx, tenantId, actorUserId);
    if (!current) {
      // Sem volta em curso: só quem pode abrir uma recebe o lote corrente.
      const requestable = policy.operational_mode === (phase === "BEFORE_OPEN" ? "FROZEN_FOR_LOAD" : "OPEN");
      const state = foldRollbackState(phase, []);
      const actions = actor && requestable ? availableRollbackActions(state, actor, null) : [];
      return actions.length === 0 ? null : {
        batchId: policy.import_batch_id, rollbackId: null, state, events: [], pending: null, actions, operationsUnavailable: !resolve,
      };
    }
    const scope = { tenantId, importBatchId: policy.import_batch_id, rollbackId: current.rollback_id };
    const events = ledgerEvents(await readRollbackEvents(tx, scope));
    let pending: RollbackPending | null = null;
    const view = describeRollback(scope, phase, events);
    if (phase === "AFTER_OPEN" && frozen && canRefreshFinanceAfterFreeze(view.state.status)) {
      if (!resolve || !policy.t0) {
        pending = "sources_unavailable";
      } else {
        const ports = resolveAfterOpenReadPorts(tx, scope, actorUserId, resolve);
        try {
          if (view.state.status === "WRITES_FROZEN") {
            await prepareAfterOpenCapture({ ...ports, events }, scope, policy.t0);
          } else {
            const stored = readStoredAfterOpenCapture(scope, events);
            if (stored && view.state.captured === view.state.confirmed) {
              await prepareAfterOpenFinalization({ ...ports, events }, scope, stored);
            } else if (stored) {
              await assertAfterOpenApprovals({ ...ports, events }, stored.financeRequired);
            }
          }
        } catch (error) {
          if (!(error instanceof LegacyRollbackConflict) || !Object.hasOwn(ROLLBACK_PENDING_MESSAGES, error.reason)) throw error;
          pending = error.reason as RollbackPending;
        }
      }
    }
    return {
      batchId: scope.importBatchId,
      rollbackId: scope.rollbackId,
      ...view,
      actions: actor ? availableRollbackActions(view.state, actor, pending) : [],
      pending: pending === null ? null : { code: pending, message: ROLLBACK_PENDING_MESSAGES[pending] },
      operationsUnavailable: !resolve,
    };
  });
}

/** Serviço Prisma da volta: leitura do estado dobrado e execução antes da abertura. */
export function createPrismaLegacyRollbackService(
  client: PrismaClient, revalidate?: RevalidateRollbackApprovals, reopening?: BeforeOpenReopeningAuthority,
  afterOpen?: ResolveAfterOpenRollbackSources,
  intake?: RollbackIntakeAuthority,
) {
  return {
    requestRollback: (
      tenantId: string, batchId: string, phase: CutoverPhase, context: RollbackExecuteContext,
    ) => {
      const rollbackId = requestRollbackId(tenantId, batchId, validateRollbackClientActionId(context.clientActionId));
      const scope = { tenantId, importBatchId: batchId, rollbackId };
      return runPrismaRollbackIntake(client, scope, context, { eventType: "REQUESTED", phase }, intake);
    },
    approveRollback: (
      tenantId: string, batchId: string, rollbackId: string, eventType: RollbackStamp, context: RollbackExecuteContext,
    ) => runPrismaRollbackIntake(client, { tenantId, importBatchId: batchId, rollbackId }, context, { eventType }, intake),
    readCurrent: (tenantId: string, actorUserId: string) => readCurrentRollback(client, tenantId, actorUserId, afterOpen, intake),
    async readState(tenantId: string, batchId: string, rollbackId: string) {
      const scope = { tenantId, importBatchId: batchId, rollbackId };
      const rows = await withTenantRls(client, tenantId, (tx) => readRollbackEvents(tx, scope));
      const phase = rows[0]?.phase === "AFTER_OPEN" ? "AFTER_OPEN" : "BEFORE_OPEN";
      const events = ledgerEvents(rows);
      const capture = phase === "AFTER_OPEN" ? readStoredAfterOpenCapture(scope, events)?.capture : undefined;
      const state = foldRollbackState(phase, events, capture, readStoredAfterOpenReconciliation(scope, capture, events));
      const reentryPackage = buildRollbackReentryPackage(scope, phase, events, rows.at(-1)?.integrity_sha256);
      return { batchId, rollbackId, state, reentryPackage };
    },
    async executeBeforeOpen(tenantId: string, batchId: string, rollbackId: string, context: RollbackExecuteContext) {
      return runPrismaRollbackBeforeOpen(client, { tenantId, importBatchId: batchId, rollbackId }, context, revalidate);
    },
    async advanceBeforeOpen(
      tenantId: string, batchId: string, rollbackId: string,
      action: BeforeOpenReopeningAction, context: RollbackExecuteContext,
    ) {
      const scope = { tenantId, importBatchId: batchId, rollbackId };
      return withTenantRls(client, tenantId, async (tx) => {
        const executor = prismaRollbackExecutor(tx, scope, context, revalidate);
        const cutover = await executor.readCurrentCutover();
        const metadata = action.eventType === "LEGACY_REOPEN_CONFIRMED"
          ? { confirmationRef: action.confirmationRef }
          : {};
        if (replayedAction(await readRollbackEvents(tx, scope), scope, action.eventType, context, metadata)) {
          return { phase: "BEFORE_OPEN", status: action.eventType } as const;
        }
        return advanceBeforeOpenReopening({
          ...executor,
          readCurrentCutover: async () => cutover,
          revalidateGroupManager: () => reopening?.revalidateGroupManager(tx, scope, context.actorUserId) ?? Promise.resolve(false),
          verifyTechnicalConfirmation: (ref) => reopening?.verifyTechnicalConfirmation(tx, scope, ref) ?? Promise.resolve(false),
        }, scope, action);
      }, { isolationLevel: "ReadCommitted" });
    },
    executeAfterOpen: (
      tenantId: string, batchId: string, rollbackId: string, action: AfterOpenAction, context: RollbackExecuteContext,
    ) => runPrismaRollbackAfterOpen(client, { tenantId, importBatchId: batchId, rollbackId }, context, action, afterOpen),
    remeasureReconciliation: (tenantId: string, batchId: string, rollbackId: string, actorUserId: string) =>
      runPrismaRollbackRemeasure(client, { tenantId, importBatchId: batchId, rollbackId }, actorUserId, afterOpen),
  };
}
