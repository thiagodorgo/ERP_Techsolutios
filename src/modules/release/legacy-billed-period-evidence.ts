type EvidenceForSuggestion = {
  readonly signals: readonly string[];
  readonly frozenUnpaid: boolean;
  readonly openCharge: boolean;
};

export function suggestConference(evidence: EvidenceForSuggestion | null, hasEntry: boolean): "nothing_received" | "person" {
  if (evidence === null || !hasEntry) return "person";
  if (evidence.signals.length > 0) return "person"; // EVIDENCE_SIGNAL
  if (evidence.frozenUnpaid || evidence.openCharge) return "person"; // EVIDENCE_FROZEN
  return "nothing_received";
}
