import { maskDocument, maskEmail, maskName, maskText, toPartyDto } from "./party.dto.js";
import type { Party } from "./party.types.js";
import type { PartyRoleSnapshot, ProcessPartyRole } from "./process-party.types.js";

const ROLE_LABELS: Record<string, string> = {
  OWNER: "Proprietário",
  BUYER: "Comprador",
  DRIVER: "Condutor",
  ATTORNEY: "Procurador",
  PAYER: "Pagador",
  RECIPIENT: "Quem retira",
  REPAIR_SHOP_CONTACT: "Responsável pela oficina",
  TRANSPORTER: "Transportador",
  AUCTION_WINNER: "Arrematante",
};

// §2.8 + D5: sem parties:read_personal o retrato também sai mascarado — a máscara é do servidor, nunca só da tela.
export function toProcessPartyDto(entry: { role: ProcessPartyRole; party: Party }, personal: boolean, recordedByName?: string | null) {
  return {
    id: entry.role.id,
    processId: entry.role.processId,
    partyId: entry.role.partyId,
    role: entry.role.role,
    roleLabel: ROLE_LABELS[entry.role.role] ?? entry.role.role,
    source: entry.role.source,
    effectiveAt: entry.role.effectiveAt.toISOString(),
    endedAt: entry.role.endedAt ? entry.role.endedAt.toISOString() : null,
    snapshot: toSnapshotDto(entry.role.snapshot, personal),
    party: toPartyDto(entry.party, personal),
    recordedByName: recordedByName ?? null,
  };
}

function toSnapshotDto(s: PartyRoleSnapshot, personal: boolean) {
  return {
    displayName: personal ? s.displayName : maskName(s.displayName),
    tradeName: personal ? s.tradeName ?? null : maskName(s.tradeName),
    documentType: s.documentType,
    document: personal ? s.documentKey ?? null : maskDocument(s.documentKey),
    documentCountry: s.documentCountry ?? null,
    documents: s.documents.map((d) => ({ type: d.type, value: personal ? d.value : maskDocument(d.value), issuer: personal ? d.issuer ?? null : null, source: d.source })),
    contacts: s.contacts.map((c) => ({
      kind: c.kind,
      source: c.source,
      street: personal ? c.street ?? null : maskText(c.street),
      number: personal ? c.number ?? null : null,
      complement: personal ? c.complement ?? null : null,
      neighborhood: personal ? c.neighborhood ?? null : null,
      city: personal ? c.city ?? null : maskText(c.city),
      state: c.state ?? null,
      postalCode: personal ? c.postalCode ?? null : maskDocument(c.postalCode),
      ibgeCode: personal ? c.ibgeCode ?? null : null,
      phone: personal ? c.phone ?? null : maskDocument(c.phone),
      email: personal ? c.email ?? null : maskEmail(c.email),
    })),
    procuracaoReference: personal ? s.procuracaoReference ?? null : maskDocument(s.procuracaoReference),
    authorization: personal ? s.authorization ?? null : maskDocument(s.authorization),
    recordedAt: s.recordedAt,
  };
}
