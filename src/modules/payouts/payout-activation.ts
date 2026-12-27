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

/**
 * Compara a regra que a pessoa viu com a que está em vigor. Só vale chamada com a trava de escopo já em mãos.
 * `undefined` = quem chamou não declarou o que viu; `null` = viu o escopo sem regra.
 */
export function assertExpectedActiveRule(expected: string | null | undefined, current: Pick<PayoutRule, "id"> | undefined): void {
  if (expected === undefined || expected === (current?.id ?? null)) return;
  throw new PayoutError(409, "payout_active_rule_changed", "A regra em vigor mudou. Confira a atual antes de trocar.");
}
