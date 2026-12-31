import { missingCreationRequirements } from "../../creation-requirements/creation-requirements.js";
import { CustomerError } from "../../customers/customer.types.js";
import { parseOptionalDocument, parseOptionalEmail, parseOptionalPhone } from "../../customers/customer.validators.js";
import { FinancialAccountError, type FinancialAccountKind } from "../../financial-accounts/financial-account.types.js";
import {
  parseKind, parseOptionalAccountNumber, parseOptionalAgency, parseOptionalBankName,
} from "../../financial-accounts/financial-account.validators.js";
import type { RunLegacyImportInput } from "../import-batch.runner.js";
import { createLegacyM04SourceProver } from "./m04-source-proof.js";
import {
  isKeepableM04Document, isM04PartyActive, m04PartyFacts, prepareM04Archive, type M04ArchivePlan, type M04SheetBankAccount, type M04SourceProof,
} from "./m04.import.js";

type LegacyRow = Readonly<Record<string, unknown>>;
type Fill = Readonly<Record<string, string | null>>;
export type M04PartyRole = "Customer" | "Supplier";
export type M04SheetEntry = {
  readonly legacyKey: string; readonly name: string; readonly missing: readonly string[]; readonly fill: Fill;
  /** Documento do retrato que não se lê, ao lado do campo que o corrige. Só vai ao arquivo privado da ficha. */
  readonly snapshotDocument?: string;
};
/** Ficha de complemento da virada (D-DONO-2312). Tem dado pessoal: nunca entra no repositório nem em relatório. */
export type M04RegistrySheet = {
  readonly version: 1;
  readonly sourceSnapshot: string;
  readonly accounts: readonly M04SheetEntry[];
  readonly people: readonly M04SheetEntry[];
  /** Pátios vivos do retrato, para quem preenche saber que código responder. */
  readonly yards: readonly { readonly legacyKey: string; readonly name: string }[];
};
export type M04SheetSource = {
  readonly sourceSnapshot: string;
  readonly accounts: readonly LegacyRow[];
  readonly people: readonly LegacyRow[];
  /** `pe_id`, `pe_cliente` e `pe_fornecedor`: as marcas de papel ficam fora do recorte de colunas da carga. */
  readonly partyRoles: readonly LegacyRow[];
  /** `pa_id`, `pa_descricao`, `pa_empresa` e `pa_apagado`: o cadastro de pátios também fica fora do recorte da carga. */
  readonly yards: readonly LegacyRow[];
  readonly bills: readonly LegacyRow[];
  /** De-para aprovado da empresa antiga para a filial (D-M02-7). Ausente enquanto não houver versão aprovada. */
  readonly branches?: Readonly<Record<string, string>>;
};
export type M04SheetRefusal = { readonly table: "bancos" | "pessoas"; readonly legacyKey: string; readonly field: string; readonly reason: "invalid" | "differs_from_snapshot" | "change_not_confirmed" };

const ACCOUNT_FIELDS = ["kind", "bankName", "agency", "accountNumber"] as const;
const PERSON_FIELDS = ["document", "confirmDocumentChange", "phone", "email", "role", "yards"] as const;
const ROLES: Readonly<Record<string, M04PartyRole>> = { cliente: "Customer", fornecedor: "Supplier" };
const text = (value: unknown): string => value === null || value === undefined ? "" : String(value).trim();
const mark = (value: unknown): string => text(value).toUpperCase();
const empty = (fields: readonly string[]): Fill => Object.fromEntries(fields.map((field) => [field, null]));

/** Papel só quando as duas marcas são claras: uma "S" e a outra "N" (leitura do coordenador em 30/12, não é decisão do dono). */
export function legacyPartyRole(row: LegacyRow | undefined): M04PartyRole | undefined {
  const marks = `${mark(row?.pe_cliente)}${mark(row?.pe_fornecedor)}`;
  return marks === "SN" ? "Customer" : marks === "NS" ? "Supplier" : undefined;
}

