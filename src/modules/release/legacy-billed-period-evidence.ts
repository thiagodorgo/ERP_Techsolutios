import { buildAccrualParams, computeDuePeriods, endOfLocalDay, localDateStr } from "../charging/charge.accrual.js";
import type { AccrualContext } from "../charging/charge.types.js";
import { parseDay, parseOtherCharges, type LegacyOtherChargesAnswer } from "./legacy-billed-period-check.validators.js";
import type { LegacyReceipt } from "./legacy-receipt-proof.js";
import { ReleaseError } from "./release.types.js";

type EvidenceForSuggestion = {
  readonly signals: readonly string[];
  readonly frozenUnpaid: boolean;
  readonly openCharge: boolean;
  readonly items: readonly { readonly kind: "REMOVAL" | "ADDITIONAL" | "DAILY" | null }[];
};

export function suggestConference(evidence: EvidenceForSuggestion | null, hasEntry: boolean): "nothing_received" | "person" {
  if (evidence === null || !hasEntry) return "person";
  if (evidence.signals.length > 0) return "person"; // EVIDENCE_SIGNAL
  if (evidence.frozenUnpaid || evidence.openCharge) return "person"; // EVIDENCE_FROZEN
  if (evidence.items.some((item) => item.kind === null)) return "person"; // EVIDENCE_MANUAL_KIND
  return "nothing_received";
}

export type ReviewEvidence = { hash: string; signals: string[]; frozenUnpaid: boolean; openCharge: boolean; settledAmount?: string; items: { kind: "REMOVAL" | "ADDITIONAL" | "DAILY" | null; kindReason: string | null; description: string; quantity: string | null; unitAmount: string | null; amount: string | null }[] };
export function projectReviewEvidence(hash: string | null, raw: unknown): ReviewEvidence | null {
  if (!hash || !raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  if (!Array.isArray(p.signals) || !p.signals.every((s) => typeof s === "string" && ["paid_date", "title_settled", "gateway_paid", "invoice"].includes(s)) || typeof p.frozenUnpaid !== "boolean" || typeof p.openCharge !== "boolean" || !Array.isArray(p.items)) return null;
  const items: ReviewEvidence["items"] = [];
  for (const value of p.items) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const item = value as Record<string, unknown>;
    if (item.kind !== null && item.kind !== "REMOVAL" && item.kind !== "ADDITIONAL" && item.kind !== "DAILY") return null;
    if (typeof item.description !== "string" || ![item.quantity, item.unitAmount, item.amount].every((v) => v === null || typeof v === "string")) return null;
    items.push({ kind: item.kind, kindReason: item.kind === null ? "source_unspecified" : null, description: item.description, quantity: item.quantity as string | null, unitAmount: item.unitAmount as string | null, amount: item.amount as string | null });
  }
  const settledAmount = readBatchSettledAmount(raw);
  return { hash, signals: p.signals, frozenUnpaid: p.frozenUnpaid, openCharge: p.openCharge, items,
    ...(settledAmount === undefined ? {} : { settledAmount }) };
}

// ── F4 · lote ─────────────────────────────────────────────────────────────────────────────────────────────────
// O lote só aceita o que bate exatamente e reconfere o hash NA HORA (a lista pode ter ficado velha entre a tela e
// o envio). A classificação é pura e conservadora: o que o resumo não prova vai para "individual" (um a um).

export type LegacyEvidenceVerdict = "nothing_billed" | "billed_and_received" | "individual";

export type LegacyBatchEvidenceItem = Pick<ReviewEvidence["items"][number], "kind" | "description" | "quantity" | "unitAmount" | "amount">;

