import type { Permission, Role } from "../core-saas/permissions/catalog.js";

export type PartyActor = { readonly tenantId: string; readonly userId: string; readonly roles: readonly Role[]; readonly permissions: readonly Permission[] };
export type PartyDocument = { readonly id: string; readonly type: string; readonly value: string; readonly issuer?: string; readonly source: string; readonly validFrom?: Date; readonly validTo?: Date };
export type PartyContact = { readonly id: string; readonly kind: "ADDRESS" | "PHONE" | "EMAIL"; readonly source: string; readonly street?: string; readonly number?: string; readonly complement?: string; readonly neighborhood?: string; readonly city?: string; readonly state?: string; readonly postalCode?: string; readonly ibgeCode?: string; readonly phone?: string; readonly email?: string; readonly validFrom: Date; readonly validTo?: Date; readonly isCurrent: boolean };
export type Party = { readonly id: string; readonly tenantId: string; readonly kind: "PERSON" | "COMPANY"; readonly displayName: string; readonly tradeName?: string; readonly documentType: "CPF" | "CNPJ" | "FOREIGN" | "NONE"; readonly documentKey?: string; readonly documentCountry?: string; readonly identityConfidence: "CONFIRMED" | "PROVISIONAL" | "MERGED"; readonly canonicalPartyId?: string; readonly isActive: boolean; readonly notes?: string; readonly documents: readonly PartyDocument[]; readonly contacts: readonly PartyContact[]; readonly kinds: readonly string[]; readonly createdBy?: string; readonly updatedBy?: string; readonly createdAt: Date; readonly updatedAt: Date };
export type CreatePartyInput = Omit<Party, "id" | "documents" | "contacts" | "kinds" | "createdAt" | "updatedAt" | "canonicalPartyId"> & { readonly documents: readonly Omit<PartyDocument, "id">[]; readonly contacts: readonly Omit<PartyContact, "id" | "validFrom" | "validTo" | "isCurrent">[]; readonly kinds: readonly string[] };
export type UpdatePartyInput = { readonly tenantId: string; readonly partyId: string; readonly displayName?: string; readonly tradeName?: string; readonly isActive?: boolean; readonly notes?: string; readonly documents?: readonly Omit<PartyDocument, "id" | "validFrom" | "validTo">[]; readonly contacts?: readonly Omit<PartyContact, "id" | "validFrom" | "validTo" | "isCurrent">[]; readonly kinds?: readonly string[]; readonly updatedBy: string };
export type ListPartiesInput = { readonly tenantId: string; readonly documentKey?: string; readonly search?: string; readonly kind?: string };
export type LegalPartyTarget =
  | { readonly type: "ORGANIZATION" }
  | { readonly type: "BRANCH" | "YARD"; readonly id: string };
export type PartyRegistryFilter = "all" | "active" | "inactive" | "no_document" | "no_address" | "with_process";
export type PartyRegistryInput = { readonly tenantId: string; readonly search?: string; readonly kind?: string; readonly createdIn?: { readonly gte: Date; readonly lt: Date }; readonly filter: PartyRegistryFilter; readonly page: number; readonly pageSize: number };
export type PartyRegistryRow = { readonly party: Party; readonly processCount: number; readonly activeProcessCount: number };
export type PartyRegistryResult = { readonly rows: readonly PartyRegistryRow[]; readonly total: number; readonly page: number; readonly pageSize: number; readonly summary: { readonly active: number; readonly noDocument: number; readonly noAddress: number; readonly withProcess: number }; readonly byKind: Readonly<Record<string, number>>; readonly registrationsByMonth: readonly { readonly month: string; readonly total: number }[] };
export type PartyRegistrySearchInput = { readonly tenantId: string; readonly search: string; readonly page: number; readonly pageSize: number };
export type PartyRegistrySearchResult = { readonly rows: readonly PartyRegistryRow[]; readonly total: number; readonly page: number; readonly pageSize: number };
export type PartyRegistryPreference = { readonly kind?: string; readonly filter?: PartyRegistryFilter; readonly pageSize?: number };
export type PartyMutationAccess = Pick<PartyDataAccess, "actorId" | "fieldClass" | "purpose">;

export type PartyDataAccess = { readonly id: string; readonly tenantId: string; readonly partyId: string; readonly actorId: string; readonly fieldClass: string; readonly purpose: string; readonly accessedAt: Date; readonly legalBasis: "LEGAL_OBLIGATION" | "REGULAR_EXERCISE_OF_RIGHTS"; readonly retentionUntil: Date };

export class PartyError extends Error {
  constructor(readonly statusCode: number, readonly code: string, readonly reason: string, message: string) { super(message); this.name = "PartyError"; }
}

export class PartyAccessLogError extends PartyError {
  constructor(override readonly cause: unknown) {
    super(500, "PARTY_ACCESS_LOG_FAILED", "personal_access_not_recorded", "Não foi possível registrar a abertura de dados pessoais.");
    this.name = "PartyAccessLogError";
  }
}

// D-DONO-1912: a trilha existente cumpre obrigacao legal; nenhum valor vem do cliente.
export function partyAccessRetention(accessedAt: Date) {
  const retentionUntil = new Date(accessedAt);
  const month = retentionUntil.getUTCMonth();
  retentionUntil.setUTCFullYear(retentionUntil.getUTCFullYear() + 5);
  if (retentionUntil.getUTCMonth() !== month) retentionUntil.setUTCDate(0);
  return { legalBasis: "LEGAL_OBLIGATION" as const, retentionUntil };
}
