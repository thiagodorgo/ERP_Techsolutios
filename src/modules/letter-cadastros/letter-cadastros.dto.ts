import type { OfficialAuctioneer, OfficialAuthoritySeal, OfficialSignatory } from "./letter-cadastros.types.js";

export function toAuctioneerDto(value: OfficialAuctioneer, canEdit: boolean) { return { id: value.id, branchId: value.branchId, name: value.name, registrationNumber: value.registrationNumber, canEdit, ...(canEdit ? { email: value.email } : {}), status: value.status }; }
export function toSignatoryDto(value: OfficialSignatory, canReadPersonal: boolean) {
  return { id: value.id, branchId: value.branchId, authorityUnitId: value.authorityUnitId, role: value.signatoryRole, documentType: value.documentType,
    ...(canReadPersonal ? { fullName: value.fullName, functionalCard: value.functionalCard } : {}), position: value.position,
    registrationNumber: value.registrationNumber, attachmentId: value.attachmentId, status: value.status,
    validFrom: value.validFrom.toISOString(), validUntil: value.validUntil.toISOString() };
}
export function toSealDto(value: OfficialAuthoritySeal) { return { id: value.id, branchId: value.branchId, authorityUnitId: value.authorityUnitId, roleTitle: value.roleTitle ?? null, attachmentId: value.attachmentId, status: value.status, authorizedFrom: value.authorizedFrom.toISOString(), authorizedUntil: value.authorizedUntil?.toISOString() ?? null }; }
