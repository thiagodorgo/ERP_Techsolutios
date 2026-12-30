import type { Request } from "express";

import { UUID_PATTERN } from "../auth/services/session-liveness.service.js";
import {
  foldRollbackState, type AfterOpenAction, type AfterOpenResult, type BeforeOpenReopeningAction, type LegacyRollbackState,
} from "./rollback.service.js";
import type { RollbackExecuteContext } from "./rollback.repository.js";

export type LegacyRollbackReadModel = {
  readonly batchId: string;
  readonly rollbackId: string;
  readonly state: LegacyRollbackState;
};

export type LegacyRollbackService = {
  readState(tenantId: string, batchId: string, rollbackId: string): Promise<LegacyRollbackReadModel>;
  executeBeforeOpen(tenantId: string, batchId: string, rollbackId: string, context: RollbackExecuteContext): Promise<{ readonly status: "executed" }>;
  advanceBeforeOpen?(
    tenantId: string, batchId: string, rollbackId: string,
    action: BeforeOpenReopeningAction, context: RollbackExecuteContext,
  ): Promise<{ readonly phase: "BEFORE_OPEN"; readonly status: BeforeOpenReopeningAction["eventType"] }>;
  executeAfterOpen?(
    tenantId: string, batchId: string, rollbackId: string, action: AfterOpenAction, context: RollbackExecuteContext,
  ): Promise<AfterOpenResult>;
};

export type LegacyRollbackServiceResolver = () => Promise<LegacyRollbackService>;

/** Lê os eventos e dobra o estado da volta, para a visão de reconciliação. */
export function foldLegacyRollbackState(
  events: readonly { eventType: string; metadata?: unknown }[],
  phase: "BEFORE_OPEN" | "AFTER_OPEN",
): LegacyRollbackState {
  return foldRollbackState(phase, events as never);
}

export function readRollbackParams(request: Request): { readonly batchId: string; readonly rollbackId: string } {
  const batchId = request.params.batchId;
  const rollbackId = request.params.rollbackId;
  if (typeof batchId !== "string" || typeof rollbackId !== "string" ||
      !UUID_PATTERN.test(batchId) || !UUID_PATTERN.test(rollbackId)) {
    throw new TypeError("legacy_rollback_missing_target");
  }
  return { batchId: batchId.toLowerCase(), rollbackId: rollbackId.toLowerCase() };
}
