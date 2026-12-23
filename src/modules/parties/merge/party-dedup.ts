// B-LEG-M08-04 — regras puras da deduplicação de pessoas (PLANO/M08.md §3.4).
//
// - Funde SOZINHO só uma regra: mesmo tipo + mesma chave de documento VÁLIDO (CPF/CNPJ com dígito
//   verificador) na mesma organização. Quem aplica é o resolvedor da carga (`resolveEntryIdentity`).
// - NUNCA funde sozinho: homônimo sem documento, documento inválido, nome igual com documento
//   diferente, nada entre organizações.
// - SUGERE para decisão humana: mesmo nome normalizado + (mesmo fone OU mesmo e-mail OU mesmo CEP+número),
//   com documento ausente em pelo menos um dos dois. Duas pessoas com documento são, por construção,
//   pessoas diferentes (a chave é única por organização) e nunca viram sugestão.
//
// Nada aqui lê banco nem organização: quem chama já entrega só as pessoas da organização do ator.
import { isValidCnpj, isValidCpf } from "../party.validators.js";
import type { Party } from "../party.types.js";

export type PartyDuplicateSignal = "same_name" | "same_phone" | "same_email" | "same_address";

export type PartyDuplicatePair = {
  readonly target: Party;
  readonly merged: Party;
  readonly signals: readonly PartyDuplicateSignal[];
};

// Mesma tabela de tradução usada no SQL do repositório Prisma (`NAME_KEY_SQL`), para que o pré-filtro
// do banco e a comparação daqui concordem. Teste: `tests/parties/party-dedup.test.ts`.
export const NAME_ACCENTS_FROM = "áàâãäåéèêëíìîïóòôõöúùûüçñý";
export const NAME_ACCENTS_TO = "aaaaaaeeeeiiiiooooouuuucny";

export function nameKey(value: string): string {
  const collapsed = value.trim().replace(/\s+/g, " ").toLowerCase();
  let out = "";
  for (const char of collapsed) {
    const index = NAME_ACCENTS_FROM.indexOf(char);
    out += index >= 0 ? NAME_ACCENTS_TO[index] : char;
  }
  return out;
}

export function phoneKey(value: string | undefined): string | undefined {
  if (!value) return undefined;
  let digits = value.replace(/\D/g, "");
  if (digits.length >= 12 && digits.startsWith("55")) digits = digits.slice(2);
  return digits.length >= 8 ? digits : undefined;
}

export function emailKey(value: string | undefined): string | undefined {
  const normalized = value?.trim().toLowerCase();
  return normalized && normalized.includes("@") ? normalized : undefined;
}

export function addressKey(postalCode: string | undefined, number: string | undefined): string | undefined {
  const cep = postalCode?.replace(/\D/g, "");
  const num = number?.trim().toLowerCase().replace(/\s+/g, "");
  return cep && cep.length === 8 && num ? `${cep}#${num}` : undefined;
}

// "Tem documento" = a pessoa carrega uma chave de documento que vale: CPF ou CNPJ com dígito verificador
// certo, ou documento estrangeiro. A chave é única por organização
// (`parties_tenant_id_document_type_document_key_key`), logo duas pessoas com documento que vale nunca são a
// mesma pessoa. CPF/CNPJ inválido conta como documento AUSENTE (§3.4: "com documento ausente ou inválido").
export function hasDocument(party: Pick<Party, "documentType" | "documentKey">): boolean {
  if (party.documentType === "NONE" || !party.documentKey) return false;
  if (party.documentType === "CPF" || party.documentType === "CNPJ") return isAutoMergeableDocument(party.documentType, party.documentKey);
  return true;
}

export function isAutoMergeableDocument(type: string, key: string | undefined): boolean {
  if (!key) return false;
  if (type === "CPF") return isValidCpf(key);
  if (type === "CNPJ") return isValidCnpj(key);
  return false;
}

export function isMerged(party: Pick<Party, "identityConfidence" | "canonicalPartyId">): boolean {
  return party.identityConfidence === "MERGED" || Boolean(party.canonicalPartyId);
}

type ContactKeys = { readonly phones: Set<string>; readonly emails: Set<string>; readonly addresses: Set<string> };

export function contactKeys(party: Pick<Party, "contacts">): ContactKeys {
  const keys: ContactKeys = { phones: new Set(), emails: new Set(), addresses: new Set() };
  for (const contact of party.contacts) {
    const phone = phoneKey(contact.phone);
    if (phone) keys.phones.add(phone);
    const email = emailKey(contact.email);
    if (email) keys.emails.add(email);
    const address = addressKey(contact.postalCode, contact.number);
    if (address) keys.addresses.add(address);
  }
  return keys;
}

function intersects(a: Set<string>, b: Set<string>): boolean {
  for (const value of a) if (b.has(value)) return true;
  return false;
}

export function contactSignals(a: ContactKeys, b: ContactKeys): PartyDuplicateSignal[] {
  const signals: PartyDuplicateSignal[] = [];
  if (intersects(a.phones, b.phones)) signals.push("same_phone");
  if (intersects(a.emails, b.emails)) signals.push("same_email");
  if (intersects(a.addresses, b.addresses)) signals.push("same_address");
  return signals;
}

// Quem fica (alvo) e quem é fundido: o alvo é sempre quem tem documento quando só um tem; senão, o
// cadastro mais antigo (desempate pelo id, para a ordem ser estável).
export function chooseTarget(a: Party, b: Party): { readonly target: Party; readonly merged: Party } {
  if (hasDocument(a) !== hasDocument(b)) return hasDocument(a) ? { target: a, merged: b } : { target: b, merged: a };
  const byAge = a.createdAt.getTime() - b.createdAt.getTime();
  if (byAge !== 0) return byAge < 0 ? { target: a, merged: b } : { target: b, merged: a };
  return a.id < b.id ? { target: a, merged: b } : { target: b, merged: a };
}

// Pares sugeridos entre pessoas de UMA organização. Pessoa fundida nunca entra; par com dois documentos
// nunca entra; par sem sinal de contato nunca entra (só o nome é homônimo, não sugestão).
export function suggestDuplicatePairs(parties: readonly Party[]): PartyDuplicatePair[] {
  const tenants = new Set(parties.map((party) => party.tenantId));
  if (tenants.size > 1) throw new Error("suggestDuplicatePairs recebe pessoas de uma organização só.");
  const groups = new Map<string, Party[]>();
  for (const party of parties) {
    if (isMerged(party)) continue;
    const key = nameKey(party.displayName);
    if (!key) continue;
    const group = groups.get(key);
    if (group) group.push(party);
    else groups.set(key, [party]);
  }
  const pairs: PartyDuplicatePair[] = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const sorted = [...group].sort((x, y) => x.id.localeCompare(y.id));
    const keys = new Map(sorted.map((party) => [party.id, contactKeys(party)] as const));
    for (let i = 0; i < sorted.length; i += 1) {
      for (let j = i + 1; j < sorted.length; j += 1) {
        const a = sorted[i]!;
        const b = sorted[j]!;
        if (hasDocument(a) && hasDocument(b)) continue;
        const signals = contactSignals(keys.get(a.id)!, keys.get(b.id)!);
        if (signals.length === 0) continue;
        pairs.push({ ...chooseTarget(a, b), signals: ["same_name", ...signals] });
      }
    }
  }
  return pairs.sort((x, y) => nameKey(x.target.displayName).localeCompare(nameKey(y.target.displayName)) || x.target.id.localeCompare(y.target.id) || x.merged.id.localeCompare(y.merged.id));
}
