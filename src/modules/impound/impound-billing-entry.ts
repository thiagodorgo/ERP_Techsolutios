import { Prisma } from "@prisma/client";

import type { ImpoundProcess } from "./impound.types.js";

// B-CORRECAO-DEPOIS-DA-SAIDA — depois da saída, corrigir a entrada só corrige o registro. A data que valia para a cobrança
// fica presa no processo. Toda conta de dinheiro usa ESTA data, nunca entered_at direto.
// Quem criar um caminho que REABRE a passagem encerrada (estorno depois da saída, resultado do leilão corrigido) tem de, na
// mesma transação, esvaziar as duas colunas e acertar as diárias a partir da data presa.
export const BILLING_ENTRY_SQL = Prisma.sql`CASE WHEN billing_entry_locked_at IS NULL THEN entered_at ELSE billing_entered_at END`;

export const ENTRY_CORRECTED_NOTICE = "Data de entrada corrigida depois da saída; o valor cobrado não mudou.";

/** Aviso dos documentos que mostram a data corrigida ao lado das diárias da data antiga. */
export function entryCorrectedNotice(
  process: Pick<ImpoundProcess, "enteredAt" | "billingEntryLockedAt" | "billingEnteredAt">,
): string | undefined {
  if (!process.billingEntryLockedAt) return undefined;
  return process.enteredAt?.getTime() === process.billingEnteredAt?.getTime() ? undefined : ENTRY_CORRECTED_NOTICE;
}
