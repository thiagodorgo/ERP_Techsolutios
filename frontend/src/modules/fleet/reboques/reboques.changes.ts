import type { ReboqueCreatePayload, ReboqueItem, ReboqueUpdatePayload } from "./reboques.types";

export function reboqueChanges(next: ReboqueCreatePayload, original: ReboqueItem, initialAuthorizedUntil: string): ReboqueUpdatePayload {
  const authorizationChanged = next.authorizedUntil !== initialAuthorizedUntil;
  const nextSupplierId = next.supplierId || null;
  const nextYardId = next.yardId || null;
  return {
    ...(next.plate !== original.plate ? { plate: next.plate } : {}),
    ...(next.kind !== original.kind ? { kind: next.kind } : {}),
    ...(next.isActive !== original.isActive ? { isActive: next.isActive } : {}),
    ...(nextSupplierId !== (original.supplierId ?? null) ? { supplierId: nextSupplierId } : {}),
    ...(nextYardId !== (original.yardId ?? null) && nextYardId !== null ? { yardId: nextYardId } : {}),
    ...(authorizationChanged ? { authorizedUntil: next.authorizedUntil ? next.authorizedUntil : null, expectedAuthorizedUntil: initialAuthorizedUntil || null } : {}),
  };
}