export type LegacyBatchEvidence = {
  /** As quatro fontes do antigo foram lidas até o fim para esta organização e este veículo tem resumo. */
  readonly loadComplete: boolean;
  /** Integridade gravada pelo importador F6 (sha256 do payload). Nunca recomputada a partir do JSONB do banco. */
  readonly hash: string | null;
  readonly signals: readonly string[];
  readonly frozenUnpaid: boolean;
  readonly openCharge: boolean;
  readonly items: readonly LegacyBatchEvidenceItem[];
  /** "cobrado e recebido" com o que o resumo permite provar; ver a nota residual no diário. */
  readonly receivedInFull: boolean;
  /** Último dia cobrado e recebido, em AAAA-MM-DD, quando `receivedInFull`. */
  readonly billedThrough: string | null;
  readonly settledAmount?: string;
  /** Uma carga anterior comprovava mais dias ou mais valor e ninguém conferiu a diferença ainda. */
  readonly largerReceipt?: LegacyReceipt | null;
};

export function verifiedBatchThrough(
  raw: unknown,
  context: AccrualContext,
  now: Date,
): string | null {
  if (!context.enteredAt || raw === null || typeof raw !== "object") return null;
  const proof = (raw as Record<string, unknown>).batchReceipt;
  if (proof === null || typeof proof !== "object") return null;
  const { entryDay, billedThrough, dailyCount, settledAmount } = proof as Record<string, unknown>;
  if (settledAmount === "0.00") return null;
  if (entryDay !== localDateStr(context.enteredAt, context.timezone) ||
      typeof dailyCount !== "number" || !Number.isSafeInteger(dailyCount) || dailyCount <= 0) return null;
  let through: string;
  try {
    through = parseDay(billedThrough);
  } catch (error) {
    if (error instanceof ReleaseError) return null;
    throw error;
  }
  if (typeof entryDay !== "string" || through < entryDay || through > localDateStr(now, context.timezone)) return null;
  if ((Date.parse(through) - Date.parse(entryDay)) / 86_400_000 + 1 !== dailyCount) return null;
  const end = endOfLocalDay(through, context.timezone);
  const asOf = end < now ? end : now;
  const periods = computeDuePeriods(buildAccrualParams(
    { ...context, legacyBilledThrough: null, legacyPaidStopAt: undefined }, asOf,
  ));
  return periods.length === dailyCount && periods.at(-1)?.refDate === through ? through : null;
}

export function readBatchSettledAmount(raw: unknown): string | undefined {
  if (raw === null || typeof raw !== "object") return;
  const proof = (raw as Record<string, unknown>).batchReceipt;
  if (proof === null || typeof proof !== "object") return;
  const { settledAmount } = proof as Record<string, unknown>;
  if (typeof settledAmount === "string" && /^(?:0|[1-9]\d{0,11})\.\d{2}$/.test(settledAmount)) {
    return settledAmount;
  }
}

/** Zero só vem de um recibo conciliado ou da prova de que nada foi cobrado. */
export function readConferenceEvidenceAmount(raw: unknown): string | undefined {
  const receipt = readBatchSettledAmount(raw);
  if (receipt !== undefined) return receipt;
  if (hasNothingBilledProof(raw)) return "0.00";
}

export function hasNothingBilledProof(raw: unknown): boolean {
  return raw !== null && typeof raw === "object" && (raw as Record<string, unknown>).batchNothingBilled === true;
}

export function hashEvidence(current: LegacyBatchEvidence | null | undefined): string | null {
  return current?.hash ?? null;
}

export type LegacyBatchItem = { readonly processId: string; readonly evidenceHash: string };

type ExactBatchOutcome = {
  readonly verdict: Exclude<LegacyEvidenceVerdict, "individual">;
  readonly otherCharges: LegacyOtherChargesAnswer;
  readonly settledAmount: string;
};

