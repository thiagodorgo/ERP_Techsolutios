import { parseDay, parseOtherCharges, type LegacyOtherChargesAnswer } from "./legacy-billed-period-check.validators.js";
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

export type ReviewEvidence = { hash: string; signals: string[]; frozenUnpaid: boolean; openCharge: boolean; items: { kind: "REMOVAL" | "ADDITIONAL" | "DAILY" | null; kindReason: string | null; description: string; quantity: string | null; unitAmount: string | null; amount: string | null }[] };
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
  return { hash, signals: p.signals, frozenUnpaid: p.frozenUnpaid, openCharge: p.openCharge, items };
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
};

export function hashEvidence(current: LegacyBatchEvidence | null | undefined): string | null {
  return current?.hash ?? null;
}

export type LegacyBatchItem = { readonly processId: string; readonly evidenceHash: string };

type ExactBatchOutcome = {
  readonly verdict: Exclude<LegacyEvidenceVerdict, "individual">;
  readonly otherCharges: LegacyOtherChargesAnswer;
};

function exactBatchOutcome(evidence: LegacyBatchEvidence): ExactBatchOutcome | null {
  if (!evidence.loadComplete || evidence.frozenUnpaid || evidence.openCharge) return null; // EXACT_LOAD
  try {
    if (evidence.signals.length > 0) {
      if (!evidence.receivedInFull) return null; // EXACT_RECEIVED
      parseDay(evidence.billedThrough);
      return { verdict: "billed_and_received", otherCharges: { answer: "none", newItems: [], existingChargeIds: [] } };
    }
    const newItems = [];
    for (const { kind, description, amount } of evidence.items) {
      if ((kind !== "REMOVAL" && kind !== "ADDITIONAL") || amount === null) return null; // EXACT_CHARGE_EVIDENCE
      if (/^0{1,10}(?:\.0{1,2})?$/.test(amount)) continue;
      newItems.push({ kind, description, amount });
    }
    const otherCharges = parseOtherCharges({ answer: newItems.length ? "posted" : "none", new_items: newItems });
    return { verdict: "nothing_billed", otherCharges };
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
  if (evidence.frozenUnpaid) {
    return { accepted: false, processId: item.processId, reason: "legacy_billed_period_value_frozen", message: "Valor travado sem recebimento: confira um a um." };
  }
  if (evidence.openCharge) {
    return { accepted: false, processId: item.processId, reason: "legacy_billed_period_open_charge", message: "Cobrança ou conta em aberto: confira um a um." };
  }
  if (evidence.signals.length > 0) {
    return { accepted: false, processId: item.processId, reason: "legacy_billed_period_partial_receipt", message: "Recebimento parcial: confira um a um." };
  }
  if (evidence.items.some((entry) => entry.amount === null)) {
    return { accepted: false, processId: item.processId, reason: "legacy_billed_period_item_unpriced", message: "Item sem preço: confira um a um." };
  }
  return { accepted: false, processId: item.processId, reason: "legacy_billed_period_individual", message: "Confira este processo um a um." };
}