const liveYards = (source: M04SheetSource) => source.yards.filter((row) => text(row.pa_id) && mark(row.pa_apagado) === "N");

/**
 * Pátios que as contas da pessoa provam. A conta não cita pátio, só a empresa antiga: ela prova quando essa empresa tem um único
 * pátio vivo. Basta uma conta de empresa sem pátio ou com vários para nada ficar provado, e a ficha pergunta.
 */
function provenYards(source: M04SheetSource): ReadonlyMap<string, readonly string[]> {
  const byCompany = new Map<string, string[]>();
  for (const row of liveYards(source)) {
    const company = text(row.pa_empresa);
    if (company) byCompany.set(company, [...(byCompany.get(company) ?? []), text(row.pa_id)]);
  }
  const proven = new Map<string, Set<string>>();
  const unproven = new Set<string>();
  for (const bill of source.bills) {
    const person = text(bill.ct_cliente_forn);
    const [yard, ...others] = byCompany.get(text(bill.ct_empresa)) ?? [];
    if (!yard || others.length) unproven.add(person);
    else proven.set(person, (proven.get(person) ?? new Set()).add(yard));
  }
  return new Map([...proven].filter(([person]) => !unproven.has(person)).map(([person, yards]) => [person, [...yards].sort()]));
}

/** Filiais das empresas antigas que a pessoa tem nas contas. Basta uma conta fora do de-para aprovado para nada ficar resolvido. */
function resolvedBranches(source: M04SheetSource): ReadonlyMap<string, readonly string[]> {
  const { branches } = source;
  if (!branches) return new Map();
  const resolved = new Map<string, Set<string>>();
  const unresolved = new Set<string>();
  for (const bill of source.bills) {
    const person = text(bill.ct_cliente_forn);
    const company = text(bill.ct_empresa);
    const branch = Object.hasOwn(branches, company) ? text(branches[company]).toLowerCase() : "";
    if (!branch) unresolved.add(person);
    else resolved.set(person, (resolved.get(person) ?? new Set()).add(branch));
  }
  return new Map([...resolved].filter(([person]) => !unresolved.has(person)).map(([person, ids]) => [person, [...ids].sort()]));
}

/** O que falta em cada cadastro usado. Quem o retrato já completa não aparece; quem está apagado ou inativo não se completa por ficha. */
export function buildM04RegistrySheet(source: M04SheetSource, used: { readonly accounts: ReadonlySet<string>; readonly people: ReadonlySet<string> }): M04RegistrySheet {
  const roles = new Map(source.partyRoles.map((row) => [text(row.pe_id), row]));
  const yardsOf = provenYards(source);
  const branchesOf = resolvedBranches(source);
  const byKey = (a: { readonly legacyKey: string }, b: { readonly legacyKey: string }) => a.legacyKey.localeCompare(b.legacyKey, "pt-BR", { numeric: true });
  const accounts = source.accounts
    .filter((row) => used.accounts.has(text(row.bc_id)) && mark(row.bc_apagado) === "N")
    .map((row) => ({ legacyKey: text(row.bc_id), name: text(row.bc_descricao), missing: [...ACCOUNT_FIELDS], fill: empty(ACCOUNT_FIELDS) }));
  const people = source.people
    .filter((row) => used.people.has(text(row.pe_id)) && mark(row.pe_apagado) === "N" && isM04PartyActive("pessoas", row))
    .flatMap((row) => {
      const facts = m04PartyFacts("pessoas", row);
      const role = legacyPartyRole(roles.get(text(row.pe_id)));
      const missing = [
        ...(facts.document ? [] : ["document"]), ...(facts.phone || facts.email ? [] : ["contact"]),
        ...(role ? [] : ["role"]), ...(role === "Customer" || yardsOf.has(text(row.pe_id)) || branchesOf.has(text(row.pe_id)) ? [] : ["yards"]),
      ];
      const snapshotDocument = facts.document ? undefined : facts.documentText;
      return missing.length
        ? [{ legacyKey: text(row.pe_id), name: text(row.pe_razao), missing, fill: empty(PERSON_FIELDS), ...(snapshotDocument && { snapshotDocument }) }] : [];
    });
  const yards = liveYards(source).map((row) => ({ legacyKey: text(row.pa_id), name: text(row.pa_descricao) }));
  return { version: 1, sourceSnapshot: source.sourceSnapshot, accounts: accounts.sort(byKey), people: people.sort(byKey), yards: yards.sort(byKey) };
}

