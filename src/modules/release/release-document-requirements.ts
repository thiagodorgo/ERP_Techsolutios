import type { CustodyDocumentType } from "../attachments/attachment.types.js";
import { JUDICIAL_RELEASE_REQUIREMENT } from "../jurisdiction/jurisdiction.defaults.js";

import type { YardExitProofStatus } from "../checklists/yard-exit-proof.js";
import { ReleaseError } from "./release.types.js";

export const YARD_EXIT_INSPECTION_REQUIREMENT = "YARD_EXIT_INSPECTION";

const YARD_EXIT_GATE_REASONS: Record<Exclude<YardExitProofStatus, "satisfied">, { readonly reason: string; readonly message: string }> = {
  missing_exit: { reason: "yard_exit_inspection_pending", message: "The current yard exit inspection must be completed before release." },
  not_final: { reason: "yard_exit_inspection_pending", message: "The current yard exit inspection must be completed before release." },
  not_bound_to_release: { reason: "yard_exit_not_bound_to_release", message: "The yard exit inspection must be performed inside this release." },
  recipient_signature_pending: { reason: "yard_exit_recipient_signature_pending", message: "The release recipient must sign (or refuse with reason and two witnesses) the yard exit inspection." },
  signature_recipient_changed: { reason: "yard_exit_signature_recipient_changed", message: "The release recipient changed after the signature; collect the signature again." },
  acknowledgement_pending: { reason: "yard_exit_acknowledgement_pending", message: "The release recipient must acknowledge the yard exit inspection." },
  recipient_mismatch: { reason: "yard_exit_acknowledgement_pending", message: "Yard exit differences require the current recipient acknowledgement and observation." },
  observation_missing: { reason: "yard_exit_acknowledgement_pending", message: "Yard exit differences require the current recipient acknowledgement and observation." },
  acknowledgement_recipient_changed: { reason: "yard_exit_acknowledgement_recipient_changed", message: "The release recipient changed after the acknowledgement; acknowledge again." },
  refusal_incomplete: { reason: "yard_exit_refusal_incomplete", message: "Yard exit refusal requires a reason and two distinct witnesses." },
};

export function yardExitReleaseError(status: Exclude<YardExitProofStatus, "satisfied">): ReleaseError {
  const { reason, message } = YARD_EXIT_GATE_REASONS[status];
  return new ReleaseError(409, "RELEASE_GUARD_FAILED", reason, message);
}

export type CustodyDocumentRequirementRule =
  | { readonly mode: "satisfies"; readonly requirementCode: string }
  | { readonly mode: "evidence"; readonly requirementCode: string }
  | { readonly mode: "none" };

const DOCUMENT_REQUIREMENT_RULES: Readonly<Record<CustodyDocumentType, CustodyDocumentRequirementRule>> = {
  crlv: { mode: "satisfies", requirementCode: "OWNERSHIP_PROOF" },
  oficio: { mode: "satisfies", requirementCode: "AUTHORITY_RELEASE" },
  mandado: { mode: "satisfies", requirementCode: JUDICIAL_RELEASE_REQUIREMENT.code },
  procuracao: { mode: "evidence", requirementCode: "OWNER_ID" },
  trv: { mode: "none" },
};

export function custodyDocumentRequirementRule(documentType: CustodyDocumentType): CustodyDocumentRequirementRule {
  return DOCUMENT_REQUIREMENT_RULES[documentType];
}

export function isAutomaticallyManagedReleaseRequirement(code: string): boolean {
  return code === YARD_EXIT_INSPECTION_REQUIREMENT || Object.values(DOCUMENT_REQUIREMENT_RULES).some(
    (rule) => rule.mode === "satisfies" && rule.requirementCode === code,
  );
}
