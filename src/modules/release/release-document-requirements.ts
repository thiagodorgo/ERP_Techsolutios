import type { CustodyDocumentType } from "../attachments/attachment.types.js";
import { JUDICIAL_RELEASE_REQUIREMENT } from "../jurisdiction/jurisdiction.defaults.js";

export const YARD_EXIT_INSPECTION_REQUIREMENT = "YARD_EXIT_INSPECTION";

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