function readEntries(value: unknown, known: ReadonlySet<string>, fields: readonly string[]): ReadonlyMap<string, Fill> {
  if (!Array.isArray(value)) throw new Error("legacy_m04_sheet_invalid");
  const read = new Map<string, Fill>();
  for (const entry of value as readonly Partial<M04SheetEntry>[]) {
    const key = entry?.legacyKey;
    const fill = entry?.fill;
    if (typeof key !== "string" || !fill || typeof fill !== "object" || Array.isArray(fill)) throw new Error("legacy_m04_sheet_invalid");
    if (!known.has(key)) throw new Error("legacy_m04_sheet_key_unknown");
    if (read.has(key)) throw new Error("legacy_m04_sheet_key_repeated");
    if (Object.entries(fill).some(([field, given]) => !fields.includes(field) || (given !== null && typeof given !== "string"))) {
      throw new Error("legacy_m04_sheet_invalid");
    }
    read.set(key, fill);
  }
  return read;
}

/** Valor em branco é "não respondido". O que o cadastro normal recusa também é recusado aqui, e fica apontado. */
function accept<T>(parse: (value: string) => T | undefined, value: string | null | undefined, refuse: () => void): T | undefined {
  if (!text(value)) return undefined;
  try {
    return parse(text(value));
  } catch (error) {
    if (!(error instanceof CustomerError) && !(error instanceof FinancialAccountError)) throw error;
    refuse();
    return undefined;
  }
}

/**
 * Lê a ficha preenchida e a transforma em prova. Ela tem de ser do mesmo retrato e só falar de cadastro que existe nele.
 * O retrato vale: preenchimento diferente dele não o troca, vira conflito, e as contas daquele cadastro esperam. A exceção é o
 * documento que não se lê: com a troca confirmada, o da ficha entra e o antigo fica guardado como procedência.
 */
