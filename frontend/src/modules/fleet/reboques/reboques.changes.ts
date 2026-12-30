import type { ReboqueCreatePayload, ReboqueItem, ReboqueUpdatePayload } from "./reboques.types";

export function reboqueChanges(next: ReboqueCreatePayload, original: ReboqueItem, initialAuthorizedUntil: string): ReboqueUpdatePayload {
  const authorizationChanged = next.authorizedUntil !== initialAuthorizedUntil;
  const nextSupplierId = next.supplierId || null;
  const nextYardId = next.yardId || null;
  const text = (key: "brand" | "model" | "trailerPlate") => {
    const value = next[key]?.trim() || null;
    return value !== (original[key] ?? null) ? { [key]: value } : {};
  };
  return {
    ...text("brand"),
    ...text("model"),
    ...text("trailerPlate"),
    ...(next.plate !== original.plate ? { plate: next.plate } : {}),
    ...(next.kind !== original.kind ? { kind: next.kind } : {}),
    ...(next.isActive !== original.isActive ? { isActive: next.isActive } : {}),
    ...(nextSupplierId !== (original.supplierId ?? null) ? { supplierId: nextSupplierId } : {}),
    ...(nextYardId !== (original.yardId ?? null) && nextYardId !== null ? { yardId: nextYardId } : {}),
    ...(next.transporterPartyId !== undefined && (next.transporterPartyId || null) !== (original.transporterPartyId ?? null)
      ? { transporterPartyId: next.transporterPartyId || null }
      : {}),
    ...(authorizationChanged ? { authorizedUntil: next.authorizedUntil ? next.authorizedUntil : null, expectedAuthorizedUntil: initialAuthorizedUntil || null } : {}),
  };
}
