// B-LEG-M08-03 — pessoas do processo: o papel liga a pessoa à entrada e o retrato (snapshot) guarda, imutável,
// o que foi escrito naquela entrada. DRIVER (quem dirigia na remoção) e RECIPIENT (quem retirou, confirmado pela
// liberação) são papéis distintos (decisão do dono, recomendação aprovada em 01/12).
// B-LEG-M08-06 (§3.2) — vocabulário ÚNICO de papéis, igual ao CHECK process_party_roles_role_chk da
// migração 20261202010000 (9 valores). Antes esta lista tinha 5 e a do módulo de fusão tinha 9: o banco
// aceitava REPAIR_SHOP_CONTACT/TRANSPORTER, mas nenhuma rota conseguia registrá-los. Uma fonte só.
export const PROCESS_PARTY_ROLES = [
  "OWNER",
  "BUYER",
  "DRIVER",
  "ATTORNEY",
  "PAYER",
  "RECIPIENT",
  "REPAIR_SHOP_CONTACT",
  "TRANSPORTER",
  "AUCTION_WINNER",
] as const;
export type ProcessPartyRoleKind = (typeof PROCESS_PARTY_ROLES)[number];

// O que a rota POST /impound-processes/:processId/parties pode registrar. RECIPIENT nasce pela liberação
// (ProcessPartyService.registerRecipient) e AUCTION_WINNER pelo leilão — ficam FORA do cadastro manual.
export const REGISTERABLE_PROCESS_PARTY_ROLES = [
  "OWNER",
  "BUYER",
  "DRIVER",
  "ATTORNEY",
  "PAYER",
  "REPAIR_SHOP_CONTACT",
  "TRANSPORTER",
] as const;
export type RegisterableProcessPartyRoleKind = (typeof REGISTERABLE_PROCESS_PARTY_ROLES)[number];

export type SnapshotContact = {
  readonly kind: "ADDRESS" | "PHONE" | "EMAIL";
  readonly source: string;
  readonly street?: string;
  readonly number?: string;
  readonly complement?: string;
  readonly neighborhood?: string;
  readonly city?: string;
  readonly state?: string;
  readonly postalCode?: string;
  readonly ibgeCode?: string;
  readonly phone?: string;
  readonly email?: string;
};

export type SnapshotDocument = { readonly type: string; readonly value: string; readonly issuer?: string; readonly source: string };

// Retrato tipado e versionado: nunca editado; correção cria contato novo na pessoa ou encerra o papel e registra outro.
export type PartyRoleSnapshot = {
  readonly displayName: string;
  readonly tradeName?: string;
  readonly documentType: "CPF" | "CNPJ" | "FOREIGN" | "NONE";
  readonly documentKey?: string;
  readonly documentCountry?: string;
  readonly documents: readonly SnapshotDocument[];
  readonly contacts: readonly SnapshotContact[];
  readonly procuracaoReference?: string;
  readonly authorization?: string;
  readonly recordedAt: string;
};

export type ProcessPartyRole = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly partyId: string;
  readonly role: string;
  readonly snapshot: PartyRoleSnapshot;
  readonly source: string;
  readonly effectiveAt: Date;
  readonly endedAt?: Date;
  readonly createdBy?: string;
  readonly createdAt: Date;
};

export type RegisterProcessPartyRoleInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly partyId: string;
  readonly role: string;
  readonly snapshot: PartyRoleSnapshot;
  readonly source: string;
  readonly actorId?: string;
};