export function readM04RegistrySheet(source: M04SheetSource, sheet?: unknown) {
  const refusals: M04SheetRefusal[] = [];
  const proofs = new Map<string, Pick<M04SourceProof, "bankAccount" | "partyCompletion" | "financialPartyRole" | "supplierYards" | "supplierBranches">>();
  const peopleById = new Map(source.people.map((row) => [text(row.pe_id), row]));
  const given = sheet as Partial<M04RegistrySheet> | undefined;
  if (given !== undefined) {
    if (!given || given.version !== 1) throw new Error("legacy_m04_sheet_invalid");
    if (given.sourceSnapshot !== source.sourceSnapshot) throw new Error("legacy_m04_sheet_snapshot_mismatch");
  }
  const accounts = given ? readEntries(given.accounts, new Set(source.accounts.map((row) => text(row.bc_id))), ACCOUNT_FIELDS) : new Map<string, Fill>();
  const people = given ? readEntries(given.people, new Set(peopleById.keys()), PERSON_FIELDS) : new Map<string, Fill>();

  for (const [legacyKey, fill] of accounts) {
    const before = refusals.length;
    const refuse = (field: string) => () => { refusals.push({ table: "bancos", legacyKey, field, reason: "invalid" }); };
    const kind = accept(parseKind, fill.kind, refuse("kind")) as FinancialAccountKind | undefined;
    const bankName = accept(parseOptionalBankName, fill.bankName, refuse("bankName"));
    const agency = accept(parseOptionalAgency, fill.agency, refuse("agency"));
    const accountNumber = accept(parseOptionalAccountNumber, fill.accountNumber, refuse("accountNumber"));
    // Sem tipo escolhido não há conta: o cadastro normal assumiria "caixa", e aqui isso seria inventar.
    if (!kind || refusals.length !== before
      || (kind === "bank" && !missingCreationRequirements("financialAccount", { bank: bankName, agency, number: accountNumber }).next().done)) continue;
    const bankAccount: M04SheetBankAccount = {
      kind, ...(bankName && { bankName }), ...(agency && { agency }), ...(accountNumber && { accountNumber }),
    };
    proofs.set(JSON.stringify(["bancos", legacyKey]), { bankAccount });
  }

  const roles = new Map(source.partyRoles.map((row) => [text(row.pe_id), row]));
  const yardsOf = provenYards(source);
  const branchesOf = resolvedBranches(source);
  const knownYards = new Set(liveYards(source).map((row) => text(row.pa_id)));
  for (const [legacyKey, row] of peopleById) {
    const fill = people.get(legacyKey) ?? {};
    const refuse = (field: string, reason: M04SheetRefusal["reason"] = "invalid") => () => { refusals.push({ table: "pessoas", legacyKey, field, reason }); };
    const before = refusals.length;
    const document = accept(parseOptionalDocument, fill.document, refuse("document"));
    const phone = accept(parseOptionalPhone, fill.phone, refuse("phone"));
    const email = accept(parseOptionalEmail, fill.email, refuse("email"));
    const role = text(fill.role) ? ROLES[text(fill.role).toLowerCase()] : undefined;
    if (text(fill.role) && !role) refuse("role")();
    const confirmation = text(fill.confirmDocumentChange).toLowerCase();
    if (!["", "sim", "não", "nao"].includes(confirmation)) refuse("confirmDocumentChange")();
    const chosen = [...new Set(text(fill.yards).split(",").map(text).filter(Boolean))];
    // Cliente não tem vínculo de pátio; código que não é de pátio vivo do retrato também não serve.
    if (text(fill.yards) && (!chosen.length || chosen.some((yard) => !knownYards.has(yard))
      || (legacyPartyRole(roles.get(legacyKey)) ?? role) === "Customer")) refuse("yards")();
    const invalid = refusals.length !== before;
    const marked = legacyPartyRole(roles.get(legacyKey));
    const own = m04PartyFacts("pessoas", row);
    const correctable = !own.document && isKeepableM04Document(own.documentText);
    const replacedDocument = document && correctable && confirmation === "sim" ? own.documentText : undefined;
    if (document && own.documentText && own.document !== document && !replacedDocument) {
      refuse("document", correctable ? "change_not_confirmed" : "differs_from_snapshot")();
    }
    if (phone && own.phoneText && own.phoneText.replace(/\D/g, "") !== phone.replace(/\D/g, "")) refuse("phone", "differs_from_snapshot")();
    if (email && own.emailText && own.emailText.toLowerCase() !== email.toLowerCase()) refuse("email", "differs_from_snapshot")();
    if (role && marked && role !== marked) refuse("role", "differs_from_snapshot")();
    // A ficha pode somar pátio ao que as contas provam, nunca tirar.
    const proven = yardsOf.get(legacyKey) ?? [];
    const dropped = chosen.length > 0 && proven.some((yard) => !chosen.includes(yard));
    if (dropped) refuse("yards", "differs_from_snapshot")();
    const supplierYards = dropped ? [] : chosen.length ? chosen : proven;
    // Pátio provado ou escolhido vale antes da filial da empresa antiga.
    const supplierBranches = dropped || supplierYards.length ? [] : branchesOf.get(legacyKey) ?? [];
    // Papel divergente ou campo recusado tira a prova do papel, e a pessoa inteira espera: nada entra pela metade.
    const financialPartyRole = invalid || (role && marked && role !== marked) ? undefined : marked ?? role;
    proofs.set(JSON.stringify(["pessoas", legacyKey]), {
      ...(financialPartyRole && { financialPartyRole }),
      ...(financialPartyRole === "Supplier" && supplierYards.length > 0 && { supplierYards }),
      ...(financialPartyRole === "Supplier" && supplierBranches.length > 0 && { supplierBranches }),
      ...((document || phone || email) && { partyCompletion: { ...(document && { document }), ...(replacedDocument && { replacedDocument }), ...(phone && { phone }), ...(email && { email }) } }),
    });
  }
  return { refusals, proofOf: (table: string, legacyKey: string) => proofs.get(JSON.stringify([table, legacyKey])) };
}

