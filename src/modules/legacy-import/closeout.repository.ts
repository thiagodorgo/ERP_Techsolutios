import type { LegacyCloseoutEvaluation, LegacyCloseoutReceipt } from "./closeout.types.js";

/**
 * Fechamento atômico e idempotente. O tenant e o lote vêm do executor autenticado,
 * nunca do corpo da entrada. O digest (`evidenceSha256`) é o critério de repetição.
 */
export interface LegacyCloseoutRepository {
  closeAtomically(
    tenantId: string,
    actorUserId: string,
    evaluation: LegacyCloseoutEvaluation,
  ): Promise<LegacyCloseoutReceipt>;
}