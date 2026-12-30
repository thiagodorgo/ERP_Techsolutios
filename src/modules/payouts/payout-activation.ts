import { createHash } from "node:crypto";

import { PayoutError, type PayoutRule } from "./payout.types.js";

/**
 * A regra vigente nasce com identificador próprio, tirado do rascunho que a originou. É o vínculo entre os dois: quem
 * reenvia a mesma ativação (a resposta se perdeu) acha a versão que ela criou, sem confundir com a de outra pessoa.
 */
export function activatedRuleId(draftRuleId: string): string {
  const hash = createHash("sha256").update(`payout-rule-activation:${draftRuleId.toLowerCase()}`).digest("hex");
  const variant = ((parseInt(hash[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-${variant}${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

/** Importado do sistema antigo, ou sem prova de que nasceu aqui: a tela sempre exige a vigência ao criar o rascunho. */
export function isHistoricalDraft(draft: Pick<PayoutRule, "effectiveFrom">, hasLegacyOrigin = false): boolean {
  return hasLegacyOrigin || draft.effectiveFrom === undefined;
}

/**
 * Um rascunho histórico só pode ser a primeira regra do escopo. Com regra em vigor ele não a substitui, mesmo que tenha
 * chegado depois: a carga não prova a precedência entre os dois. Fica como está, na lista de pendências.
 */
export function assertHistoricalDraftMayActivate(historical: boolean, current: Pick<PayoutRule, "id"> | undefined): void {
  if (!historical || !current) return;
  throw new PayoutError(409, "payout_rule_history_not_confirmable", "O rascunho do sistema antigo não pode substituir a regra em vigor.");
}

/**
 * Compara a regra que a pessoa viu com a que está em vigor. Só vale chamada com a trava de escopo já em mãos.
 * `undefined` = quem chamou não declarou o que viu; `null` = viu o escopo sem regra.
 */
export function assertExpectedActiveRule(expected: string | null | undefined, current: Pick<PayoutRule, "id"> | undefined): void {
  if (expected === undefined || expected === (current?.id ?? null)) return;
  throw new PayoutError(409, "payout_active_rule_changed", "A regra em vigor mudou. Confira a atual antes de trocar.");
}

export function assertActivationVigency(occurredAt: Date, currentStart: Date | null | undefined): void {
  if (!currentStart || occurredAt >= currentStart) return;
  throw new PayoutError(409, "payout_rule_vigency_conflict", "A troca não pode anteceder o início da regra em vigor.");
}