/** Conta bancária e pessoa citadas por conta que não vai ao histórico. */
export function usedM04Registry(prepared: Pick<M04ArchivePlan, "units">, rows: ReadonlyMap<string, LegacyRow>) {
  const accounts = new Set<string>();
  const people = new Set<string>();
  for (const { origin, money } of prepared.units.flat()) {
    if (origin.table !== "contas" || !money || money.kind === "history") continue;
    const row = rows.get(origin.sourceKey);
    if (text(row?.ct_banco)) accounts.add(text(row?.ct_banco));
    if (text(row?.ct_cliente_forn)) people.add(text(row?.ct_cliente_forn));
  }
  return { accounts, people };
}

/**
 * Quantas obrigações do preparo têm conta bancária e pessoa prontas para nascer. As outras saem por motivo, em quantidade e
 * centavos, sem chave nem nome. Confere só o retrato e a ficha: conflito com cadastro que já exista no banco aparece na carga.
 */
export function previewM04Registry(prepared: Pick<M04ArchivePlan, "units">) {
  type Party = NonNullable<M04ArchivePlan["units"][number][number]["accountParty"]>;
  const parties = new Map<string, Party | "held">();
  const taken = new Set<string>();
  const repeated = new Set<string>();
  // Como na carga: fornecedor e conta bancária não repetem nome, nem duas contas o mesmo banco, agência e número. O primeiro
  // nasce e os seguintes esperam; cliente pode ter homônimo.
  const identities = (party: Party): string[] => {
    if (!("name" in party) || party.kind === "Customer") return [];
    const own = [JSON.stringify([party.kind, party.name.toLowerCase()])];
    return party.kind === "FinancialAccount" && (!("kind" in party.bank) || party.bank.kind === "bank")
      ? [...own, JSON.stringify({ ...party.bank })] : own;
  };
  for (const { origin, accountParty, issues } of prepared.units.flat()) {
    if (!accountParty || (origin.table !== "bancos" && origin.table !== "pessoas")) continue;
    parties.set(JSON.stringify([origin.table, origin.sourceKey]), issues.length ? "held" : accountParty);
    const own = issues.length ? [] : identities(accountParty);
    if (own.some((identity) => taken.has(identity))) repeated.add(JSON.stringify([origin.table, origin.sourceKey]));
    else for (const identity of own) taken.add(identity);
  }
  const problem = (table: string, key: string, kind: string): string | undefined => {
    const party = parties.get(JSON.stringify([table, key]));
    const label = table === "bancos" ? "conta_bancaria" : "pessoa";
    if (!party) return `${label}_ausente`;
    if (party === "held") return `${label}_incompleta`;
    if ("motive" in party) return party.motive === "conflito_de_cadastro" ? `${label}_em_conflito` : `${label}_incompleta`;
    if (party.kind !== kind) return `${label}_com_outro_papel`;
    return repeated.has(JSON.stringify([table, key])) ? `${label}_repetida` : undefined;
  };
  const totals = new Map<string, { count: number; cents: bigint }>();
  for (const { money } of prepared.units.flat()) {
    if (money?.kind !== "ready") continue;
    const { projection } = money;
    const reason = [
      problem("bancos", projection.accountSourceKey, "FinancialAccount"),
      problem("pessoas", projection.partySourceKey, projection.direction === "receivable" ? "Customer" : "Supplier"),
    ].filter(Boolean).join("+") || "entra";
    const total = totals.get(reason) ?? { count: 0, cents: 0n };
    total.count += 1;
    total.cents += projection.cents;
    totals.set(reason, total);
  }
  return [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([reason, { count, cents }]) => ({ reason, count, cents: cents.toString() }));
}

