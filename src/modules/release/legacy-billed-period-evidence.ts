type EvidenceForSuggestion = {
  readonly signals: readonly string[];
  readonly frozenUnpaid: boolean;
  readonly openCharge: boolean;
  readonly items: readonly { readonly kind: "REMOVAL" | "ADDITIONAL" | null }[];
};

export function suggestConference(evidence: EvidenceForSuggestion | null, hasEntry: boolean): "nothing_received" | "person" {
  if (evidence === null || !hasEntry) return "person";
  if (evidence.signals.length > 0) return "person"; // EVIDENCE_SIGNAL
  if (evidence.frozenUnpaid || evidence.openCharge) return "person"; // EVIDENCE_FROZEN
  if (evidence.items.some((item) => item.kind === null)) return "person"; // EVIDENCE_MANUAL_KIND
  return "nothing_received";
}

export type ReviewEvidence = { hash: string; signals: string[]; frozenUnpaid: boolean; openCharge: boolean; items: { kind: "REMOVAL" | "ADDITIONAL" | null; kindReason: string | null; description: string; quantity: string | null; unitAmount: string | null; amount: string | null }[] };
export function projectReviewEvidence(hash: string | null, raw: unknown): ReviewEvidence | null {
  if (!hash || !raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  if (!Array.isArray(p.signals) || !p.signals.every((s) => typeof s === "string" && ["paid_date", "title_settled", "gateway_paid", "invoice"].includes(s)) || typeof p.frozenUnpaid !== "boolean" || typeof p.openCharge !== "boolean" || !Array.isArray(p.items)) return null;
  const items: ReviewEvidence["items"] = [];
  for (const value of p.items) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const item = value as Record<string, unknown>;
    if (item.kind !== null && item.kind !== "REMOVAL" && item.kind !== "ADDITIONAL") return null;
    if (typeof item.description !== "string" || ![item.quantity, item.unitAmount, item.amount].every((v) => v === null || typeof v === "string")) return null;
    items.push({ kind: item.kind, kindReason: item.kind === null ? "source_unspecified" : null, description: item.description, quantity: item.quantity as string | null, unitAmount: item.unitAmount as string | null, amount: item.amount as string | null });
  }
  return { hash, signals: p.signals, frozenUnpaid: p.frozenUnpaid, openCharge: p.openCharge, items };
}
