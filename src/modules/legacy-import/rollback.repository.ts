import { createHash } from "node:crypto";

import type { CutoverEventType } from "./cutover-events.js";
import type { RollbackScope } from "./rollback.service.js";

export type RollbackExecuteContext = {
  readonly actorUserId: string;
  readonly reasonCode: string;
  readonly reasonNote: string;
  readonly sourceOccurredAt?: Date;
};

/**
 * Contrato do repositório da volta (F1). O executor do banco recebe a unidade
 * transacional do chamador — nunca abre transação própria. A atomicidade da
 * rota vem de uma única unidade com a trava exclusiva da virada.
 */
export type RollbackEventLedger = {
  readonly scope: RollbackScope;
  append(eventType: CutoverEventType, metadata: Record<string, unknown>): Promise<void>;
};

/** Desativa o corte e fecha o lote, na mesma unidade do ledger. */
export type CutoverRollbackWriter = {
  readCurrentMode(tenantId: string, lock: "exclusive"): Promise<string | undefined>;
  markBatchRolledBack(tenantId: string, batchId: string): Promise<void>;
  deactivateCutover(tenantId: string): Promise<void>;
};

export function stableRollbackEvent(input: unknown): string {
  return JSON.stringify(input, (key, value) => {
    if (value instanceof Date) return value.toISOString();
    if (Array.isArray(value)) return value;
    if (value && typeof value === "object") {
      return Object.keys(value).sort().reduce<Record<string, unknown>>((acc, k) => {
        acc[k] = (value as Record<string, unknown>)[k];
        return acc;
      }, {});
    }
    return value;
  });
}

/** Hash de integridade do evento, encadeado pelo hash anterior. */
export function computeRollbackEventIntegrity(event: {
  readonly eventType: string;
  readonly eventRef: string;
  readonly clientActionId: string;
  readonly sourceOccurredAt: string;
  readonly actorUserId: string | null;
  readonly reasonCode: string;
  readonly reasonNote: string;
  readonly metadata: Record<string, unknown>;
  readonly previousHash: string | null;
}): string {
  return createHash("sha256").update(stableRollbackEvent(event), "utf8").digest("hex");
}