type M04SnapshotRows = { readonly sourceSnapshot?: unknown; readonly rows?: unknown };

/**
 * O que a carga financeira lê: a projeção do retrato, o cadastro de formas de pagamento, as marcas de papel, os pátios e a ficha. Tudo tem de
 * ser do mesmo retrato. A carga e o comando da ficha passam por aqui, para o ensaio medir exatamente o que a virada faria.
 */
export function composeLegacyM04Finance(
  input: RunLegacyImportInput,
  documentTypes: M04SnapshotRows | undefined,
  { partyRoles, yards, sheet }: { readonly partyRoles?: M04SnapshotRows; readonly yards?: M04SnapshotRows; readonly sheet?: unknown } = {},
) {
  if (!input.m04Projection) throw new Error("legacy_m04_projection_required");
  if (!Array.isArray(documentTypes?.rows) || !documentTypes.rows.length) throw new Error("legacy_m04_document_types_required");
  if (documentTypes.sourceSnapshot !== input.sourceSnapshot) throw new Error("legacy_m04_document_types_snapshot_mismatch");
  const { rows } = input.m04Projection;
  const accounts = (rows.bancos ?? []).map(({ row }) => row);
  if (!partyRoles && sheet === undefined) {
    return { input, source: undefined, registry: undefined, prove: createLegacyM04SourceProver({ accounts, documentTypes: documentTypes.rows }) };
  }
  if (!Array.isArray(partyRoles?.rows)) throw new Error("legacy_m04_party_roles_required");
  if (partyRoles.sourceSnapshot !== input.sourceSnapshot) throw new Error("legacy_m04_party_roles_snapshot_mismatch");
  if (!Array.isArray(yards?.rows)) throw new Error("legacy_m04_yards_required");
  if (yards.sourceSnapshot !== input.sourceSnapshot) throw new Error("legacy_m04_yards_snapshot_mismatch");
  const source: M04SheetSource = {
    sourceSnapshot: input.sourceSnapshot, accounts, people: (rows.pessoas ?? []).map(({ row }) => row), partyRoles: partyRoles.rows,
    yards: yards.rows, bills: (rows.contas ?? []).map(({ row }) => row),
    ...(text(input.sourceOrganizationMapVersion) && input.sourceOrganizationMap && { branches: input.sourceOrganizationMap }),
  };
  const registry = readM04RegistrySheet(source, sheet);
  return {
    input: { ...input, m04Projection: { ...input.m04Projection, financialAccountsAndParties: true as const } }, source, registry,
    prove: createLegacyM04SourceProver({ accounts, documentTypes: documentTypes.rows, registry }),
  };
}

/** Prepara a carga sem banco e devolve o que a ficha precisa pedir e quantas contas entrariam. Não grava nada. */
export function measureM04Registry(
  request: { readonly input: RunLegacyImportInput; readonly documentTypes?: M04SnapshotRows; readonly partyRoles?: M04SnapshotRows; readonly yards?: M04SnapshotRows },
  sheet?: unknown,
) {
  const { input, source, registry, prove } = composeLegacyM04Finance(request.input, request.documentTypes, { partyRoles: request.partyRoles, yards: request.yards, sheet });
  if (!source || !registry) throw new Error("legacy_m04_party_roles_required");
  const { tenantId, sourceSystem, sourceSnapshot, extractorVersion, transformerVersion, dictionaryVersion, scope, m04Projection } = input;
  const prepared = prepareM04Archive(tenantId, sourceSystem,
    { sourceSnapshot, extractorVersion, transformerVersion, dictionaryVersion, scope }, m04Projection!, prove);
  const used = usedM04Registry(prepared, new Map((m04Projection!.rows.contas ?? []).map(({ sourceKey, row }) => [sourceKey, row])));
  return { prepared, refusals: registry.refusals, sheet: buildM04RegistrySheet(source, used), destinations: previewM04Registry(prepared) };
}
