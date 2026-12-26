export type YardExitProofStatus = "missing_exit" | "not_final" | "not_bound_to_release" | "recipient_signature_pending" | "signature_recipient_changed" | "acknowledgement_pending" | "acknowledgement_recipient_changed" | "recipient_mismatch" | "refusal_incomplete" | "observation_missing" | "satisfied";
export type YardExitProofInput = {
  release: { id: string; createdAt: Date; recipientPartyId?: string | null; recipientVersion: number };
  exitRun?: { status: string; startedAt: Date };
  recipientSignature?: { status: "signed" | "refused"; attachmentPresent: boolean; recipientPartyId?: string | null; recipientVersion?: number };
  latestAcknowledgement?: { recipientPartyId?: string | null; recipientVersion?: number; observation?: string | null; refused?: boolean; refusalReason?: string | null; witnesses?: readonly string[] };
};
export function evaluateYardExitProof({ release, exitRun, recipientSignature, latestAcknowledgement }: YardExitProofInput): { satisfied: boolean; status: YardExitProofStatus } {
  const result = (status: YardExitProofStatus) => ({ satisfied: status === "satisfied", status });
  if (!exitRun) return result("missing_exit");
  if (exitRun.status !== "completed" && exitRun.status !== "completed_with_divergence") return result("not_final");
  if (!(exitRun.startedAt.getTime() >= release.createdAt.getTime())) return result("not_bound_to_release");
  if (!recipientSignature || !(recipientSignature.status === "refused" || (recipientSignature.status === "signed" && recipientSignature.attachmentPresent))) return result("recipient_signature_pending");
  const signatureIsCurrent = recipientSignature.recipientVersion === release.recipientVersion && recipientSignature.recipientPartyId === release.recipientPartyId;
  if (!release.recipientPartyId || !signatureIsCurrent) return result("signature_recipient_changed");
  if (!latestAcknowledgement) return result("acknowledgement_pending");
  if (!(latestAcknowledgement.recipientPartyId === release.recipientPartyId)) return result("recipient_mismatch");
  const acknowledgementIsCurrent = latestAcknowledgement.recipientVersion === release.recipientVersion;
  if (!acknowledgementIsCurrent) return result("acknowledgement_recipient_changed");
  const witnesses = (latestAcknowledgement.witnesses ?? []).map((witness) => witness.trim()).filter(Boolean);
  if ((recipientSignature.status === "refused") !== (latestAcknowledgement.refused === true) || (recipientSignature.status === "refused" && (!latestAcknowledgement.refusalReason?.trim() || witnesses.length !== 2 || !(new Set(witnesses).size === 2)))) return result("refusal_incomplete");
  if (exitRun.status === "completed_with_divergence" && !latestAcknowledgement.observation?.trim()) return result("observation_missing");
  return result("satisfied");
}
