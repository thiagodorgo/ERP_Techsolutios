import { maskDocument, maskName } from "../party.dto.js";
import type { ExternalLookupOwnerSuggestion } from "./external-lookup.types.js";

export type ExternalOwnerIdentity = {
  readonly documentType?: string | null;
  readonly documentKey?: string | null;
  readonly documentCountry?: string | null;
};

export type OwnerIdentityComparison = "MATCH" | "MISMATCH" | "UNCONFIRMED";

// t1-14 (E-M08-10-achados-do-designer): contato externo só entra na pessoa quando a identidade é
// comprovadamente a MESMA. Documento ausente/NONE não comprova (UNCONFIRMED); tipo, chave normalizada
// ou país divergentes são MISMATCH. Concessões de identidade não se presumem — falha fechada.
export function compareOwnerIdentity(existing: ExternalOwnerIdentity | undefined, external: ExternalOwnerIdentity): OwnerIdentityComparison {
  if (!existing) return "UNCONFIRMED";
  const existingType = existing.documentType ?? "NONE";
  const externalType = external.documentType ?? "NONE";
  if (existingType === "NONE" || externalType === "NONE") return "UNCONFIRMED";
  const existingKey = normalizeDocumentKey(existingType, existing.documentKey);
  const externalKey = normalizeDocumentKey(externalType, external.documentKey);
  if (!existingKey || !externalKey) return "UNCONFIRMED";
  if (existingType !== externalType) return "MISMATCH";
  if (existingKey !== externalKey) return "MISMATCH";
  const existingCountry = normalizeCountry(existing.documentCountry);
  const externalCountry = normalizeCountry(external.documentCountry);
  if (externalType === "FOREIGN") {
    if (!existingCountry || !externalCountry) return "UNCONFIRMED";
    return existingCountry === externalCountry ? "MATCH" : "MISMATCH";
  }
  if (existingCountry && externalCountry && existingCountry !== externalCountry) return "MISMATCH";
  return "MATCH";
}

// A sugestão carrega SOMENTE dado mascarado — nunca PII bruta nem opaqueResult.
export function buildOwnerSuggestion(
  partyId: string,
  comparison: Exclude<OwnerIdentityComparison, "MATCH">,
  external: ExternalOwnerIdentity & { readonly displayName: string; readonly documentType: "CPF" | "CNPJ" | "FOREIGN" | "NONE" },
): ExternalLookupOwnerSuggestion {
  return {
    partyId,
    reason: comparison === "MISMATCH" ? "IDENTITY_MISMATCH" : "IDENTITY_UNCONFIRMED",
    externalDocumentType: external.documentType,
    externalDocumentMasked: maskDocument(external.documentKey ?? undefined),
    externalDisplayNameMasked: maskName(external.displayName),
  };
}

function normalizeDocumentKey(documentType: string, documentKey: string | null | undefined): string | null {
  const value = documentKey?.trim();
  if (!value) return null;
  if (documentType === "CPF" || documentType === "CNPJ") {
    const digits = value.replace(/\D/g, "");
    return digits.length > 0 ? digits : null;
  }
  return value.toUpperCase();
}

function normalizeCountry(documentCountry: string | null | undefined): string | null {
  const value = documentCountry?.trim().toUpperCase();
  return value ? value : null;
}

// Novas pessoas precisam de documento e telefone ou e-mail válido.
export function hasNewOwnerRequirements(owner: { documentType: string; documentKey?: string; phone?: string; email?: string }): boolean {
  return owner.documentType !== "NONE" && Boolean(owner.documentKey?.trim()) && Boolean(owner.phone?.trim() || (owner.email && /^\S+@\S+\.\S+$/.test(owner.email.trim())));
}
