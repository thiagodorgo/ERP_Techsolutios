// Regra pura das partes do repasse. Mora fora de payout.service.ts porque a carga do sistema antigo também a usa, e o
// caminho de carga não pode alcançar a configuração do servidor nem a conferência de acesso (B-LEG-M14-05 C2/C4).
import { PayoutError, type PayoutRule, type PayoutRuleShareView, type YardPayoutProfileShare } from "./payout.types.js";

export function normalizePercentage(value: string): string {
  if (typeof value !== "string" || !/^(?:0|[1-9]\d{0,2})(?:\.\d{1,6})?$/.test(value)) {
    throw new PayoutError(422, "invalid_percentage", "Percentage must be an exact decimal from 0 to 100.");
  }
  const [whole, fraction = ""] = value.split(".");
  if (BigInt(whole) > 100n || (whole === "100" && /[1-9]/.test(fraction))) {
    throw new PayoutError(422, "invalid_percentage", "Percentage must be an exact decimal from 0 to 100.");
  }
  return `${whole}.${fraction.padEnd(6, "0")}`;
}

export const HUNDRED_PERCENT_SCALED = 100_000_000n;

export function percentageToScaled(value: string): bigint {
  const [whole, fraction] = normalizePercentage(value).split(".");
  return BigInt(whole) * 1_000_000n + BigInt(fraction);
}

export function assertPayoutProfileShares(shares: readonly Pick<YardPayoutProfileShare, "recipientId" | "percentage">[]): void {
  if (shares.length === 0) throw new PayoutError(422, "payout_profile_shares_empty", "Perfil de plataforma sem recebedor.");
  if (new Set(shares.map((share) => share.recipientId)).size !== shares.length) {
    throw new PayoutError(422, "payout_profile_recipient_repeated", "Recebedor repetido no perfil.");
  }
  let sum = 0n;
  for (const share of shares) {
    const scaled = percentageToScaled(share.percentage);
    if (scaled <= 0n) throw new PayoutError(422, "payout_profile_share_not_positive", "Parte do perfil deve ser maior que zero.");
    sum += scaled;
  }
  if (sum !== HUNDRED_PERCENT_SCALED) throw new PayoutError(422, "payout_profile_shares_not_100", "Partes do perfil não somam 100%.");
}

export function carryProfileEntries(
  previousShares: readonly YardPayoutProfileShare[],
  input: readonly { readonly recipientId: string; readonly percentage: string }[],
  occurredAt: Date,
  lastEntrySeq: bigint,
): YardPayoutProfileShare[] {
  let nextEntrySeq = lastEntrySeq;
  return input.map((share) => {
    const percentage = normalizePercentage(share.percentage);
    const previous = previousShares.find((candidate) => candidate.recipientId === share.recipientId);
    if (previous) {
      return {
        recipientId: share.recipientId,
        percentage,
        enteredProfileAt: previous.enteredProfileAt,
        entrySeq: previous.entrySeq,
      };
    }
    nextEntrySeq += 1n;
    return { recipientId: share.recipientId, percentage, enteredProfileAt: occurredAt, entrySeq: nextEntrySeq };
  });
}

/** As partes como a pessoa lê: o recebedor único da regra ou, na regra dividida, quem está no perfil para o qual ela aponta. */
export function payoutRuleShares(
  rule: Pick<PayoutRule, "recipientId" | "percentage">,
  profileShares: readonly { readonly recipientId: string; readonly percentage: string }[],
  nameOf: (recipientId: string) => string | undefined,
): PayoutRuleShareView[] {
  const parts = rule.recipientId && rule.percentage !== undefined ? [{ recipientId: rule.recipientId, percentage: rule.percentage }] : profileShares;
  return parts.map(({ recipientId, percentage }) => ({ recipientId, recipientName: nameOf(recipientId) ?? "Recebedor não encontrado", percentage }));
}
