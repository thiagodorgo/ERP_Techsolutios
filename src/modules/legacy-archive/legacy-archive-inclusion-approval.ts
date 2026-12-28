export interface LegacyArchiveInclusionApprovalFacts {
  readonly mode: "include_in_yard" | "closed_record";
  readonly requesterUserId: string;
  readonly approverUserId: string;
  // Distinct active administrators of the whole organization, before filtering by yard scope.
  readonly activeOrganizationAdminIds: ReadonlySet<string>;
  readonly requesterEligible: boolean;
  readonly approverInScope: boolean;
  readonly reason: string;
  readonly approvalWithinDeadline: boolean;
  readonly approvalIntegrityVerified: boolean;
  readonly approvalUnused: boolean;
  readonly photoInspectionRequiredBeforeCustody: boolean;
  readonly auditTrailRequired: boolean;
}

/**
 * Evaluates server-validated facts for the inclusion workflow. The caller must
 * revalidate them for the act and enforce audit, reception and the photo
 * inspection gate before custody.
 */
export function canAuthorizeLegacyArchiveInclusionApproval(facts: LegacyArchiveInclusionApprovalFacts): boolean {
  if (
    facts.mode !== "include_in_yard" ||
    !facts.requesterEligible ||
    !facts.approverInScope ||
    !facts.activeOrganizationAdminIds.has(facts.approverUserId) ||
    facts.reason.trim().length === 0 ||
    !facts.approvalWithinDeadline ||
    !facts.approvalIntegrityVerified ||
    !facts.approvalUnused ||
    !facts.photoInspectionRequiredBeforeCustody ||
    !facts.auditTrailRequired
  ) {
    return false;
  }

  return facts.approverUserId !== facts.requesterUserId || facts.activeOrganizationAdminIds.size === 1;
}