function exactBatchOutcome(evidence: LegacyBatchEvidence): ExactBatchOutcome | null {
  if (!evidence.loadComplete || evidence.frozenUnpaid || evidence.openCharge) return null; // EXACT_LOAD
  if (evidence.largerReceipt) return null; // EXACT_LARGER_RECEIPT
  try {
    if (evidence.signals.length > 0) {
      if (!evidence.receivedInFull || evidence.settledAmount === undefined || evidence.settledAmount === "0.00") return null; // EXACT_RECEIVED
      parseDay(evidence.billedThrough);
      return {
        verdict: "billed_and_received", settledAmount: evidence.settledAmount,
        otherCharges: { answer: "none", newItems: [], existingChargeIds: [] },
      };
    }
    const newItems = [];
    for (const { kind, description, amount } of evidence.items) {
      if ((kind !== "REMOVAL" && kind !== "ADDITIONAL") || amount === null) return null; // EXACT_CHARGE_EVIDENCE
      if (/^0{1,10}(?:\.0{1,2})?$/.test(amount)) continue;
      newItems.push({ kind, description, amount });
    }
    const otherCharges = parseOtherCharges({ answer: newItems.length ? "posted" : "none", new_items: newItems });
    return { verdict: "nothing_billed", settledAmount: "0.00", otherCharges };
  } catch (error) {
    if (error instanceof ReleaseError) return null;
    throw error;
  }
}

export function classifyLegacyEvidence(evidence: LegacyBatchEvidence): LegacyEvidenceVerdict {
  return exactBatchOutcome(evidence)?.verdict ?? "individual";
}

export type LegacyBatchItemDecision =
  | ({ readonly accepted: true; readonly processId: string } & ExactBatchOutcome)
  | { readonly accepted: false; readonly processId: string; readonly reason: string; readonly message: string };

export function decideBatchItem(current: LegacyBatchEvidence, item: LegacyBatchItem): LegacyBatchItemDecision {
  if (hashEvidence(current) !== item.evidenceHash) return changedItem(item); // EXACT_HASH
  const outcome = exactBatchOutcome(current);
  return outcome === null ? individualRefusal(item, current) : { accepted: true, processId: item.processId, ...outcome };
}

export function changedItem(item: LegacyBatchItem): LegacyBatchItemDecision {
  return { accepted: false, processId: item.processId, reason: "legacy_billed_period_evidence_changed", message: "A evidência deste processo mudou; atualize a lista." };
}

export function individualRefusal(item: LegacyBatchItem, evidence: LegacyBatchEvidence): LegacyBatchItemDecision {
  if (!evidence.loadComplete) {
    return { accepted: false, processId: item.processId, reason: "legacy_billed_period_load_incomplete", message: "Carga incompleta: confira este processo um a um." };
  }
  if (evidence.largerReceipt) {
    return { accepted: false, processId: item.processId, reason: "legacy_billed_period_larger_proof", message: "Uma carga anterior comprovava mais pagamento: confira um a um." };
  }
  if (evidence.frozenUnpaid) {
    return { accepted: false, processId: item.processId, reason: "legacy_billed_period_value_frozen", message: "Valor travado sem recebimento: confira um a um." };
  }
  if (evidence.openCharge) {
    return { accepted: false, processId: item.processId, reason: "legacy_billed_period_open_charge", message: "Cobrança ou conta em aberto: confira um a um." };
  }
  if (evidence.signals.length > 0) {
    if (evidence.receivedInFull && evidence.settledAmount === undefined) {
      return { accepted: false, processId: item.processId, reason: "legacy_billed_period_individual", message: "O resumo não comprova o valor recebido. Confira este processo pelo recibo antigo." };
    }
    return { accepted: false, processId: item.processId, reason: "legacy_billed_period_partial_receipt", message: "Recebimento parcial: confira um a um." };
  }
  if (evidence.items.some((entry) => entry.amount === null)) {
    return { accepted: false, processId: item.processId, reason: "legacy_billed_period_item_unpriced", message: "Item sem preço: confira um a um." };
  }
  return { accepted: false, processId: item.processId, reason: "legacy_billed_period_individual", message: "Confira este processo um a um." };
}
