// B-LEG-M08-04 — tipos da fila de sugestões, da fusão e da desfusão de pessoas.
import type { Party, PartyContact } from "../party.types.js";
import type { ProcessPartyRoleKind } from "../process-party.types.js";

// B-LEG-M08-06 (§3.2) — o vocabulário de papéis tem UMA fonte só: ../process-party.types.ts (igual ao
// CHECK process_party_roles_role_chk do banco). Re-export para não mudar nenhum importador deste módulo.
export { PROCESS_PARTY_ROLES, type ProcessPartyRoleKind } from "../process-party.types.js";

// O retrato do que a fusão mudou. Só ids e estado de controle da linha — NUNCA nome, documento ou
// contato: é o bastante para a desfusão devolver exatamente o que existia.
export type PartyMergeSnapshot = {
  readonly version: 1;
  readonly merged: {
    readonly identityConfidence: "CONFIRMED" | "PROVISIONAL";
    readonly updatedAt: string;
    readonly updatedBy: string | null;
  };
  readonly movedRoleIds: readonly string[];
};

export type PartyUnmergeSnapshot = {
  readonly version: 1;
  readonly mergeEventId: string;
  readonly merged: { readonly identityConfidence: "MERGED"; readonly canonicalPartyId: string };
  readonly restoredRoleIds: readonly string[];
};

export type PartyMergeEventRecord = {
  readonly id: string;
  readonly tenantId: string;
  readonly action: "MERGE" | "UNMERGE";
  readonly targetPartyId: string;
  readonly mergedPartyId: string;
  readonly reason: string;
  readonly actorId?: string;
  readonly movedRoleIds: readonly string[];
  readonly createdAt: Date;
};

export type MergePartiesInput = {
  readonly tenantId: string;
  readonly targetPartyId: string;
  readonly mergedPartyId: string;
  readonly reason: string;
  readonly actorId: string;
};

export type UnmergePartyInput = {
  readonly tenantId: string;
  readonly mergedPartyId: string;
  readonly reason: string;
  readonly actorId: string;
};

export type ListMergeEventsInput = { readonly tenantId: string; readonly partyId?: string; readonly limit: number };

// A fusão ainda vigente (MERGE sem desfusão depois), para a lista "fundidas recentemente" com desfazer.
export type ActiveMerge = { readonly event: PartyMergeEventRecord; readonly target?: Party; readonly merged?: Party };

export type EntryIdentityInput = {
  readonly kind: "PERSON" | "COMPANY";
  readonly displayName: string;
  readonly documentType: string;
  readonly documentKey?: string;
  readonly contacts: readonly Omit<PartyContact, "id" | "validFrom" | "validTo" | "isCurrent">[];
};

export type AttachEntryRoleInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly role: ProcessPartyRoleKind;
  readonly snapshot: Readonly<Record<string, unknown>>;
  readonly source: string;
  readonly actorId: string;
  readonly identity: EntryIdentityInput;
};

export type EntryRoleRecord = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly partyId: string;
  readonly role: ProcessPartyRoleKind;
  readonly snapshot: Readonly<Record<string, unknown>>;
  readonly source: string;
};

export type AttachEntryRoleResult = { readonly party: Party; readonly role: EntryRoleRecord; readonly partyCreated: boolean };

export interface PartyMergeRepository {
  // Pessoas NÃO fundidas da organização cujo nome normalizado aparece mais de uma vez (pré-filtro da fila).
  duplicateCandidates(tenantId: string, limit: number): Promise<readonly Party[]>;
  // Pessoas NÃO fundidas da organização com o mesmo nome normalizado (aviso "pode ser a mesma pessoa").
  sameName(tenantId: string, nameKey: string, limit: number): Promise<readonly Party[]>;
  merge(input: MergePartiesInput): Promise<PartyMergeEventRecord>;
  unmerge(input: UnmergePartyInput): Promise<PartyMergeEventRecord>;
  activeMerges(input: ListMergeEventsInput): Promise<readonly ActiveMerge[]>;
  attachEntryRole(input: AttachEntryRoleInput): Promise<AttachEntryRoleResult>;
}
