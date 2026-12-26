import { formatPhoneBr } from "../../../lib/mascaras-br";
import type { AuthorityCredentialAccessStatus, AuthorityCredentialItem, AuthorityUnitYard, CreateAuthorityCredentialInput, PhotoToggleOutcome } from "./authority-credentials.types";

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function text(value: unknown): string { return typeof value === "string" ? value : ""; }
function nullableText(value: unknown): string | null { return typeof value === "string" && value ? value : null; }

function isAccessStatus(value: unknown): value is AuthorityCredentialAccessStatus {
  return value === "AWAITING_SEND" || value === "LINK_SENT" || value === "PASSWORD_SET";
}

function toUnitYard(value: unknown): AuthorityUnitYard | null {
  const yard = record(value);
  return yard && text(yard.name) ? { name: text(yard.name), active: yard.active === true } : null;
}

export function unitYardLabel(item: AuthorityCredentialItem): string {
  if (!item.authorityUnitYard) return "Sem pátio";
  return item.authorityUnitYard.active ? item.authorityUnitYard.name : `Desativado: ${item.authorityUnitYard.name}`;
}

/** O servidor guarda o telefone com o código do país; a tela mostra como se escreve aqui. */
export function agentPhoneLabel(phone: string | null): string {
  return phone ? formatPhoneBr(phone.replace(/^\+55/, "")) : "—";
}

export function toAuthorityCredentialItem(value: unknown): AuthorityCredentialItem {
  const item = record(value);
  const status = item?.status;
  if (!item || !text(item.id) || !text(item.authorityName) || !text(item.username) || (status !== "ACTIVE" && status !== "SUSPENDED" && status !== "REVOKED") || !isAccessStatus(item.accessStatus)) {
    throw new Error("O servidor devolveu uma credencial inválida.");
  }
  return {
    id: text(item.id), authorityName: text(item.authorityName), username: text(item.username),
    agentName: nullableText(item.agentName), registrationNumber: nullableText(item.registrationNumber),
    functionalCard: nullableText(item.functionalCard), authorityUnitId: nullableText(item.authorityUnitId),
    authorityUnitName: nullableText(item.authorityUnitName), authorityUnitYard: toUnitYard(item.authorityUnitYard), status, canUploadPhotos: item.canUploadPhotos === true,
    agentPhone: nullableText(item.agentPhone), agentEmail: nullableText(item.agentEmail),
    accessStatus: item.accessStatus, accessLinkExpiresAt: nullableText(item.accessLinkExpiresAt),
    createdAt: text(item.createdAt), updatedAt: text(item.updatedAt),
  };
}

export function toAuthorityCredentialList(value: unknown): AuthorityCredentialItem[] {
  const envelope = record(value);
  const data = Array.isArray(envelope?.data) ? envelope.data : [];
  return data.map(toAuthorityCredentialItem);
}

export function toCreateBody(input: CreateAuthorityCredentialInput): Record<string, unknown> {
  return {
    authority_name: input.authorityName, authority_unit_name: input.authorityUnitName, yard_id: input.yardId,
    agent_phone: input.agentPhone, agent_email: input.agentEmail, username: input.username,
    ...(input.agentName ? { agent_name: input.agentName } : {}),
    ...(input.registrationNumber ? { registration_number: input.registrationNumber } : {}),
    ...(input.functionalCard ? { functional_card: input.functionalCard } : {}),
    can_upload_photos: input.canUploadPhotos,
  };
}

export function nextPhotoState(current: boolean, outcome: PhotoToggleOutcome): boolean {
  return outcome.ok ? outcome.credential.canUploadPhotos : current;
}
