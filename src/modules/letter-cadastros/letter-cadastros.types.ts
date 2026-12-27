export type LetterActor = { readonly tenantId: string; readonly userId: string; readonly roles?: readonly string[] };
export type AuctioneerStatus = "ACTIVE" | "INACTIVE";
export type SignatoryRole = "AUTHORITY" | "REPRESENTATIVE";
export type SignatoryStatus = "ACTIVE" | "EXPIRED" | "REVOKED";
export type SealStatus = "ACTIVE" | "REVOKED";

export type OfficialAuctioneer = {
  readonly id: string; readonly tenantId: string; readonly branchId: string | null;
  readonly name: string; readonly registrationNumber: string | null; readonly email: string | null; readonly status: AuctioneerStatus;
  readonly createdAt: Date; readonly updatedAt: Date;
};
export type OfficialSignatory = {
  readonly id: string; readonly tenantId: string; readonly branchId: string; readonly authorityUnitId: string | null;
  readonly signatoryRole: SignatoryRole; readonly documentType: "NOTIFICATION_LETTER";
  readonly fullName: string; readonly position: string; readonly registrationNumber: string | null;
  readonly functionalCard: string | null; readonly attachmentId: string | null; readonly status: SignatoryStatus;
  readonly validFrom: Date; readonly validUntil: Date; readonly createdAt: Date; readonly updatedAt: Date;
};
export type OfficialAuthoritySeal = {
  readonly id: string; readonly tenantId: string; readonly branchId: string; readonly authorityUnitId: string;
  readonly roleTitle?: string | null; readonly attachmentId: string | null; readonly status: SealStatus; readonly authorizedFrom: Date;
  readonly authorizedUntil: Date | null; readonly createdAt: Date; readonly updatedAt: Date;
};
export type IssuerContext = { readonly branchId: string; readonly authorityUnitId: string | null };
export type ValidSignatory = { readonly id: string; readonly fullName: string; readonly position: string; readonly registrationNumber: string | null; readonly functionalCard: string | null; readonly attachmentId: string };

export class LetterCadastrosError extends Error {
  constructor(readonly statusCode: number, readonly code: string, readonly reason: string, message: string) {
    super(message); this.name = "LetterCadastrosError";
  }
}
