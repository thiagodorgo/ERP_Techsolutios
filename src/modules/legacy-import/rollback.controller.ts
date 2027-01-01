import type { Request } from "express";

import { UUID_PATTERN } from "../auth/services/session-liveness.service.js";
import type { CutoverPhase } from "./cutover-events.js";
import type { describeRollback, RollbackPending, RollbackUserAction } from "./rollback-read-model.js";
import {
  type buildRollbackReentryPackage,
  foldRollbackState, LegacyRollbackConflict, type AfterOpenAction, type AfterOpenResult, type BeforeOpenReopeningAction, type LegacyRollbackState,
} from "./rollback.service.js";
import type { RollbackExecuteContext, RollbackStamp } from "./rollback.repository.js";

export type LegacyRollbackReadModel = {
  readonly batchId: string;
  readonly rollbackId: string;
  readonly state: LegacyRollbackState;
  readonly reentryPackage?: ReturnType<typeof buildRollbackReentryPackage>;
};

type LegacyRollbackCurrent = ReturnType<typeof describeRollback> & {
  readonly batchId: string;
  readonly rollbackId: string | null;
  readonly actions: readonly RollbackUserAction[];
  readonly pending: { readonly code: RollbackPending; readonly message: string } | null;
  readonly operationsUnavailable: boolean;
};

export type LegacyRollbackService = {
  requestRollback?(
    tenantId: string, batchId: string, phase: CutoverPhase, context: RollbackExecuteContext,
  ): Promise<{ readonly batchId: string; readonly rollbackId: string; readonly phase: CutoverPhase; readonly status: "REQUESTED" | RollbackStamp }>;
  approveRollback?(
    tenantId: string, batchId: string, rollbackId: string, stamp: RollbackStamp, context: RollbackExecuteContext,
  ): Promise<{ readonly batchId: string; readonly rollbackId: string; readonly phase: CutoverPhase; readonly status: "REQUESTED" | RollbackStamp }>;
  readCurrent?(tenantId: string, actorUserId: string): Promise<LegacyRollbackCurrent | null>;
  readState(tenantId: string, batchId: string, rollbackId: string): Promise<LegacyRollbackReadModel>;
  executeBeforeOpen(tenantId: string, batchId: string, rollbackId: string, context: RollbackExecuteContext): Promise<{ readonly status: "executed" }>;
  advanceBeforeOpen?(
    tenantId: string, batchId: string, rollbackId: string,
    action: BeforeOpenReopeningAction, context: RollbackExecuteContext,
  ): Promise<{ readonly phase: "BEFORE_OPEN"; readonly status: BeforeOpenReopeningAction["eventType"] }>;
  executeAfterOpen?(
    tenantId: string, batchId: string, rollbackId: string, action: AfterOpenAction, context: RollbackExecuteContext,
  ): Promise<AfterOpenResult>;
  /** Mede de novo a organização congelada, depois do último destino. Não abre escrita nem altera a medição da carga. */
  remeasureReconciliation?(tenantId: string, batchId: string, rollbackId: string, actorUserId: string): Promise<unknown>;
};

/** Concluir mede antes, quando a conciliação posterior ao último destino ainda não existe. Diferença mantém a volta pendente. */
export async function finalizeWithMeasurement<T>(finalize: () => Promise<T>, remeasure?: () => Promise<unknown>): Promise<T> {
  try {
    return await finalize();
  } catch (error) {
    if (!remeasure || !(error instanceof LegacyRollbackConflict) || error.reason !== "legacy_rollback_reconciliation_pending") throw error;
    await remeasure();
    return finalize();
  }
}

export type LegacyRollbackServiceResolver = () => Promise<LegacyRollbackService>;

/** Lê os eventos e dobra o estado da volta, para a visão de reconciliação. */
export function foldLegacyRollbackState(
  events: readonly { eventType: string; metadata?: unknown }[],
  phase: "BEFORE_OPEN" | "AFTER_OPEN",
): LegacyRollbackState {
  return foldRollbackState(phase, events as never);
}

export function readRollbackParams(request: Request): { readonly batchId: string; readonly rollbackId: string } {
  const rollbackId = request.params.rollbackId;
  if (typeof rollbackId !== "string" || !UUID_PATTERN.test(rollbackId)) {
    throw new TypeError("legacy_rollback_missing_target");
  }
  return { batchId: readRollbackBatchId(request), rollbackId: rollbackId.toLowerCase() };
}

export function readRollbackBatchId(request: Request): string {
  const batchId = request.params.batchId;
  if (typeof batchId !== "string" || !UUID_PATTERN.test(batchId)) throw new TypeError("legacy_rollback_missing_target");
  return batchId.toLowerCase();
}