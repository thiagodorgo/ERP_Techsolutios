import type { Prisma } from "@prisma/client";

import { holdMissingCriteria } from "../legacy-import-prisma.repository.js";
import type { LegacyYardCreationDecision } from "./yard-creation.js";

type YardHold = Extract<LegacyYardCreationDecision, { kind: "hold_missing_criteria" }>;

/** A carga já preservou o original na mesma transação ou em passagem anterior do lote. */
export async function persistYardHold(
  tx: Prisma.TransactionClient,
  tenantId: string,
  batch: { readonly importBatchId: string; readonly sourceSystem: string; readonly actorUserId?: string | null },
  decision: YardHold,
): Promise<void> {
  const original = await tx.historicalRecord.findFirst({
    where: {
      tenant_id: tenantId,
      import_batch_id: batch.importBatchId,
      source_system: batch.sourceSystem,
      source_table: decision.sourceTable,
      source_key: decision.sourceKey,
    },
    select: { id: true },
  });
  if (!original) throw new Error("legacy_yard_original_missing");

  const hold = holdMissingCriteria(tx, tenantId, { ...batch, preserveReasons: true });
  await hold(decision.sourceTable, decision.sourceKey, `Falta o campo ${decision.field}.`);
}
