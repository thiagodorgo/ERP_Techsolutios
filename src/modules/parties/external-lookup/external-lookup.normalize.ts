import { isValidCnpj, isValidCpf } from "../party.validators.js";
import type { PartyRoleSnapshot, SnapshotContact } from "../process-party.types.js";
import type { ExternalOwner } from "./external-lookup.types.js";

const text = (value: string | undefined) => value?.trim() || undefined;
export function normalizeExternalOwner(owner: ExternalOwner): ExternalOwner | undefined {
  const displayName = text(owner.displayName);
  if (!displayName) return undefined;
  let documentType = owner.documentType;
  // §3.1: CPF/CNPJ só dígitos (e dígito verificador válido); FOREIGN com trim + maiúsculas e país obrigatório.
  let documentKey = documentType === "FOREIGN" ? text(owner.documentKey)?.toUpperCase() : text(owner.documentKey)?.replace(/\D/g, "") || undefined;
  let documentCountry = text(owner.documentCountry)?.toUpperCase();
  if (documentType === "CPF" && (!documentKey || !isValidCpf(documentKey))) { documentType = "NONE"; documentKey = undefined; }
  if (documentType === "CNPJ" && (!documentKey || !isValidCnpj(documentKey))) { documentType = "NONE"; documentKey = undefined; }
  if (documentType === "FOREIGN" && (!documentKey || !documentCountry)) { documentType = "NONE"; documentKey = undefined; documentCountry = undefined; }
  if (documentType !== "FOREIGN") documentCountry = undefined;
  if (documentType === "NONE") documentKey = undefined;
  const street = text(owner.address?.street), city = text(owner.address?.city), state = text(owner.address?.state)?.toUpperCase();
  const address = street && city && state && /^[A-Z]{2}$/.test(state) ? {
    street, city, state, number: text(owner.address?.number), complement: text(owner.address?.complement), neighborhood: text(owner.address?.neighborhood),
    postalCode: /^\d{8}$/.test(owner.address?.postalCode?.replace(/\D/g, "") ?? "") ? owner.address!.postalCode!.replace(/\D/g, "") : undefined,
    ibgeCode: text(owner.address?.ibgeCode),
  } : undefined;
  return { displayName, documentType, documentKey, documentCountry, address, phone: text(owner.phone), email: text(owner.email) };
}

export function buildOwnerSnapshot(owner: ExternalOwner, recordedAt: Date): PartyRoleSnapshot {
  const contacts: SnapshotContact[] = [];
  if (owner.address) contacts.push({ kind: "ADDRESS", source: "external_lookup", ...owner.address });
  if (owner.phone) contacts.push({ kind: "PHONE", source: "external_lookup", phone: owner.phone });
  if (owner.email) contacts.push({ kind: "EMAIL", source: "external_lookup", email: owner.email });
  return { displayName: owner.displayName, documentType: owner.documentType, documentKey: owner.documentKey, documentCountry: owner.documentCountry, documents: [], contacts, recordedAt: recordedAt.toISOString() };
}
