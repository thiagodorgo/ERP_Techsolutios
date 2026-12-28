import type { Prisma } from "@prisma/client";

import { holdMissingCriteria } from "../legacy-import-prisma.repository.js";
import type { LegacyYardCreationDecision } from "./yard-creation.js";

type YardHold = Pick<LegacyYardCreationDecision, "sourceTable" | "sourceKey"> & (
  | { readonly field: string }
  | { readonly reason: "shared_account_confirmation_required" }
);

/** A carga já preservou o original na mesma transação ou em passagem anterior do lote. */
export async function persistYardHold(
  tx: Prisma.TransactionClient,
  tenantId: string,
  batch: { readonly importBatchId: string; readonly sourceSystem: string; readonly actorUserId?: string | null },
  decision: YardHold,
  options?: { readonly reuseArchivedOrigin: boolean },
): Promise<void> {
  const original = await tx.historicalRecord.findFirst({
    where: {
      tenant_id: tenantId,
      ...(options?.reuseArchivedOrigin ? {} : { import_batch_id: batch.importBatchId }),
      source_system: batch.sourceSystem,
      source_table: decision.sourceTable,
      source_key: decision.sourceKey,
    },
    select: { id: true },
  });
  if (!original) throw new Error("legacy_yard_original_missing");

  const hold = holdMissingCriteria(tx, tenantId, { ...batch, preserveReasons: true });
  const reason = "reason" in decision ? decision.reason : `Falta o campo ${decision.field}.`;
  await hold(decision.sourceTable, decision.sourceKey, reason);
}
