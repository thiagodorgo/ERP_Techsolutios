import type { AuthorityCredentialItem, AuthorityUnitOption, AuthorityUnitYard, CreateAuthorityCredentialInput, PhotoToggleOutcome } from "./authority-credentials.types";

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function text(value: unknown): string { return typeof value === "string" ? value : ""; }
function nullableText(value: unknown): string | null { return typeof value === "string" && value ? value : null; }

function toUnitYard(value: unknown): AuthorityUnitYard | null {
  const yard = record(value);
  return yard && text(yard.name) ? { name: text(yard.name), active: yard.active === true } : null;
}

export function unitYardLabel(item: AuthorityCredentialItem): string {
  if (!item.authorityUnitYard) return "Sem pátio";
  return item.authorityUnitYard.active ? item.authorityUnitYard.name : `Desativado: ${item.authorityUnitYard.name}`;
}

export function toAuthorityCredentialItem(value: unknown): AuthorityCredentialItem {
  const item = record(value);
  const status = item?.status;
  if (!item || !text(item.id) || !text(item.authorityName) || !text(item.username) || (status !== "ACTIVE" && status !== "SUSPENDED" && status !== "REVOKED")) {
    throw new Error("O servidor devolveu uma credencial inválida.");
  }
  return {
    id: text(item.id), authorityName: text(item.authorityName), username: text(item.username),
    agentName: nullableText(item.agentName), registrationNumber: nullableText(item.registrationNumber),
    functionalCard: nullableText(item.functionalCard), authorityUnitId: nullableText(item.authorityUnitId),
    authorityUnitName: nullableText(item.authorityUnitName), authorityUnitYard: toUnitYard(item.authorityUnitYard), status, canUploadPhotos: item.canUploadPhotos === true,
    createdAt: text(item.createdAt), updatedAt: text(item.updatedAt),
  };
}

export function toAuthorityCredentialList(value: unknown): AuthorityCredentialItem[] {
  const envelope = record(value);
  const data = Array.isArray(envelope?.data) ? envelope.data : [];
  return data.map(toAuthorityCredentialItem);
}

export function toAuthorityUnitList(value: unknown): AuthorityUnitOption[] {
  const envelope = record(value);
  const dataEnvelope = record(envelope?.data);
  const data = Array.isArray(envelope?.data) ? envelope.data : Array.isArray(dataEnvelope?.items) ? dataEnvelope.items : [];
  return data.flatMap((raw) => {
    const unit = record(raw);
    if (!unit || !text(unit.id) || !text(unit.name)) return [];
    return [{ id: text(unit.id), name: text(unit.name), defaultYardId: nullableText(unit.defaultYardId), isActive: unit.isActive !== false }];
  });
}

export function toCreateBody(input: CreateAuthorityCredentialInput): Record<string, unknown> {
  return {
    authority_name: input.authorityName, username: input.username,
    ...(input.password ? { password: input.password } : {}),
    ...(input.agentName ? { agent_name: input.agentName } : {}),
    ...(input.registrationNumber ? { registration_number: input.registrationNumber } : {}),
    ...(input.functionalCard ? { functional_card: input.functionalCard } : {}),
    authority_unit_id: input.authorityUnitId,
    can_upload_photos: input.canUploadPhotos,
  };
}

export function nextPhotoState(current: boolean, outcome: PhotoToggleOutcome): boolean {
  return outcome.ok ? outcome.credential.canUploadPhotos : current;
}
