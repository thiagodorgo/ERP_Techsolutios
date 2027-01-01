// B-LEG-M04-08 F1 — acervo financeiro privado (namespace `m04fin__*`) e espera. Não grava dinheiro operacional.
// A linha antiga sem conta, contraparte, pátio ou data fica no acervo ÍNTEGRO e gera a pendência de código fechado
// (E-R4-1), sem perder o valor: o original inteiro segue no payload do registro privado; a razão da espera leva só
// `m04_<motivo>`, sanitizado — nunca valor pessoal, chave crua ou caminho.
import { createHash } from "node:crypto";

import { applyTitlePaymentInUnit, assertTitlePaymentPeriodInUnit } from "../../financial-entries/title-settlement-in-unit.js";
import { applyM04OriginAdjustment } from "../../financial-titles/title-edit-in-unit.js";
import type { FinancialUowContext } from "../../financial-uow/financial-uow.js";
import { MAX_AMOUNT_CENTAVOS } from "../../financial-titles/financial-title.installments.js";
import { planFinancialInstitutionImport } from "../../financial-institutions/financial-institution.importer.js";
import { parseOptionalDocument, parseOptionalEmail, parseOptionalPhone } from "../../customers/customer.validators.js";
import { CustomerError } from "../../customers/customer.types.js";
import type { FinancialAccountKind } from "../../financial-accounts/financial-account.types.js";
import { parseName } from "../../registry/financial-classifications/financial-classifications.validators.js";
import { FinancialClassificationError } from "../../registry/financial-classifications/financial-classifications.types.js";
import { m04ArchivePayloadVersion } from "../m04-financial-report.contract.js";
import type { LegacyImportIssueDraft } from "../legacy-import-issues.types.js";
import { legacyIssueKeyRef } from "../legacy-import-issues.service.js";
import type { M04CensusObservation, M04ReconciliationSnapshot } from "../reconciliation.engine.js";
import type {
  LegacyImportBatchIdentity,
  LegacyHistoricalRecordInput,
  LegacyHistoricalRecordMapInput,
  LegacyM04ProjectionInput,
} from "../legacy-import.types.js";
import {
  classifyLegacyM04Row,
  compileLegacyM04ColumnPlan,
  legacyM04MoneyToCents,
  legacyM04EntryInventory,
  legacyM04OriginActionId,
  legacyM04PairOrigin,
  legacyM04RowOrigin,
  type LegacyM04AccountRowProjection,
  type LegacyM04Effect,
  type LegacyM04Origin,
  m04RetentionReasons,
  m04HoldDraft,
  projectLegacyM04AccountRow,
  readLegacyM04Columns,
  sumLegacyM04ByTable,
  type LegacyM04InventoryRow,
} from "./m04.js";

export const M04_PRIVATE_SOURCE_TABLE_PREFIX = "m04fin__";

/** Namespace privado do acervo financeiro M04 (E-R4-4): fora do registro genérico por construção. */
export function m04PrivateSourceTable(table: string): string {
  return `${M04_PRIVATE_SOURCE_TABLE_PREFIX}${table}`;
}

/**
 * Coluna monetária principal de cada tabela para a soma do relatório F1 (centavos). As demais colunas monetárias
 * (`cc_pago`, `ct_valorpago`, saldos secundários etc.) ficam no acervo; a soma F1 usa a principal por tabela.
 * A reconciliação campo a campo da F4 é quem fecha os totais por conta/período/status.
 */
const M04_MONEY_COLUMNS: Readonly<Record<string, string>> = {
  atendimento_seguradora: "at_valor_cliente",
  conta_corrente: "cc_valor",
  contas: "ct_valor",
  veiculos: "ve_valor_pago",
  veiculos_custo: "vc_valor",
};

/**
 * Referências mínimas (conta, contraparte, pátio ou data) por tabela: ausência → espera `par_incompleto`
 * (ORPHAN_PARENT blocking). Decisão técnica F1: a resolução do DESTINO (procurar a conta/pessoa/pátio no ERP)
 * é da F2/F3; aqui só se detecta a falta, preservando o original. O dado antigo pode ter falta (exceção do dono).
 */
const M04_REFERENCE_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  contas: ["ct_banco", "ct_cliente_forn", "ct_emissao"],
  conta_corrente: ["cc_nome_pessoa", "cc_emissao"],
  veiculos: ["ve_data_lancto"],
  veiculos_custo: ["vc_id_veic"],
  atendimento_seguradora: ["at_valor_cliente"],
  patio_split: ["ps_nome_pessoa"],
};

export type M04PairLink = {
  readonly patioSourceKey: string;
  readonly gestorSourceKey: string;
};

export type M04SourceRow = {
  /** Chave exata da origem entregue pelo extrator. A projeção persistente exige prova separada. */
  readonly sourceKey: string;
  readonly row: Readonly<Record<string, unknown>>;
  /** Ligação do par comprovada pelo extrator (conta_corrente). A identidade continua sendo o sourceKey (errata 2). */
  readonly pair?: M04PairLink;
};

type M04FinancialInstitutionRow = {
  readonly fn_id: string | number;
  readonly fn_nome?: string | null;
};

type M04CatalogHoldMotive = "par_incompleto" | "conflito_de_cadastro";
export type M04InstitutionDecision =
  | { readonly name: string }
  | { readonly motive: M04CatalogHoldMotive; readonly unprovenKey?: true };

/** Planeja o cadastro por nome e mantém uma decisão por chave antiga para o mapa ou a espera. */
export function planM04FinancialInstitutions(rows: readonly M04FinancialInstitutionRow[]) {
  const named: { sourceKey: string; name: string }[] = [];
  const missing: { sourceKey: string; motive: "par_incompleto" }[] = [];

  for (const row of rows) {
    const sourceKey = String(row.fn_id);
    const name = row.fn_nome;
    if (!name?.trim()) {
      missing.push({ sourceKey, motive: "par_incompleto" });
      continue;
    }
    named.push({ sourceKey, name });
  }

  const plan = planFinancialInstitutionImport(named);
  const create = plan.create.map(({ name, sourceKeys }) => ({ name, sourceKey: sourceKeys[0]! }));
  const ambiguous = plan.hold.flatMap(({ sourceKeys }) =>
    sourceKeys.map((sourceKey) => ({ sourceKey, motive: "conflito_de_cadastro" as const })),
  );
  return { create, hold: [...ambiguous, ...missing] };
}

function composeM04InstitutionDecisions(rows: readonly M04SourceRow[]): ReadonlyMap<string, M04InstitutionDecision> {
  const plan = planM04FinancialInstitutions(rows.map(({ sourceKey, row }) => ({
    fn_id: sourceKey,
    fn_nome: typeof row.fn_nome === "string" ? row.fn_nome : null,
  })));
  const decisions = new Map<string, M04InstitutionDecision>();
  for (const { sourceKey, name } of plan.create) {
    // Limites de armazenamento do próprio nome no catálogo.
    decisions.set(sourceKey, [...name].length <= 160 && !name.includes("\0") ? { name } : { motive: "par_incompleto" });
  }
  for (const { sourceKey, motive } of plan.hold) decisions.set(sourceKey, { motive });
  for (const { sourceKey, row: { fn_id } } of rows) {
    if ((typeof fn_id !== "string" && !Number.isSafeInteger(fn_id)) || String(fn_id) !== sourceKey) {
      decisions.set(sourceKey, { motive: "par_incompleto", unprovenKey: true });
    }
  }
  return decisions;
}

const M04_CLASSIFICATIONS = {
  centro_custo: { prefix: "cc", kind: "CostCenter" },
  historico: { prefix: "ht", kind: "HISTORICO" },
  origem_conta: { prefix: "oc", kind: "ORIGEM" },
} as const;

export type M04ClassificationDecision =
  | { readonly archiveOnly: true }
  | { readonly motive: M04CatalogHoldMotive }
  | { readonly kind: "CostCenter" | "HISTORICO" | "ORIGEM"; readonly name: string; readonly common: boolean };

function planM04Classifications(rows: M04ArchiveInput["rows"]) {
  const decisions = new Map<string, M04ClassificationDecision>();
  for (const [table, { prefix, kind }] of Object.entries(M04_CLASSIFICATIONS)) {
    const names = new Map<string, string[]>();
    const codes = new Map<string, string[]>();
    for (const { sourceKey, row } of rows[table] ?? []) {
      const key = m04OriginKey({ table, sourceKey });
      const deleted = row[`${prefix}_apagado`];
      const status = typeof deleted === "string" ? deleted.trim().toUpperCase() : "";
      if (status === "S") {
        decisions.set(key, { archiveOnly: true });
        continue;
      }
      const company = row[`${prefix}_empresa`];
      const description = row[`${prefix}_descricao`];
      const code = kind === "HISTORICO" ? row.ht_cod : undefined;
      if (status !== "N" || row[`${prefix}_id`] !== sourceKey || typeof company !== "string" || !company.trim()
          || (kind === "HISTORICO" && (typeof code !== "string" || !code.trim()))
          || (typeof description === "string" && description.includes("\0"))) {
        decisions.set(key, { motive: "par_incompleto" });
        continue;
      }
      let name: string;
      try {
        name = parseName(description);
      } catch (error) {
        if (!(error instanceof FinancialClassificationError)) throw error;
        decisions.set(key, { motive: "par_incompleto" });
        continue;
      }
      decisions.set(key, { kind, name, common: kind !== "CostCenter" && company.trim() === "1" });
      const normalizedName = name.normalize("NFKC").toLowerCase();
      const sameName = names.get(normalizedName) ?? [];
      sameName.push(key);
      names.set(normalizedName, sameName);
      if (typeof code === "string") {
        const normalizedCode = code.trim();
        const sameCode = codes.get(normalizedCode) ?? [];
        sameCode.push(key);
        codes.set(normalizedCode, sameCode);
      }
    }
    for (const keys of [...names.values(), ...codes.values()]) {
      if (keys.length > 1) {
        for (const key of keys) decisions.set(key, { motive: "conflito_de_cadastro" });
      }
    }
  }
  return decisions;
}

export type M04HoldTarget = {
  /** Grava a espera M04 com o colapso por código (E-R4-1); `reused` = reaproveitou espera aberta de outro lote. */
  persistHold(issue: LegacyImportIssueDraft): Promise<{ readonly issueId: string; readonly reused: boolean }>;
};

export type M04ArchiveTarget = M04HoldTarget & {
  archive(record: LegacyHistoricalRecordInput): Promise<void>;
};

export type M04TableCounts = {
  readonly sourceTable: string;
  readonly sourceKeys: readonly string[];
  readonly preservedKeys: readonly string[];
  readonly heldKeys: readonly string[];
};

export type M04ArchiveCounters = {
  readonly archived: number;
  readonly held: number;
  readonly heldExisting: number;
  readonly tables: readonly M04TableCounts[];
  /** Soma por tabela em centavos (texto inteiro exato), excluídas as linhas de teste — o relatório F1. */
  readonly sums: Readonly<Record<string, string>>;
};

export type M04ArchiveInput = {
  readonly sourceSystem: string;
  readonly importBatchId: string;
  readonly actorUserId?: string | null;
  readonly inventory: readonly LegacyM04InventoryRow[];
  readonly rows: Readonly<Partial<Record<string, readonly M04SourceRow[]>>>;
  readonly sourceOrganizationMap?: Readonly<Record<string, string>>;
};

type MutableTableCounts = { readonly sourceTable: string; sourceKeys: string[]; preservedKeys: string[]; heldKeys: string[] };

type M04Origin = { readonly table: string; readonly sourceKey: string };
export type M04SourceProof = {
  readonly yardSourceKey?: string;
  readonly pair?: M04Origin;
  /** Evidência da função financeira, obtida fora do recorte de 27 colunas de pessoas. */
  readonly financialPartyRole?: "Customer" | "Supplier";
  /** Dados homologados pelo extrator. Campos estruturalmente vazios de bancos continuam sujeitos à regra de acervo. */
  readonly bankAccount?: { readonly institutionSourceKey: string; readonly agency: string; readonly accountNumber: string }
    | M04SheetBankAccount;
  /**
   * O que a ficha completou na pessoa. Não troca o que o retrato traz: valor diferente é conflito de cadastro. Só o documento que
   * não se lê aceita troca confirmada, e `replacedDocument` leva o valor antigo para ficar guardado.
   */
  readonly partyCompletion?: { readonly document?: string; readonly replacedDocument?: string; readonly phone?: string; readonly email?: string };
  /** Pátios antigos do fornecedor, provados pelas contas dele ou escolhidos na ficha. Sem pátio nem filial ele não nasce (D-DONO-2312). */
  readonly supplierYards?: readonly string[];
  /** Filiais do de-para aprovado para as empresas antigas das contas dele (D-M02-7). Só valem quando não há pátio. */
  readonly supplierBranches?: readonly string[];
  /** Classificação do estado legado da conta, comprovada pelo mapa do extrator. A porta nunca infere estado por nome ou valor. */
  readonly accountState?: { readonly state: string; readonly isTest: boolean };
  /** Vínculo do produtor M04-05: origem `bancos` comprovada da conta competente que recebe os fatos financeiros da conta. */
  readonly accountProducer?: M04Origin;
  /** Origem da contraparte devedora confirmada para ambas as metades pelo extrator. */
  readonly pairParty?: M04Origin;
  readonly revisionProof?: { readonly id: string; readonly predecessorId?: string; readonly previousCents: string };
  /** Baixa comprovada. Sem `author`, o sistema antigo não registrou quem baixou; sem `paymentMethod`, a forma antiga não tem tradução certa. */
  readonly settlementProof?: { readonly author?: M04Origin; readonly paymentMethod?: NonNullable<M04ResolvedMoney["settlement"]>["paymentMethod"] };
};

/** Conta bancária completada na ficha, já com a validação do cadastro normal. */
export type M04SheetBankAccount = {
  readonly kind: FinancialAccountKind; readonly bankName?: string; readonly agency?: string; readonly accountNumber?: string;
};

export type M04AccountPartyDecision =
  | { readonly motive: M04CatalogHoldMotive }
  | { readonly kind: "FinancialAccount"; readonly name: string; readonly bank: NonNullable<M04SourceProof["bankAccount"]> }
  | { readonly kind: "Customer" | "Supplier"; readonly name: string; readonly document: string;
      readonly documentInput: string; readonly phone?: string; readonly email?: string; readonly yards: readonly string[]; readonly branches: readonly string[];
      readonly replacedDocument?: string };

function m04Text(value: unknown, limit: number): string | undefined {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed && trimmed.length <= limit && !trimmed.includes("\0") ? trimmed : undefined;
}

function m04PartyDocument(input: unknown): string | undefined {
  try {
    return parseOptionalDocument(input);
  } catch (error) {
    if (!(error instanceof CustomerError)) throw error;
    return undefined;
  }
}

/** Pessoa: `pe_ativo` vazio é "não informado" e só "N" barra (leitura do coordenador em 30/12, não é decisão do dono). */
export function isM04PartyActive(table: "pessoas" | "auto_socorro", row: M04SourceRow["row"]): boolean {
  const active = typeof row[table === "pessoas" ? "pe_ativo" : "as_ativo"] === "string"
    ? String(row[table === "pessoas" ? "pe_ativo" : "as_ativo"]).trim().toUpperCase() : "";
  return table === "pessoas" ? active !== "N" : active === "S";
}

/**
 * Documento e contato que o retrato traz: o texto como está e o valor que passa na validação do cadastro normal. O texto que não
 * cabe no cadastro não tem valor, mas continua informado: a ficha que diz outra coisa é conflito, nunca troca calada.
 */
export function m04PartyFacts(table: "pessoas" | "auto_socorro", row: M04SourceRow["row"]) {
  const prefix = table === "pessoas" ? "pe" : "as";
  const told = (column: string) => String(row[`${prefix}_${column}`] ?? "").trim() || undefined;
  const [documentText, phoneText, emailText] = [told("cpfcnpj"), told("fone"), told("email")];
  const valid = (parse: (value: unknown) => string | undefined, value: string | undefined) => {
    try {
      return parse(value);
    } catch (error) {
      if (!(error instanceof CustomerError)) throw error;
      return undefined;
    }
  };
  return {
    documentText, phoneText, emailText,
    document: m04PartyDocument(m04Text(documentText, 18)), phone: valid(parseOptionalPhone, m04Text(phoneText, 20)),
    email: valid(parseOptionalEmail, m04Text(emailText, 160)),
  };
}

/** O valor antigo só se troca quando dá para guardá-lo inteiro no de-para da carga. */
export const isKeepableM04Document = (value: string | undefined): boolean => m04Text(value, 512) !== undefined;

function planM04AccountParty(
  origin: M04Origin,
  row: M04SourceRow["row"],
  proof: M04SourceProof,
  documents: ReadonlyMap<string, number>,
): M04AccountPartyDecision | undefined {
  const { table, sourceKey } = origin;
  if (table !== "bancos" && table !== "pessoas" && table !== "auto_socorro") return undefined;
  const prefix = table === "bancos" ? "bc" : table === "pessoas" ? "pe" : "as";
  const held = { motive: "par_incompleto" } as const;
  const id = row[`${prefix}_id`];
  const company = row[`${prefix}_empresa`];
  const name = m04Text(row[table === "bancos" ? "bc_descricao" : `${prefix}_razao`], 160);
  if ((typeof id !== "string" && !Number.isSafeInteger(id)) || String(id) !== sourceKey || !name
    || !(Number.isSafeInteger(company) || m04Text(company, 512))
    || m04Text(row[`${prefix}_apagado`], 1)?.toUpperCase() !== "N") return held;
  if (table === "bancos") {
    const bank = proof.bankAccount;
    if (!bank) return held;
    if ("kind" in bank) return { kind: "FinancialAccount", name, bank };
    if (m04Text(bank.institutionSourceKey, 512) !== bank.institutionSourceKey
      || !bank.institutionSourceKey || typeof bank.agency !== "string" || typeof bank.accountNumber !== "string"
      || !/^\d{1,18}(?:-[\dX])?$/i.test(bank.agency)
      || !/^\d{1,38}(?:-[\dX])?$/i.test(bank.accountNumber)) return held;
    const { institutionSourceKey, agency, accountNumber } = bank;
    return { kind: "FinancialAccount", name, bank: { institutionSourceKey, agency, accountNumber } };
  }
  if (!isM04PartyActive(table, row)) return held;
  const kind = table === "auto_socorro" ? "Supplier" : proof.financialPartyRole;
  if (kind !== "Customer" && kind !== "Supplier") return held;
  const own = m04PartyFacts(table, row);
  const filled = proof.partyCompletion ?? {};
  // A ficha completa o que falta. Preenchimento diferente do retrato é conflito, não correção, salvo a troca confirmada do ilegível.
  const replacedDocument = !own.document && own.documentText === filled.replacedDocument ? filled.replacedDocument : undefined;
  if (own.documentText && filled.document && own.document !== filled.document && !replacedDocument
    || own.phoneText && filled.phone && own.phoneText.replace(/\D/g, "") !== filled.phone.replace(/\D/g, "")
    || own.emailText && filled.email && own.emailText.toLowerCase() !== filled.email.toLowerCase()) return { motive: "conflito_de_cadastro" };
  const document = own.document ?? filled.document;
  const documentInput = own.document ? own.documentText : filled.document;
  if (!documentInput || !document) return held;
  if ((documents.get(document) ?? 0) > 1) return { motive: "conflito_de_cadastro" };
  const phone = own.phone ?? filled.phone;
  const email = own.email ?? filled.email;
  const yards = kind === "Supplier" ? proof.supplierYards ?? [] : [];
  const branches = kind === "Supplier" && !yards.length ? proof.supplierBranches ?? [] : [];
  if (!phone && !email || kind === "Supplier" && !yards.length && !branches.length) return held;
  return { kind, name, document, documentInput, phone, email, yards, branches, ...(replacedDocument && { replacedDocument }) };
}

/** Pré-arquivo da origem lido pelo executor: primeira carga encerrada que ficou histórica no acervo privado. */
export type M04MoneyProjection = {
  readonly direction: "receivable" | "payable";
  readonly cents: bigint;
  readonly accountSourceKey: string;
  readonly partySourceKey: string;
  readonly issueDate: string;
  readonly dueDate: string;
  readonly document?: string;
};

/** Dados da obrigação, depois de validar o recorte do extrator e antes de consultar os destinos. */
export function buildM04MoneyProjection(
  candidate: Extract<M04AccountCandidateDecision, { kind: "candidate" }>,
): M04MoneyProjection | null {
  const values = candidate.values;
  const direction = values.ct_receber_pagar === "R" ? "receivable"
    : values.ct_receber_pagar === "P" ? "payable" : null;
  const issueDate = m04FinancialDay(values.ct_emissao);
  const dueDate = m04FinancialDay(values.ct_vencto);
  const partySourceKey = values.ct_cliente_forn;
  if (!direction || !issueDate || !dueDate || !partySourceKey?.trim()) return null;
  return {
    direction, cents: candidate.cents, accountSourceKey: candidate.accountSourceKey,
    partySourceKey, issueDate, dueDate, document: values.ct_docto?.trim() || undefined,
  };
}

function m04FinancialDay(value: string | null | undefined): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + "T00:00:00.000Z");
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}

export type M04AccountPriorArchive = { readonly recordClass: "historical" };

/** Motivos fechados da porta de contas; compõem com os códigos de espera de `m04HoldDraft` (E-R4-1). */
export type M04AccountCandidateHoldMotive =
  | "encerrado_reaparece_aberto" | "linha_de_teste" | "status_desconhecido" | "par_incompleto"
  | "conta_bancaria_a_confirmar" | "campo_desconhecido" | "campo_estrutural_preenchido" | "valor_invalido";

/**
 * Decisão única da porta de contas (B-LEG-M04-08 C/08c, primeiro recorte). Sem efeito financeiro: não grava
 * título, baixa nem ajuste. Os fatos de valor e de baixa e a chave da conta têm fonte nominal no inventário
 * M04 (chave `contas.ct_id`; fatos de título/valor `ct_valor`, `ct_vencto`, `ct_quitado`, `ct_status_cod`,
 * `ct_status_nome`; fatos de baixa `ct_pagto`, `ct_valorpago`, `ct_taxa` e o autor histórico `ct_baixado_por`)
 * e seguem crus em `values` — a porta não preenche justificativa nem autor de uma baixa.
 */
export type M04AccountCandidateDecision =
  | { readonly kind: "candidate"; readonly sourceKey: string; readonly cents: bigint; readonly amountOriginal: string;
      readonly accountSourceKey: string; readonly values: Readonly<Record<string, string | null>> }
  | { readonly kind: "history"; readonly sourceKey: string }
  | { readonly kind: "hold"; readonly sourceKey: string; readonly motive: M04AccountCandidateHoldMotive; readonly unprovenKey?: true };

/** Texto que o sistema antigo grava na conta criada para testar o pagamento. */
const TEST_PAYMENT_STATUS = "pagamento pendente de teste";
const accountMark = (value: unknown): string => value == null ? "" : String(value).trim().toLowerCase();

/**
 * Porta de decisão de contas: só é candidato a obrigação quem tem estado aberto comprovado pelo mapa do
 * extrator, conta competente com vínculo do produtor M04-05 e valor exato em centavos do contrato integrado
 * (inteiro `bigint`, nunca `number`). Encerrado na primeira carga permanece histórico. Reapresentação de
 * encerrado como aberto sem o rito de revisão §12 aprovado fica em espera — o mecanismo financeiro do rito
 * (outro administrador aprova, sem autoaprovação) ainda não existe na ref (P-M0408-RITO12-FINANCEIRO).
 * O estado aberto nunca é inferido por nome ou valor. O que o dono decidiu (30/12) vale sem prova do extrator: a marca de
 * cancelada ou apagada, e a conta sem banco já quitada ou de teste, vão só para o histórico.
 */
export function decideM04AccountCandidate(
  plan: ReturnType<typeof compileLegacyM04ColumnPlan>,
  origin: M04Origin,
  row: M04SourceRow["row"],
  proof: M04SourceProof | null,
  priorArchive?: M04AccountPriorArchive | null,
): M04AccountCandidateDecision {
  if (origin.table !== "contas") throw new Error(`legacy_m04_candidate_table_invalid:${origin.table}`);
  const hold = (motive: M04AccountCandidateHoldMotive, unprovenKey?: true): M04AccountCandidateDecision =>
    unprovenKey === true
      ? { kind: "hold", sourceKey: origin.sourceKey, motive, unprovenKey }
      : { kind: "hold", sourceKey: origin.sourceKey, motive };
  const ctId = row.ct_id;
  if (!origin.sourceKey.trim() || (typeof ctId !== "string" && !Number.isSafeInteger(ctId)) || String(ctId) !== origin.sourceKey) {
    return hold("par_incompleto", true);
  }
  // D-DONO-3012-CARGA-FINANCEIRA-ESPERA, nesta ordem. 1: a marca de cancelada ou apagada é a prova.
  if (accountMark(row.ct_canc) === "s" || accountMark(row.ct_apagado) === "s") return { kind: "history", sourceKey: origin.sourceKey };
  // 2: sem banco não há saldo a mexer. A quitada e a aberta que era teste de pagamento só ficam guardadas.
  if (!accountMark(row.ct_banco)) {
    const kept = accountMark(row.ct_quitado) === "s" || accountMark(row.ct_status_nome) === TEST_PAYMENT_STATUS;
    return kept ? { kind: "history", sourceKey: origin.sourceKey } : hold("par_incompleto");
  }
  const stateProof = proof?.accountState;
  if (!stateProof) return hold("status_desconhecido");
  const classification = classifyLegacyM04Row({ table: origin.table, state: stateProof.state, isTest: stateProof.isTest });
  if (classification === "hold") return hold(stateProof.isTest ? "linha_de_teste" : "status_desconhecido");
  if (classification === "history") return { kind: "history", sourceKey: origin.sourceKey };
  if (priorArchive?.recordClass === "historical") return hold("encerrado_reaparece_aberto");
  const projection = projectLegacyM04AccountRow(plan, row);
  if (projection.kind === "hold") {
    if (projection.reason === "unknown_table") throw new Error("legacy_m04_unknown_table:contas");
    return hold(projection.reason === "unexpected_structural_value" ? "campo_estrutural_preenchido"
      : projection.reason === "unknown_column" ? "campo_desconhecido" : "valor_invalido");
  }
  const amount = projection.amount;
  if (!amount || amount.kind !== "ready" || amount.cents <= 0n || amount.cents > BigInt(MAX_AMOUNT_CENTAVOS)) {
    return hold("valor_invalido");
  }
  const bankRef = String(row.ct_banco).trim();
  const producer = proof?.accountProducer;
  if (!producer || producer.table !== "bancos" || producer.sourceKey !== bankRef) return hold("conta_bancaria_a_confirmar");
  return {
    kind: "candidate", sourceKey: origin.sourceKey, cents: amount.cents, amountOriginal: amount.original,
    accountSourceKey: producer.sourceKey, values: projection.values,
  };
}

export type M04PairHoldMotive =
  | "par_incompleto" | "par_recombinado" | "encerrado_reaparece_aberto" | "linha_de_teste"
  | "status_desconhecido" | "campo_desconhecido" | "campo_estrutural_preenchido" | "valor_invalido";

/** Uma metade do par Pátio/Gestor: origem exata, recorte de colunas, ligação tipada e prova do extrator. */
export type M04PairHalfInput = {
  readonly origin: M04Origin;
  readonly row: M04SourceRow["row"];
  /** Ligação das duas metades comprovada pelo extrator (errata 1); ausência → espera `par_incompleto`. */
  readonly pair?: M04PairLink;
  readonly proof: M04SourceProof | null;
  /** Pré-arquivo da metade: primeira carga encerrada que ficou histórica (mesmo tipo da porta C). */
  readonly priorArchive?: M04AccountPriorArchive | null;
};

/** Fatos da ÚNICA entrada (baixa) do par: 1 FinancialEntry por cobrança, direction 'in', amount = cc_valor. */
export type M04PairEntryFacts = {
  readonly direction: "in";
  readonly occurredAt: string;
  readonly cents: bigint;
  /** cc_tipo_docto original da metade canônica (fonte do payment_method); a porta não traduz. */
  readonly paymentMethodOriginal: string | null;
};

/**
 * Decisão única da porta do par Pátio/Gestor (B-LEG-M04-08 D/08c-par). Sem efeito financeiro: não grava
 * título, baixa nem ajuste. Duas chaves de origem comprovadas → UM título (a mesma cobrança nunca é
 * somada nem duplicada, plano:172); com prova da baixa nas duas metades, UMA entrada. Retrato, versão,
 * lote, operador, escopo, hora e contador têm zero participação na chave (plano:948).
 */
export type M04PairCandidateDecision =
  | { readonly kind: "candidate"; readonly pairKey: string; readonly origins: readonly [M04Origin, M04Origin];
      readonly roles: { readonly patio: M04Origin; readonly gestor: M04Origin };
      readonly cents: bigint; readonly amountOriginal: string;
      readonly values: Readonly<Record<string, string | null>>;
      readonly entry?: M04PairEntryFacts }
  | { readonly kind: "history"; readonly pairKey: string; readonly origins: readonly [M04Origin, M04Origin]; readonly legacyGateway?: true }
  | { readonly kind: "hold"; readonly motive: M04PairHoldMotive; readonly origins: readonly M04Origin[];
      readonly unprovenKey?: true };

/**
 * Identidade canônica da origem do par (plano:948): as duas chaves exatas em ordem canônica. Par invertido
 * conserva a chave. M-10 (errata 3): compor a chave só com a metade recebida primeiro, sem ordenar, quebra
 * a conservação sob inversão e T-25 deve cair.
 */
export function collapseM04PatioManagerPair(first: M04Origin, second: M04Origin): string {
  if (first.table !== "conta_corrente") throw new Error(`legacy_m04_pair_table_invalid:${first.table}`);
  if (second.table !== "conta_corrente") throw new Error(`legacy_m04_pair_table_invalid:${second.table}`);
  return JSON.stringify(["m04", first.table, [first.sourceKey, second.sourceKey].sort()]);
}

function hasProvenM04Pair(first: M04SourceRow | M04PairHalfInput, second: M04SourceRow | M04PairHalfInput): boolean {
  const firstKey = "origin" in first ? first.origin.sourceKey : first.sourceKey;
  const secondKey = "origin" in second ? second.origin.sourceKey : second.sourceKey;
  const link = first.pair;
  return link !== undefined && second.pair !== undefined
    && typeof link.patioSourceKey === "string" && typeof link.gestorSourceKey === "string"
    && link.patioSourceKey.trim() !== "" && link.gestorSourceKey.trim() !== ""
    && second.pair.patioSourceKey === link.patioSourceKey
    && second.pair.gestorSourceKey === link.gestorSourceKey
    && firstKey !== secondKey
    && ((firstKey === link.patioSourceKey && secondKey === link.gestorSourceKey)
      || (firstKey === link.gestorSourceKey && secondKey === link.patioSourceKey));
}

/**
 * Classifica o candidato para o gravador financeiro compartilhado.
 * Porta do par: reutiliza os primitivos aceitos de C (classificação de estado, projeção de valor exato,
 * faixa do título, motivos fechados) sem copiar a escrita. O estado vem só do mapa do extrator — nunca de
 * nome, marca de cancelamento ou valor — e o mesmo tipo de efeito vale para as duas metades.
 */
export function decideM04PairCandidate(
  plan: ReturnType<typeof compileLegacyM04ColumnPlan>,
  first: M04PairHalfInput,
  second?: M04PairHalfInput,
  priorApplied?: ReadonlyMap<string, string>,
): M04PairCandidateDecision {
  if (first.origin.table !== "conta_corrente") throw new Error(`legacy_m04_pair_table_invalid:${first.origin.table}`);
  // Metade isolada fica retida sem claim (T-51); a porta nunca completa par por valor, nome, data ou placa.
  if (!second) return { kind: "hold", motive: "par_incompleto", origins: [first.origin] };
  if (second.origin.table !== "conta_corrente") throw new Error(`legacy_m04_pair_table_invalid:${second.origin.table}`);
  const origins = [first.origin, second.origin].sort(m04CompareExactKey) as [M04Origin, M04Origin];
  const hold = (motive: M04PairHoldMotive, unprovenKey?: true): M04PairCandidateDecision =>
    unprovenKey === true ? { kind: "hold", motive, origins, unprovenKey } : { kind: "hold", motive, origins };
  // Identidade é sempre sourceKey (errata 2): chave em branco ou metades com a mesma origem não estão comprovadas.
  if (!first.origin.sourceKey.trim() || !second.origin.sourceKey.trim()
    || first.origin.sourceKey === second.origin.sourceKey) {
    return hold("par_incompleto", true);
  }
  const pairKey = collapseM04PatioManagerPair(first.origin, second.origin);
  if (!hasProvenM04Pair(first, second)) return hold("par_incompleto");
  // Par recombinado (errata 3): metade já mapeada sob outra chave não gera segundo título nem reaproveita o primeiro.
  if (priorApplied) {
    for (const origin of origins) {
      const applied = priorApplied.get(m04OriginKey(origin));
      if (applied !== undefined && applied !== pairKey) return hold("par_recombinado");
    }
  }
  const patioOrigin = first.origin.sourceKey === first.pair!.patioSourceKey ? first.origin : second.origin;
  const gestorOrigin = patioOrigin === first.origin ? second.origin : first.origin;
  // Estado legado comprovado pelo mapa do extrator, nas duas metades (mesma disciplina de C).
  const states = [first.proof?.accountState, second.proof?.accountState];
  if (states.some((state) => state?.isTest)) return hold("linha_de_teste");
  // No par do gateway antigo, o código 3 comprova a liquidação mesmo sem data de pagamento.
  const gatewayPaid = [first, second].map(({ row }) => row.cc_status_cod === "3" || row.cc_status_cod === 3);
  if (gatewayPaid.some(Boolean)) {
    return gatewayPaid.every(Boolean) ? { kind: "history", pairKey, origins, legacyGateway: true } : hold("status_desconhecido");
  }
  if (states.some((state) => !state)) return hold("status_desconhecido");
  const classifications = states.map((state) =>
    classifyLegacyM04Row({ table: "conta_corrente", state: state!.state, isTest: false }));
  if (classifications.includes("hold")) return hold("status_desconhecido");
  // O mesmo tipo de efeito para ambas as metades (plano:948): classificação divergente → espera.
  if (classifications[0] !== classifications[1]) return hold("par_incompleto");
  if (classifications[0] === "history") return { kind: "history", pairKey, origins };
  if (first.priorArchive?.recordClass === "historical" || second.priorArchive?.recordClass === "historical") {
    return hold("encerrado_reaparece_aberto");
  }
  // Projeção de C estendida à tabela do par: recorte exato de colunas e centavos bigint.
  const ready: Extract<LegacyM04AccountRowProjection, { kind: "ready" }>[] = [];
  for (const half of [first, second]) {
    const projection = projectLegacyM04AccountRow(plan, half.row, "conta_corrente");
    if (projection.kind === "hold") {
      if (projection.reason === "unknown_table") throw new Error("legacy_m04_unknown_table:conta_corrente");
      return hold(projection.reason === "unexpected_structural_value" ? "campo_estrutural_preenchido"
        : projection.reason === "unknown_column" ? "campo_desconhecido" : "valor_invalido");
    }
    ready.push(projection);
  }
  const centsList: bigint[] = [];
  for (const amount of ready.map((projection) => projection.amount)) {
    if (!amount || amount.kind !== "ready" || amount.cents <= 0n || amount.cents > BigInt(MAX_AMOUNT_CENTAVOS)) {
      return hold("valor_invalido");
    }
    centsList.push(amount.cents);
  }
  // Metades com valores diferentes: espera — nunca soma, nunca escolha de um lado (errata 4).
  if (centsList[0] !== centsList[1]) return hold("valor_invalido");
  const cents = centsList[0]!;
  // Metade canônica = menor chave exata (mesma ordem da chave do par): decisão determinística sob inversão.
  const canonicalIndex = first.origin.sourceKey === origins[0]!.sourceKey ? 0 : 1;
  const canonical = canonicalIndex === 0 ? first : second;
  const canonicalAmount = ready[canonicalIndex]!.amount;
  if (!canonicalAmount || canonicalAmount.kind !== "ready") return hold("valor_invalido");
  // Baixa comprovada: confirmação idêntica nas duas metades. Pago sem data, data sem confirmação ou fatos
  // divergentes são quantia não explicada → espera; nunca inventa entrada nem descarta em silêncio.
  const payments = [first, second].map((half) => {
    const date = half.row.cc_pagto;
    return {
      paid: half.row.cc_pago === "S",
      occurredAt: typeof date === "string" && date.trim() !== "" ? date : null,
    };
  });
  if (payments[0]!.paid !== payments[1]!.paid || payments[0]!.occurredAt !== payments[1]!.occurredAt) {
    return hold("valor_invalido");
  }
  let entry: M04PairEntryFacts | undefined;
  if (payments[0]!.paid) {
    const occurredAt = payments[0]!.occurredAt;
    if (occurredAt === null) return hold("valor_invalido");
    const docType = canonical.row.cc_tipo_docto;
    entry = {
      direction: "in", occurredAt, cents,
      paymentMethodOriginal: typeof docType === "string" && docType.trim() !== "" ? docType : null,
    };
  } else if (payments[0]!.occurredAt !== null) {
    return hold("valor_invalido");
  }
  return {
    kind: "candidate", pairKey, origins,
    roles: { patio: patioOrigin, gestor: gestorOrigin },
    cents, amountOriginal: canonicalAmount.original,
    values: ready[canonicalIndex]!.values,
    ...(entry && { entry }),
  };
}

/** Fornecido pelo adaptador interno de um extrator homologado. Ausência de prova recusa a origem. */
export type M04ProveSource = (input: {
  readonly tenantId: string;
  readonly sourceSystem: string;
  readonly batch: LegacyImportBatchIdentity;
  readonly origin: M04Origin;
  readonly row: M04SourceRow["row"];
}) => M04SourceProof | null;

export type M04ArchiveEntry = {
  readonly origin: M04Origin;
  readonly record: LegacyHistoricalRecordInput;
  readonly issues: readonly LegacyImportIssueDraft[];
  readonly missingReferences: readonly string[];
  readonly yardSourceKey?: string;
  readonly institution?: M04InstitutionDecision;
  readonly classification?: M04ClassificationDecision;
  readonly accountParty?: M04AccountPartyDecision;
  readonly money?: M04PreparedMoney;
};

export type M04ArchiveCheckpoint = {
  readonly identity: string;
  readonly nextUnitIndex: number;
  readonly applied: number;
  readonly replayed: number;
  readonly retained: number;
  readonly divergent: number;
  readonly heldExisting?: number;
};

export type M04ArchivePlan = {
  readonly initial: M04ArchiveCheckpoint;
  readonly units: readonly (readonly M04ArchiveEntry[])[];
};

export type M04ArchiveProjectionInput = M04ArchiveInput & LegacyImportBatchIdentity & {
  readonly prepared: M04ArchivePlan;
  readonly financialMoney?: true;
  readonly retainMoneyConflict?: true;
};

const M04_STRUCTURAL_COLUMNS: Readonly<Partial<Record<string, readonly string[]>>> = {
  bancos: [
    "bc_saldo", "bc_saldoanterior", "bc_situacao", "bc_data", "bc_cc",
    "bc_saldocontabil", "bc_saldoreal", "bc_caixa", "bc_codbanco", "bc_cobrregistrada",
    "bc_digconta", "bc_agencia", "bc_digagencia", "bc_carteira", "bc_nomebanco",
    "bc_codcedente", "bc_modalidade", "bc_path_impr", "bc_val_bl", "bc_hist_bl",
    "bc_ultcheque", "bc_tipo_cobr_bl", "bc_ult_fech",
  ],
  centro_custo: [
    "cc_grupo",
  ],
  conta_corrente: [
    "cc_bloq_conta_dv", "cc_cart_bandeira",
  ],
  contas: [
    "ct_bloq_bankname", "ct_bloq_codebank", "ct_bloq_carteira", "ct_bloq_carteira_desc", "ct_bloq_agencia",
    "ct_bloq_conta", "cl_bloq_agencia_dv", "cl_bloq_conta_dv", "cl_bloq_tipdocto", "cl_bloq_aceite",
    "ct_json",
  ],
  historico: [
    "ht_matriz", "ht_grupo", "ht_tipogrup", "ht_dc", "ht_ordem",
    "ht_centro_custo", "ht_desc_centrocusto", "ht_custo_fixo",
  ],
  patio_split: [
    "ps_nome_pessoa",
  ],
  auto_socorro: [
    "as_cont", "as_fonecont", "as_celular", "as_banco1", "as_ag1",
    "as_cc1", "as_contbanco1", "as_banco2", "as_ag2", "as_cc2",
    "as_contbanco2", "as_cod_cid", "as_percentual", "as_perc_sistema",
  ],
  pessoas: [
    "pe_cont", "pe_fonecont", "pe_celular", "pe_banco1", "pe_ag1",
    "pe_cc1", "pe_contbanco1", "pe_banco2", "pe_ag2", "pe_cc2",
    "pe_contbanco2", "pe_cod_cid",
  ],
};

const M04_PRIVATE_REMOVED = new Set([
  "bancos.bc_path_impr", "contas.ct_json", "contas.ct_cpfcnpj", "auto_socorro.as_cpfcnpj", "pessoas.pe_cpfcnpj",
  "conta_corrente.cc_bloq_bankname", "conta_corrente.cc_bloq_codebank", "conta_corrente.cc_bloq_carteira",
  "conta_corrente.cc_bloq_carteira_desc", "conta_corrente.cc_bloq_agencia", "conta_corrente.cc_bloq_conta",
  "conta_corrente.cc_bloq_agencia_dv", "conta_corrente.cc_bloq_conta_dv", "veiculos_custo.vc_id_plataforma",
  "auto_socorro.as_banco", "auto_socorro.as_banco1", "auto_socorro.as_ag1", "auto_socorro.as_cc1",
  "auto_socorro.as_contbanco1", "auto_socorro.as_banco2", "auto_socorro.as_ag2", "auto_socorro.as_cc2",
  "auto_socorro.as_contbanco2", "pessoas.pe_banco1", "pessoas.pe_ag1", "pessoas.pe_cc1",
  "pessoas.pe_contbanco1", "pessoas.pe_banco2", "pessoas.pe_ag2", "pessoas.pe_cc2", "pessoas.pe_contbanco2",
]);

function digestM04(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}

export function m04OriginKey(origin: M04Origin): string {
  return JSON.stringify([origin.table, origin.sourceKey]);
}

function m04CompareExactKey(left: M04Origin, right: M04Origin): number {
  return left.sourceKey < right.sourceKey ? -1 : left.sourceKey > right.sourceKey ? 1 : 0;
}

export function m04CheckpointOf(checkpoint: unknown): M04ArchiveCheckpoint | null {
  if (!checkpoint || typeof checkpoint !== "object" || !("m04" in checkpoint)) return null;
  const value = checkpoint.m04;
  if (!value || typeof value !== "object") throw new Error("legacy_m04_cursor_invalid");
  const stored = value as M04ArchiveCheckpoint;
  const cursor = { ...stored, divergent: Object.hasOwn(stored, "divergent") ? stored.divergent : 0 };
  const counts = [cursor.applied, cursor.replayed, cursor.retained, cursor.divergent, cursor.nextUnitIndex,
    Object.hasOwn(stored, "heldExisting") ? stored.heldExisting : 0];
  if (counts.some((count) => count === undefined || !Number.isSafeInteger(count) || count < 0)) {
    throw new Error("legacy_m04_cursor_invalid");
  }
  if (typeof cursor.identity !== "string"
    || cursor.applied + cursor.replayed + cursor.retained + cursor.divergent !== cursor.nextUnitIndex) {
    throw new Error("legacy_m04_cursor_invalid");
  }
  return cursor;
}

/** A espera leva só o motivo. O original arquivável fica na revisão privada, antes do cálculo do digest. */
function retainedM04Text(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** Projeta só as colunas da versão privada. Ocorrências estruturais continuam gerando espera. */
function privateM04Payload(
  plan: ReturnType<typeof compileLegacyM04ColumnPlan>,
  table: string,
  row: M04SourceRow["row"],
): Record<string, string | null> {
  return Object.fromEntries(plan.filter((column) => column.table === table && !(M04_STRUCTURAL_COLUMNS[table]?.includes(column.column))
    && !M04_PRIVATE_REMOVED.has(column.itemId) && !/^c[tl]_bloq_/.test(column.column))
    .map(({ column }) => [column, retainedM04Text(row[column])] as const)
    .sort(([left], [right]) => left.localeCompare(right)));
}

export function readM04PrivatePayload(
  inventory: readonly LegacyM04InventoryRow[],
  sourceTable: string,
  version: string,
  payload: M04SourceRow["row"],
): Readonly<Record<string, string | null>> {
  const table = sourceTable.slice(M04_PRIVATE_SOURCE_TABLE_PREFIX.length);
  const plan = compileLegacyM04ColumnPlan(inventory);
  if (m04PrivateSourceTable(table) !== sourceTable || version !== m04ArchivePayloadVersion(table)
    || !plan.some((column) => column.table === table)) {
    throw new Error("legacy_m04_private_payload_version_invalid");
  }
  return privateM04Payload(plan, table, payload);
}

export type M04StoredBatchEvidence = {
  readonly table: string;
  readonly sourceKey: string;
  readonly payload?: Readonly<Record<string, string | null>>;
  readonly retentionReasons: readonly string[];
  readonly openRetentionReasons?: readonly string[];
};

export type M04StoredLedgerFields = {
  readonly sourceKey: string;
  readonly title?: { readonly amountCents: string; readonly issuedOn: string; readonly dueOn: string };
  readonly settlement?: { readonly amountCents: string; readonly paidOn: string } | null;
};

/** Confere o valor do retrato contra o destino persistido de cada ocorrência. */
export function reconcileM04MoneyAllocation(
  input: M04ArchiveProjectionInput,
  archive: readonly M04StoredBatchEvidence[],
  money: M04ReconciliationSnapshot["money"],
) {
  const archived = new Map(archive.map((row) => [m04OriginKey(row), row]));
  const sourceEffects = new Map(money.source.map((row) => [legacyM04OriginActionId(row.origin, row.effect), row]));
  const ledger = new Map<string, bigint>();
  for (const row of money.target) {
    const action = legacyM04OriginActionId(row.origin, row.effect);
    ledger.set(action, (ledger.get(action) ?? 0n) + BigInt(row.cents));
  }
  const extracted = new Map(Object.entries(input.rows).flatMap(([table, rows]) =>
    (rows ?? []).map(({ sourceKey, row }, index) => [
      m04OriginKey({ table, sourceKey: typeof sourceKey === "string" && sourceKey.trim() ? sourceKey
        : "m04-unproven:" + digestM04([input.sourceSystem, input.sourceSnapshot, table, index]) }), row,
    ] as const)));
  const groups = new Map<string, { imported: bigint; history: bigint; held: bigint; source: bigint }>();
  const isHeld = (saved: M04StoredBatchEvidence | undefined) =>
    (saved?.openRetentionReasons ?? saved?.retentionReasons ?? []).some((reason) => reason !== "credencial_de_gateway");
  let unexplained = 0;
  for (const unit of input.prepared.units) {
    const canonical = unit.find(({ money }) => money && "confirmedPair" in money && money.confirmedPair);
    const archivedGateway = canonical?.money?.kind === "history" && canonical.money.legacyGateway;
    const origins = canonical && !archivedGateway ? [canonical] : unit;
    const recordOf = (entry: M04ArchiveEntry) => archived.get(m04OriginKey(entry.origin));
    const hasWait = canonical && unit.some((entry) => isHeld(recordOf(entry)));
    for (const entry of origins) {
      const { table, sourceKey } = entry.origin;
      const column = M04_MONEY_COLUMNS[table];
      const row = extracted.get(m04OriginKey(entry.origin));
      const saved = recordOf(entry);
      if (!column || !row || saved?.retentionReasons.includes("linha_de_teste")) continue;
      const held = hasWait || isHeld(saved);
      const pair = !archivedGateway && entry.money && "confirmedPair" in entry.money ? entry.money.confirmedPair : undefined;
      const origin = pair
        ? legacyM04PairOrigin(legacyM04RowOrigin(pair[0].table, pair[0].sourceKey, input.sourceSystem),
          legacyM04RowOrigin(pair[1].table, pair[1].sourceKey, input.sourceSystem))
        : legacyM04RowOrigin(table, sourceKey, input.sourceSystem);
      const pairedSettlement = pair && entry.money?.kind === "ready" && entry.money.settlement !== undefined;
      const unexpectedPairSettlement = pair && !pairedSettlement && ledger.has(legacyM04OriginActionId(origin, "settlement"));
      const fields: [string, LegacyM04Effect][] = [[column, "obligation"]];
      if (table === "contas") fields.push(["ct_valorpago", "settlement"]);
      if (pairedSettlement || unexpectedPairSettlement) fields.push([column, "settlement"]);
      for (const [field, effect] of fields) {
        const action = legacyM04OriginActionId(origin, effect);
        const sourceEffect = sourceEffects.get(action);
        const dimensions = sourceEffect
          ? [table, field, digestM04(sourceEffect.account), sourceEffect.month, sourceEffect.status, sourceEffect.currency]
          : [table, field];
        // O par usa cc_valor como valor da obrigação e também como valor da baixa integral.
        if (pair && effect === "settlement") dimensions.push(effect);
        const group = JSON.stringify(dimensions);
        const actualLedger = ledger.get(action);
        let source: bigint | null = null;
        let preserved: bigint | null = null;
        if (!(unexpectedPairSettlement && effect === "settlement")) {
          try {
            const readCents = (value: unknown) => {
              if (value == null || typeof value === "string") return legacyM04MoneyToCents(value);
              throw new Error("legacy_m04_money_invalid");
            };
            source = readCents(row[field]);
            preserved = readCents(saved?.payload?.[field]);
            if (pair && unit.some((member) => readCents(extracted.get(m04OriginKey(member.origin))?.[field]) !== source
              || readCents(recordOf(member)?.payload?.[field]) !== source)) {
              preserved = null;
              unexplained++;
            }
          } catch {
            unexplained++;
            preserved = null;
          }
        }
        const imported = entry.money?.kind === "ready" && (!held || effect === "settlement") ? actualLedger ?? 0n : 0n;
        const history = !held && (!entry.money || entry.money.kind === "history") ? preserved ?? 0n : 0n;
        const retained = held ? preserved ?? 0n : 0n;
        if (source === null && imported === 0n && history === 0n && retained === 0n) continue;
        if ((source ?? 0n) !== imported + history + retained) unexplained++;
        const total = groups.get(group) ?? { source: 0n, imported: 0n, history: 0n, held: 0n };
        total.source += source ?? 0n;
        total.imported += imported;
        total.history += history;
        total.held += retained;
        groups.set(group, total);
      }
    }
  }
  return { unexplained, totals: [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([group, total]) => ({
    group, sourceCents: total.source.toString(), importedCents: total.imported.toString(),
    historicalCents: total.history.toString(), heldCents: total.held.toString(),
    differenceCents: (total.imported + total.history + total.held - total.source).toString(),
  })) };
}

type M04DestinationTotal = { readonly count: number; readonly cents: string; readonly withoutValue: number };
export type M04AccountDestinations = {
  readonly totals: Readonly<Record<"source" | "obligation" | "history" | "review", M04DestinationTotal>>;
  /** Contas para conferir à mão: só a chave do sistema antigo, o valor e o motivo. Nenhum dado de pessoa. */
  readonly review: readonly { readonly sourceKey: string; readonly cents: string | null; readonly motives: readonly string[] }[];
  /** Chaves das contas que foram ao histórico sem valor legível. Ficam só guardadas: não esperam conferência nem param a carga. */
  readonly historyWithoutValue: readonly string[];
  readonly balanced: boolean;
};

/**
 * Destino único de cada linha de `contas`: obrigação, histórico ou lista de conferência. Antes de gravar vale o plano da
 * carga; com o acervo relido, vale o que o banco segurou. A origem é somada à parte, e a falta de uma linha não fecha.
 */
export function reconcileM04AccountDestinations(
  { rows, prepared }: Pick<M04ArchiveProjectionInput, "rows"> & { readonly prepared: Pick<M04ArchivePlan, "units"> },
  archive?: readonly M04StoredBatchEvidence[],
): M04AccountDestinations {
  const empty = () => ({ count: 0, cents: 0n, withoutValue: 0 });
  const totals = { source: empty(), obligation: empty(), history: empty(), review: empty() };
  const add = (destination: keyof typeof totals, value: unknown): bigint | null => {
    let cents: bigint | null = null;
    try {
      cents = legacyM04MoneyToCents(retainedM04Text(value));
    } catch { /* Valor ilegível não soma: é contado à parte, nos dois lados. */ }
    const total = totals[destination];
    total.count += 1;
    if (cents === null) total.withoutValue += 1;
    else total.cents += cents;
    return cents;
  };
  const source = rows.contas ?? [];
  for (const { row } of source) add("source", row.ct_valor);

  const stored = archive && new Map(archive.map((row) => [m04OriginKey(row), row]));
  const seen = new Set<string>();
  const review: { sourceKey: string; cents: string | null; motives: string[] }[] = [];
  const historyWithoutValue: string[] = [];
  for (const { origin, record, issues, money } of prepared.units.flat()) {
    if (origin.table !== "contas") continue;
    const saved = stored?.get(m04OriginKey(origin));
    if (stored && !saved) continue;
    seen.add(origin.sourceKey);
    const planned = [...issues.flatMap(({ reason }) => m04RetentionReasons(reason)), ...(money?.kind === "hold" ? [money.motive] : [])];
    const waiting = (saved?.openRetentionReasons ?? saved?.retentionReasons ?? []).filter((reason) => reason !== "credencial_de_gateway");
    const value = (saved ? saved.payload : record.payload)?.ct_valor;
    if (money && money.kind !== "hold" && !planned.length && !waiting.length) {
      const read = add(money.kind === "ready" ? "obligation" : "history", value);
      if (money.kind === "history" && read === null) historyWithoutValue.push(origin.sourceKey);
      continue;
    }
    const cents = add("review", value);
    review.push({ sourceKey: origin.sourceKey, cents: cents === null ? null : cents.toString(), motives: [...new Set(waiting.length ? waiting : planned)].sort() });
  }
  const { source: read, obligation, history, review: listed } = totals;
  const balanced = seen.size === read.count
    && source.every(({ sourceKey }) => typeof sourceKey !== "string" || !sourceKey.trim() || seen.has(sourceKey))
    && obligation.count + history.count + listed.count === read.count
    && obligation.cents + history.cents + listed.cents === read.cents
    && obligation.withoutValue + history.withoutValue + listed.withoutValue === read.withoutValue;
  const byKey = (a: string, b: string) => a.localeCompare(b, "pt-BR", { numeric: true });
  const text = ({ count, cents, withoutValue }: typeof read) => ({ count, cents: cents.toString(), withoutValue });
  return {
    totals: { source: text(read), obligation: text(obligation), history: text(history), review: text(listed) },
    review: review.sort((a, b) => byKey(a.sourceKey, b.sourceKey)),
    historyWithoutValue: historyWithoutValue.sort(byKey),
    balanced,
  };
}

const M04_ACCOUNT_LEDGER_FIELDS: Readonly<Partial<Record<string, (row: M04StoredLedgerFields) => string | null | undefined>>> = {
  ct_emissao: ({ title }) => title?.issuedOn,
  ct_vencto: ({ title }) => title?.dueOn,
  ct_valor: ({ title }) => title?.amountCents,
  ct_pagto: ({ settlement }) => settlement === null ? null : settlement?.paidOn,
  ct_valorpago: ({ settlement }) => settlement === null ? null : settlement?.amountCents,
};

function m04CensusOriginValue(row: M04SourceRow["row"], field: ReturnType<typeof compileLegacyM04ColumnPlan>[number]) {
  const value = retainedM04Text(row[field.column]);
  if (field.destination === "structure_only") return value?.trim() ? value : null;
  if (field.table !== "contas" || (field.column !== "ct_valor" && field.column !== "ct_valorpago")) return value;
  try {
    return legacyM04MoneyToCents(value)?.toString() ?? null;
  } catch {
    return value;
  }
}

/** Lê o extrator e os valores relidos do acervo como lados distintos. */
export function produceM04BatchEvidence(
  input: Pick<M04ArchiveInput, "inventory" | "rows" | "sourceSystem"> & {
    readonly entries?: M04ReconciliationSnapshot["entries"];
  },
  archive: readonly M04StoredBatchEvidence[],
  money: M04ReconciliationSnapshot["money"] = { source: [], target: [] },
  ledger: readonly M04StoredLedgerFields[] = [],
): M04ReconciliationSnapshot {
  const plan = compileLegacyM04ColumnPlan(input.inventory);
  const byTable = new Map<string, M04StoredBatchEvidence[]>();
  const reasonCounts = new Map<string, number>();
  for (const row of archive) {
    const revisions = byTable.get(row.table) ?? [];
    revisions.push(row);
    byTable.set(row.table, revisions);
    for (const reason of new Set(row.retentionReasons)) {
      reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
    }
  }
  const source = plan.map((field) => {
    const { itemId, table, targetModel } = field;
    const rows = (input.rows[table] ?? []).filter(({ sourceKey }) => typeof sourceKey === "string" && sourceKey.trim());
    return { itemId, observations: rows.map(({ sourceKey, row }) => ({
      sourceSystem: input.sourceSystem, sourceKey, value: m04CensusOriginValue(row, field), destination: targetModel,
    })) };
  });
  const target = plan.flatMap(({ itemId, table, column, destination, targetModel }) => {
    const observations: M04CensusObservation[] = [];
    const readLedger = table === "contas" ? M04_ACCOUNT_LEDGER_FIELDS[column] : undefined;
    const observedLedgerKeys = new Set<string>();
    if (readLedger) {
      for (const row of ledger) {
        const value = readLedger(row);
        if (value === undefined) continue;
        observations.push({ sourceSystem: input.sourceSystem, sourceKey: row.sourceKey, value, destination: targetModel });
        observedLedgerKeys.add(row.sourceKey);
      }
    }
    for (const { sourceKey, payload } of byTable.get(table) ?? []) {
      if (!payload || observedLedgerKeys.has(sourceKey)) continue;
      if (destination === "structure_only" || Object.hasOwn(payload, column)) {
        observations.push({
          sourceSystem: input.sourceSystem, sourceKey,
          value: Object.hasOwn(payload, column) ? payload[column]! : null,
          destination: "HistoricalRecord",
        });
      }
    }
    return targetModel === "HistoricalRecord" || observations.length ? [{ itemId, observations }] : [];
  });
  const revisions = archive.filter(({ payload }) => payload !== undefined).map(({ table, sourceKey, payload }) =>
    JSON.stringify([table, sourceKey, Object.entries(payload!).sort(([a], [b]) => a.localeCompare(b))])).sort();
  return {
    inventory: input.inventory, entries: input.entries ?? legacyM04EntryInventory(), source, target, money,
    retentions: [...reasonCounts].sort(([a], [b]) => a.localeCompare(b)).map(([reason, count]) => ({ reason, count })),
    archiveIntegritySha256: digestM04(revisions),
  };
}

export function assertM04UnitPartition(
  units: readonly (readonly M04ArchiveEntry[])[],
  manifestTotal: number,
): void {
  const seen = new Set<string>();
  let read = 0;
  for (const unit of units) {
    for (const { origin } of unit) {
      const key = m04OriginKey(origin);
      if (seen.has(key)) throw new Error(`legacy_m04_unit_partition_invalid:${key}`);
      seen.add(key);
      read += 1;
    }
  }
  if (read !== manifestTotal) throw new Error("legacy_m04_unit_partition_invalid");
}

export function prepareM04Archive(
  tenantId: string,
  sourceSystem: string,
  batch: LegacyImportBatchIdentity,
  input: LegacyM04ProjectionInput,
  proveSource: M04ProveSource,
): M04ArchivePlan {
  const plan = compileLegacyM04ColumnPlan(input.inventory);
  for (const column of plan) {
    const structural = M04_STRUCTURAL_COLUMNS[column.table]?.includes(column.column) ?? false;
    if (structural !== (column.usage === "sempre_vazia")) {
      throw new Error(`legacy_m04_column_disposition_invalid:${column.itemId}`);
    }
  }
  const columnsByTable = new Map<string, Set<string>>();
  for (const { table, column } of plan) {
    const columns = columnsByTable.get(table) ?? new Set<string>();
    columns.add(column);
    columnsByTable.set(table, columns);
  }
  const entries = new Map<string, { entry: M04ArchiveEntry; pairKey?: string; pairHalf?: M04PairHalfInput }>();
  const classifications = input.financialClassifications === true ? planM04Classifications(input.rows) : undefined;
  const accountsAndParties = input.financialAccountsAndParties === true;
  const documents = new Map<string, number>();
  if (accountsAndParties) {
    for (const [table, prefix] of [["pessoas", "pe"], ["auto_socorro", "as"]] as const) {
      for (const { sourceKey, row } of input.rows[table] ?? []) {
        if (!isM04PartyActive(table, row) || m04Text(row[`${prefix}_apagado`], 1)?.toUpperCase() !== "N") continue;
        // O documento completado na ficha disputa com os do retrato: o mesmo CPF ou CNPJ em duas pessoas é conflito.
        const document = m04PartyDocument(row[`${prefix}_cpfcnpj`])
          ?? (table === "pessoas" ? proveSource({ tenantId, sourceSystem, batch, origin: { table, sourceKey }, row })?.partyCompletion?.document : undefined);
        if (document) documents.set(document, (documents.get(document) ?? 0) + 1);
      }
    }
  }
  const institutions = input.financialInstitutions === true
    ? composeM04InstitutionDecisions(input.rows.financeiras ?? [])
    : undefined;
  const pairBindings = new Map<string, string>();
  const pairHolds = new Set<string>();
  const halves = new Map((input.rows.conta_corrente ?? []).map(source => [source.sourceKey, source]));
  for (const [sourceKey, source] of halves) {
    const key = m04OriginKey({ table: "conta_corrente", sourceKey });
    const partnerKey = source.pair?.patioSourceKey === sourceKey
      ? source.pair.gestorSourceKey : source.pair?.patioSourceKey;
    const partner = partnerKey === undefined ? undefined : halves.get(partnerKey);
    if (!partner || !hasProvenM04Pair(source, partner)) {
      pairHolds.add(key);
      continue;
    }
    pairBindings.set(key, m04OriginKey({ table: "conta_corrente", sourceKey: partner.sourceKey }));
  }
  for (const table of Object.keys(input.rows).sort()) {
    const projectMoney = table === "contas" && input.financialMoney === true;
    for (const [index, raw] of (input.rows[table] ?? []).entries()) {
      const unprovenKey = projectMoney && (typeof raw.sourceKey !== "string" || !raw.sourceKey.trim());
      const source = unprovenKey ? {
        ...raw, sourceKey: "m04-unproven:" + digestM04([sourceSystem, batch.sourceSnapshot, table, index]),
      } : raw;
      const origin = { table, sourceKey: source.sourceKey };
      const proof = unprovenKey ? null : proveSource({ tenantId, sourceSystem, batch, origin, row: source.row });
      if ((!proof && !projectMoney) || [...source.sourceKey].length > 512) throw new Error(`legacy_m04_source_unproven:${table}`);
      const sourceProof = proof ?? {};
      const unknownColumn = Object.keys(source.row).some((column) => !columnsByTable.get(table)?.has(column));
      // Só o catálogo habilitado admite o identificador numérico. A prova e o
      // arquivo usam a linha original, inclusive os zeros de chaves textuais.
      const id = source.row.fn_id;
      const validateAsText = table === "financeiras" && institutions && typeof id === "number"
        && Number.isSafeInteger(id) && String(id) === source.sourceKey;
      const numericGatewayStatus = table === "conta_corrente" && source.row.cc_status_cod === 3;
      const validated = validateAsText ? { ...source, row: { ...source.row, fn_id: String(id) } }
        : numericGatewayStatus ? { ...source, row: { ...source.row, cc_status_cod: "3" } } : source;
      const { issues, missingReferences } = unknownColumn
        ? {
            issues: m04HoldDraft(table, legacyIssueKeyRef(sourceSystem, table, source.sourceKey), ["campo_desconhecido"]),
            missingReferences: [],
          }
        : projectM04Row(plan, sourceSystem, table, validated);
      // O vínculo do par prova a unidade de acervo. No modo monetário, a promoção aguarda a prova nominal.
      const pairIssues = (pairHolds.has(m04OriginKey(origin)) || (input.financialMoney && table === "conta_corrente"))
        ? m04HoldDraft(table, legacyIssueKeyRef(sourceSystem, table, source.sourceKey), ["par_incompleto"])
            .filter((draft) => !issues.some((issue) => issue.issueCode === draft.issueCode
              && issue.sourceKeyRef === draft.sourceKeyRef))
        : [];
      const payload = privateM04Payload(plan, table, source.row);
      const integritySha256 = digestM04(payload);
      const money: M04PreparedMoney | undefined = unknownColumn ? undefined
        : unprovenKey ? { kind: "hold", motive: "par_incompleto" }
        : projectMoney ? prepareM04Money(plan, origin, source.row, sourceProof)
        : input.financialMoney && (table === "atendimento_seguradora" || table === "veiculos_custo")
          // D-DONO-3012-CARGA-FINANCEIRA-SO-HISTORICO: estas fontes nunca geram dinheiro.
          ? { kind: "history" }
          : undefined;
      const record: LegacyHistoricalRecordInput = {
        sourceSystem,
        sourceTable: m04PrivateSourceTable(table),
        recordClass: "historical",
        periodState: "historical",
        businessDate: null,
        payloadSchemaVersion: m04ArchivePayloadVersion(table),
        attachments: [],
        sourceKey: `m04rev:${digestM04([sourceSystem, table, source.sourceKey, integritySha256])}`,
        payload,
        integritySha256,
        recordMaps: [],
      };
      entries.set(m04OriginKey(origin), {
        entry: {
          origin, record,
          // A conta que vai só para o histórico não deixa pendência de valor nem de vínculo: ela tem um destino só.
          issues: projectMoney && money?.kind === "history"
            ? issues.filter(({ reason }) => reason !== "m04_valor_invalido" && reason !== "m04_par_incompleto")
            // Custo somente histórico não exige vínculo operacional com veículo.
            : table === "veiculos_custo" && money?.kind === "history"
              ? issues.filter(({ reason }) => reason !== "m04_par_incompleto") : [...issues, ...pairIssues],
          missingReferences, money, yardSourceKey: sourceProof.yardSourceKey,
          ...(!unknownColumn && table === "financeiras" && institutions && { institution: institutions.get(source.sourceKey) }),
          ...(!unknownColumn && classifications?.has(m04OriginKey(origin)) && { classification: classifications.get(m04OriginKey(origin)) }),
          ...(!unknownColumn && accountsAndParties && { accountParty: planM04AccountParty(origin, source.row, sourceProof, documents) }),
        },
        pairKey: sourceProof.pair && m04OriginKey(sourceProof.pair),
        pairHalf: input.financialMoney && table === "conta_corrente" && source.pair
          ? { origin, row: source.row, pair: source.pair, proof } : undefined,
      });
    }
  }

  const bonds = new Map<string, Set<string>>();
  const bond = (left: string, right: string): void => {
    for (const [a, b] of [[left, right], [right, left]] as const) {
      const partners = bonds.get(a) ?? new Set<string>();
      partners.add(b);
      bonds.set(a, partners);
    }
  };
  for (const [key, partnerKey] of pairBindings) bond(key, partnerKey);
  const orderedKeys = [...entries.keys()].sort();
  for (const key of orderedKeys) {
    const { pairKey } = entries.get(key)!;
    if (pairKey === undefined) continue;
    const partner = entries.get(pairKey);
    if (key === pairKey || partner?.pairKey !== key) throw new Error("legacy_m04_pair_unproven");
    bond(key, pairKey);
  }
  if (accountsAndParties) {
    // Um banco pode referenciar uma financeira inserida neste mesmo lote, e a conta a pagar ou receber cita banco e pessoa:
    // quem é citado nasce antes.
    const turn = ({ institution, origin }: M04ArchiveEntry): number =>
      institution !== undefined ? 0 : input.financialMoney === true && origin.table === "contas" ? 2 : 1;
    orderedKeys.sort((left, right) => turn(entries.get(left)!.entry) - turn(entries.get(right)!.entry));
  }
  // Componentes conexos dos vínculos: exatamente duas origens = par comprovado em UMA unidade; mais de dois
  // membros = disputa — nenhum subconjunto pode ser escolhido sem descartar um vínculo comprovado.
  const componentOf = new Map<string, readonly string[]>();
  for (const key of orderedKeys) {
    if (componentOf.has(key) || !bonds.has(key)) continue;
    const component: string[] = [];
    const seen = new Set<string>();
    const stack = [key];
    while (stack.length > 0) {
      const current = stack.pop()!;
      if (seen.has(current)) continue;
      seen.add(current);
      component.push(current);
      for (const partnerKey of bonds.get(current) ?? []) if (!seen.has(partnerKey)) stack.push(partnerKey);
    }
    for (const member of component) componentOf.set(member, component);
  }
  // A origem disputada segue inteira no acervo, retida com motivo próprio (uma espera por origem), sem claim
  // e sem escolher canal. Uma obrigação individual do componente também perde sua projeção monetária.
  for (const key of orderedKeys) {
    const component = componentOf.get(key);
    if (component === undefined || component.length <= 2) continue;
    const found = entries.get(key)!;
    const { origin } = found.entry;
    const issues = found.entry.issues.filter(({ reason }) => reason !== "m04_par_incompleto");
    const drafts = m04HoldDraft(origin.table, legacyIssueKeyRef(sourceSystem, origin.table, origin.sourceKey), ["par_disputado"]);
    entries.set(key, { ...found, entry: { ...found.entry, money: undefined, issues: [...issues, ...drafts] } });
  }
  const units: M04ArchiveEntry[][] = [];
  const grouped = new Set<string>();
  for (const key of orderedKeys) {
    if (grouped.has(key)) continue;
    grouped.add(key);
    const component = componentOf.get(key);
    if (component !== undefined && component.length === 2) {
      // Par comprovado (canal A, canal D ou ambos de acordo): as duas origens na MESMA unidade, semente primeiro.
      const partnerKey = component[0] === key ? component[1]! : component[0]!;
      grouped.add(partnerKey);
      const first = entries.get(key)!;
      const second = entries.get(partnerKey)!;
      const halves = first.pairHalf && second.pairHalf ? [first.pairHalf, second.pairHalf] as const : null;
      const decision = halves ? decideM04PairCandidate(plan, ...halves) : null;
      const pairEntries = [first.entry, second.entry];
      const canPreparePair = pairEntries.every(({ missingReferences, issues }) => missingReferences.length === 0
        && issues.every(({ reason }) => reason === "m04_par_incompleto"))
        && (first.entry.yardSourceKey ?? null) === (second.entry.yardSourceKey ?? null);
      const ready = decision?.kind === "candidate" && halves && canPreparePair
        ? prepareM04PairMoney(decision, halves) : undefined;
      const history = decision?.kind === "history"
        ? { kind: "history" as const, confirmedPair: decision.origins, ...(decision.legacyGateway && { legacyGateway: true as const }) }
        : undefined;
      const money = ready ?? history;
      units.push(pairEntries.map((entry) => {
        if (!ready && decision?.kind !== "history") return entry;
        return {
          ...entry,
          issues: entry.issues.filter(({ reason }) => reason !== "m04_par_incompleto"),
          ...(money && entry.origin.sourceKey === money.confirmedPair[0].sourceKey && { money }),
        };
      }));
      continue;
    }
    // Origem sem vínculo, metade isolada/não recíproca (par_incompleto anexado na leitura) ou disputada
    // (par_disputado): unidade própria, preservada no acervo sem claim.
    units.push([entries.get(key)!.entry]);
  }
  // Verificação fail-closed ANTES de escrever: origem repetida ou faltando (lidas ≠ total do manifesto) recusa
  // o lote inteiro.
  assertM04UnitPartition(units, Object.values(input.manifest).reduce((total, count) => total + count, 0));
  if (input.financialMoney && !reconcileM04AccountDestinations({ rows: input.rows, prepared: { units } }).balanced) {
    throw new Error("legacy_m04_account_destination_unbalanced");
  }
  const archiveIdentity = digestM04([sourceSystem, units.map((unit) => unit.map(({ record, yardSourceKey, issues, missingReferences }) =>
    [record.sourceKey, yardSourceKey ?? null, issues, missingReferences]))]);
  const institutionIdentity = institutions
    ? digestM04([archiveIdentity, "financeiras", units.flatMap((unit) => unit.flatMap(({ institution }) => institution ? [institution] : []))])
    : archiveIdentity;
  const classificationIdentity = classifications
    ? digestM04([institutionIdentity, "financialClassifications", units.map((unit) => unit.map((entry) => entry.classification))])
    : institutionIdentity;
  const catalogIdentity = accountsAndParties
    ? digestM04([classificationIdentity, "financialAccountsAndParties", units.map((unit) => unit.map(({ accountParty }) => accountParty))])
    : classificationIdentity;
  const identity = input.financialMoney ? digestM04([catalogIdentity, "financialMoney", units.map((unit) =>
    unit.map(({ money }) => JSON.stringify(money, (_key, value) => typeof value === "bigint" ? value.toString() : value)))]) : catalogIdentity;
  return { units, initial: { identity, nextUnitIndex: 0, applied: 0, replayed: 0, retained: 0, divergent: 0 } };
}

/** Confere o pacote do extrator antes de abrir ou reabrir o lote. */
export function assertM04Manifest(input: LegacyM04ProjectionInput): void {
  const plan = compileLegacyM04ColumnPlan(input.inventory);
  const sources = new Set(plan.map(({ table }) => table));
  for (const [field, entries] of [["manifest", input.manifest], ["row", input.rows]] as const) {
    const names = Object.keys(entries ?? {});
    if (names.length !== sources.size || names.some((name) => !sources.has(name))) {
      throw new Error(`legacy_m04_${field}_sources`);
    }
  }

  for (const table of sources) {
    const rows = input.rows[table];
    const expected = input.manifest[table];
    if (!Array.isArray(rows) || !Number.isSafeInteger(expected) || rows.length !== expected) {
      throw new Error(`legacy_m04_source_count:${table}`);
    }
    const keys = new Set<string>();
    for (const source of rows) {
      const key = source?.sourceKey;
      if (typeof key !== "string" || !Object.hasOwn(source, "sourceKey") || key.trim().length === 0) {
        if (table === "contas" && input.financialMoney && source && typeof source.row === "object" && source.row !== null) continue;
        throw new Error(`legacy_m04_source_key_blank:${table}`);
      }
      if (keys.has(key) || (table === "contas" && input.financialMoney && key.startsWith("m04-unproven:"))) {
        throw new Error(`legacy_m04_source_key_duplicate:${table}`);
      }
      keys.add(key);
    }
  }
}

/** Projeta o acervo financeiro M04 no namespace privado e persiste a espera de linha sem referência mínima. */
export async function archiveLegacyM04(input: M04ArchiveInput, target: M04ArchiveTarget): Promise<M04ArchiveCounters> {
  const plan = compileLegacyM04ColumnPlan(input.inventory);
  const tablesInPlan = [...new Set(plan.map((column) => column.table))];
  const tables = new Map<string, MutableTableCounts>(tablesInPlan.map((sourceTable) => [
    sourceTable, { sourceTable, sourceKeys: [], preservedKeys: [], heldKeys: [] },
  ]));
  const sumRows: { readonly table: string; readonly amount: string | null; readonly isTest: boolean }[] = [];
  let archived = 0;
  let held = 0;
  let heldExisting = 0;

  for (const table of tablesInPlan) {
    const tableCounts = tables.get(table)!;
    for (const source of input.rows[table] ?? []) {
      const sourceKey = source.sourceKey;
      if (sourceKey.trim().length === 0) throw new Error(`legacy_m04_source_key_blank:${table}`);
      const sourceKeyRef = legacyIssueKeyRef(input.sourceSystem, table, sourceKey);
      const { issues: drafts, amount } = projectM04Row(plan, input.sourceSystem, table, source);
      const record = buildPrivateRecord(input.sourceSystem, table, sourceKey, source.row, plan);
      if (amount !== null) sumRows.push({ table, amount, isTest: false });
      await target.archive(record);
      archived += 1;
      tableCounts.sourceKeys.push(sourceKeyRef);
      for (const draft of drafts) {
        const outcome = await target.persistHold(draft);
        if (outcome.reused) heldExisting += 1;
        else held += 1;
      }
      (drafts.length > 0 ? tableCounts.heldKeys : tableCounts.preservedKeys).push(sourceKeyRef);
    }
  }

  return {
    archived,
    held,
    heldExisting,
    tables: tablesInPlan.map((sourceTable) => {
      const counts = tables.get(sourceTable)!;
      return {
        sourceTable,
        sourceKeys: Object.freeze(counts.sourceKeys),
        preservedKeys: Object.freeze(counts.preservedKeys),
        heldKeys: Object.freeze(counts.heldKeys),
      };
    }),
    sums: sumLegacyM04ByTable(sumRows),
  };
}

function projectM04Row(
  plan: ReturnType<typeof compileLegacyM04ColumnPlan>,
  sourceSystem: string,
  table: string,
  source: M04SourceRow,
): { issues: readonly LegacyImportIssueDraft[]; missingReferences: readonly string[]; amount: string | null } {
  const read = readLegacyM04Columns(plan, table, source.row);
  const motives: string[] = [];
  let amount: string | null = null;
  if (read.kind === "hold") {
    if (read.reason === "unknown_table" || read.reason === "unknown_column") {
      throw new Error(`legacy_m04_${read.reason}:${table}`);
    }
    motives.push(read.reason === "unexpected_structural_value" ? "campo_estrutural_preenchido" : "valor_invalido");
  } else {
    const moneyColumn = M04_MONEY_COLUMNS[table];
    const moneyValue = moneyColumn ? read.values[moneyColumn] : null;
    if (moneyValue != null) {
      try {
        legacyM04MoneyToCents(moneyValue);
        amount = moneyValue;
      } catch {
        motives.push("valor_invalido");
      }
    }
  }
  const missingReferences = m04MissingReferences(plan, table, source.row);
  if (missingReferences.length) motives.push("par_incompleto");
  const ref = legacyIssueKeyRef(sourceSystem, table, source.sourceKey);
  return { issues: m04HoldDraft(table, ref, motives), missingReferences, amount };
}

function buildPrivateRecord(
  sourceSystem: string,
  table: string,
  sourceKey: string,
  row: Readonly<Record<string, unknown>>,
  plan: ReturnType<typeof compileLegacyM04ColumnPlan>,
): LegacyHistoricalRecordInput {
  const columns = plan.filter((column) => column.table === table);
  const payload: Record<string, unknown> = {};
  const recordMaps: LegacyHistoricalRecordMapInput[] = [];
  for (const column of columns) {
    const value = row[column.column] ?? null;
    if (column.destination === "structure_only") continue; // campos estruturais vazios nunca entram no payload
    payload[column.column] = value;
    if (column.destination === "record_map" && typeof value === "string" && value.length > 0) {
      recordMaps.push({
        sourceTable: column.itemId,
        sourceKey: value,
        relationType: "1:N",
      });
    }
  }
  const canonical = JSON.stringify(Object.fromEntries(Object.entries(payload).sort(([left], [right]) => left.localeCompare(right))));
  return {
    sourceSystem,
    sourceTable: m04PrivateSourceTable(table),
    sourceKey,
    recordClass: "historical",
    periodState: "historical",
    branchId: null,
    businessDate: null,
    payload,
    payloadSchemaVersion: m04ArchivePayloadVersion(table),
    integritySha256: createHash("sha256").update(canonical, "utf8").digest("hex"),
    attachments: [],
    recordMaps,
  };
}

function m04MissingReferences(
  plan: ReturnType<typeof compileLegacyM04ColumnPlan>,
  table: string,
  row: Readonly<Record<string, unknown>>,
): string[] {
  const refs = M04_REFERENCE_COLUMNS[table];
  if (!refs || refs.length === 0) return [];
  const known = new Set(plan.filter((column) => column.table === table && column.destination !== "structure_only").map((column) => column.column));
  return refs.filter((column) => {
    if (!known.has(column)) return false; // referência fora da seleção F3v2: não é "falta" — chega como metadado (F2)
    const value = row[column];
    return value === null || value === undefined || typeof value !== "string" || value.trim() === "";
  });
}


export class M04OriginClaimConflict extends Error {
  constructor() {
    super("legacy_m04_origin_claim_conflict");
  }
}

export const LEGACY_M04_PAIR_CLAIM_ACTOR_ID = "ff985368-fe0d-52df-80b9-37a76d7bd46c";

type LegacyM04ClaimContext = {
  readonly origin: LegacyM04Origin;
  readonly effect: LegacyM04Effect;
  readonly sourceSnapshot: string;
  readonly transformerVersion: string;
  readonly actorUserId: string;
};

export function buildM04ClaimInput(input: LegacyM04ClaimContext) {
  const actionId = legacyM04OriginActionId(input.origin, input.effect);
  return { actionId, claimActorId: LEGACY_M04_PAIR_CLAIM_ACTOR_ID };
}

export type M04ResolvedMoney = {
  readonly tenantId: string;
  readonly origin: LegacyM04Origin;
  readonly sourceSnapshot: string;
  readonly transformerVersion: string;
  readonly actorUserId: string;
  readonly projection: M04MoneyProjection;
  readonly yardId?: string;
  readonly account: { id: string; currency: string };
  readonly party: { id: string; name: string };
  readonly correction?: { readonly previousCents: bigint; readonly predecessorChangeId?: string; readonly confirmedChangeId?: string };
  readonly settlement?: {
    readonly cents: bigint;
    /** D-DONO-3012: quanto faltou na conta que o sistema antigo quitou por valor menor. Registra-se; não se cobra nem entra no caixa. */
    readonly differenceCents?: bigint;
    readonly paidOn: string;
    /** Ausente quando o sistema antigo não registrou quem baixou: o pagamento fica sem autor. */
    readonly historicalAuthorId?: string;
    readonly paymentMethod: "cash" | "pix" | "boleto" | "card" | "transfer";
  };
};

const LEGACY_DIFFERENCE_REASON = "Diferença do sistema antigo";

/** Chamada apenas numa unidade já aberta. Um destino anterior só é reutilizado após conferir o claim. */
export async function applyLegacyM04Finance(
  ctx: FinancialUowContext,
  input: M04ResolvedMoney,
  mappedTitleId: string | undefined,
  mappedEntryId?: string,
) {
  const { tenantId, actorUserId, projection, account, party, settlement } = input;
  const { direction, cents, issueDate, dueDate, document } = projection;
  if (cents <= 0n || cents > BigInt(MAX_AMOUNT_CENTAVOS)
    || (direction !== "receivable" && direction !== "payable")
    || !m04FinancialDay(issueDate) || !m04FinancialDay(dueDate)
    || (settlement && (!m04FinancialDay(settlement.paidOn)
      || !["cash", "pix", "boleto", "card", "transfer"].includes(settlement.paymentMethod)))) {
    return { kind: "hold", motive: "valor_invalido" } as const;
  }
  const difference = settlement?.differenceCents ?? 0n;
  if (difference !== 0n && (difference < 0n || settlement!.cents + difference !== cents)) return { kind: "hold", motive: "valor_invalido" } as const;
  const legacyDifference = difference === 0n ? {} : {
    abatementAmount: Number(difference) / 100, abatementReason: LEGACY_DIFFERENCE_REASON, abatementOrigin: "legacy" as const,
  };
  const { actionId, claimActorId } = buildM04ClaimInput({ ...input, effect: "obligation" });
  const fingerprint = (amount: bigint) => digestM04([direction, amount.toString(), account.id, account.currency, party.id,
    issueDate, dueDate, document ?? null, ...(input.yardId ? [input.yardId] : [])]);
  const competencia = issueDate.slice(0, 7);
  const settlementActionId = buildM04ClaimInput({ ...input, effect: "settlement" }).actionId;
  const settlementPeriod = settlement?.paidOn.slice(0, 7);
  const prior = await ctx.launches.findByKey(tenantId, claimActorId, actionId);
  if (prior || mappedTitleId) {
    if (!prior || !mappedTitleId) return { kind: "hold", motive: "destino_previo_sem_claim" } as const;
    const title = await ctx.titles.findById(tenantId, mappedTitleId);
    if (!title || title.deletedAt || title.launchId !== prior.id) {
      return { kind: "hold", motive: "destino_previo_sem_claim" } as const;
    }
    if (title.status === "cancelled") {
      return { kind: "hold", motive: "estorno_ou_cancelamento_de_origem_promovida" } as const;
    }
    const initialCents = BigInt(Math.round(prior.totalAmount * 100));
    if (fingerprint(initialCents) !== prior.requestFingerprint
      || title.accountId !== account.id || title.partyId !== party.id
      || title.competencia !== competencia || title.dueDate.toISOString().slice(0, 10) !== dueDate
      || (input.origin.members.length === 2 && (title.yardId ?? undefined) !== input.yardId)
      || (title.document ?? undefined) !== document) {
      return { kind: "hold", motive: "ajuste_sem_predecessor" } as const;
    }
    const current = BigInt(Math.round(title.amount * 100));
    const paid = BigInt(Math.round(title.paidAmount * 100));
    const correction = input.correction;
    const entry = mappedEntryId ? await ctx.entries.findById(tenantId, mappedEntryId) : undefined;
    if (mappedEntryId && (!entry || entry.titleId !== title.id || entry.clientActionId !== settlementActionId || entry.deletedAt)) {
      return { kind: "hold", motive: "destino_previo_sem_claim" } as const;
    }
    if (entry) {
      if (!settlement || current !== cents || paid < settlement.cents || Math.round(entry.amount * 100) !== Number(settlement.cents)
        || entry.accountId !== account.id || (entry.createdBy ?? undefined) !== settlement.historicalAuthorId
        || entry.paymentMethod !== settlement.paymentMethod || entry.occurredAt.toISOString().slice(0, 10) !== settlement.paidOn) {
        return { kind: "hold", motive: "caixa_ja_efetivado" } as const;
      }
      const recorded = await ctx.abatements.findActiveBySettlementEntry(tenantId, entry.id);
      if (BigInt(Math.round((recorded?.amount ?? 0) * 100)) !== difference || (recorded && recorded.origin !== "legacy")) {
        return { kind: "hold", motive: "caixa_ja_efetivado" } as const;
      }
      return { kind: "replayed", titleId: title.id, entryId: entry.id } as const;
    }
    // O mesmo valor nao confirma um comprovante ainda nao aplicado.
    if (current === cents && correction && !correction.confirmedChangeId && correction.previousCents !== current) {
      return { kind: "hold", motive: "predecessor_superado" } as const;
    }

    if (current !== cents) {
      if (paid !== 0n || settlement) return { kind: "hold", motive: "caixa_ja_efetivado" } as const;
      if (!correction) return { kind: "hold", motive: "ajuste_sem_predecessor" } as const;
      if (correction.confirmedChangeId || correction.previousCents !== current) {
        return { kind: "hold", motive: "predecessor_superado" } as const;
      }
      try {
        const change = await applyM04OriginAdjustment(ctx, {
          tenantId, titleId: title.id, competencia, actorUserId,
          previous: current, next: cents, predecessorChangeId: correction.predecessorChangeId,
        });
        return change ? { kind: "adjusted", ...change } as const : { kind: "hold", motive: "predecessor_superado" } as const;
      } catch (error) {
        if (error instanceof Error && "reason" in error && error.reason === "period_closed") {
          return { kind: "hold", motive: "periodo_fechado" } as const;
        }
        throw error;
      }
    }
    if (settlement && settlementPeriod) {
      if (paid !== 0n) return { kind: "hold", motive: "caixa_ja_efetivado" } as const;
      if (settlement.cents <= 0n || settlement.cents > current) return { kind: "hold", motive: "sobrepagamento" } as const;
      try {
        await assertTitlePaymentPeriodInUnit(ctx, settlementPeriod);
      } catch (error) {
        if (error instanceof Error && "reason" in error && error.reason === "period_closed") {
          return { kind: "hold", motive: "periodo_fechado" } as const;
        }
        throw error;
      }
      const locked = await ctx.titles.findByIdForUpdate(tenantId, title.id);
      if (!locked || locked.deletedAt || locked.status !== "open" || locked.accountId !== account.id
        || locked.paidAmount !== 0 || locked.abatementAmount !== 0 || Math.round(locked.amount * 100) !== Number(current)) {
        return { kind: "hold", motive: "caixa_ja_efetivado" } as const;
      }
      const newEntry = await applyTitlePaymentInUnit(ctx, {
        tenantId, userId: settlement.historicalAuthorId, title: locked, account, amount: Number(settlement.cents) / 100, ...legacyDifference,
        direction: direction === "receivable" ? "in" : "out", paymentMethod: settlement.paymentMethod,
        occurredAt: new Date(settlement.paidOn + "T00:00:00.000Z"), competencia: settlementPeriod,
        clientActionId: settlementActionId,
      });
      return { kind: "settled", titleId: title.id, entryId: newEntry.id } as const;
    }
    return { kind: "replayed", titleId: title.id } as const;
  }

  if (mappedEntryId) return { kind: "hold", motive: "destino_previo_sem_claim" } as const;
  if (settlement && (settlement.cents <= 0n || settlement.cents > cents)) {
    return { kind: "hold", motive: "sobrepagamento" } as const;
  }
  try {
    for (const period of [...new Set([competencia, ...(settlementPeriod ? [settlementPeriod] : [])])].sort()) {
      await assertTitlePaymentPeriodInUnit(ctx, period);
    }
  } catch (error) {
    if (error instanceof Error && "reason" in error && error.reason === "period_closed") {
      return { kind: "hold", motive: "periodo_fechado" } as const;
    }
    throw error;
  }

  const amount = Number(cents) / 100;
  const launch = await ctx.launches.claim({
    tenantId, direction, installmentsCount: 1, totalAmount: amount, currency: account.currency,
    createdBy: claimActorId, clientActionId: actionId, requestFingerprint: fingerprint(cents),
  });
  if (!launch) throw new M04OriginClaimConflict();
  const title = await ctx.titles.create({
    tenantId, direction, partyType: direction === "receivable" ? "customer" : "supplier",
    partyId: party.id, partyName: party.name, document, amount, currency: account.currency, yardId: input.yardId,
    issueDate: new Date(issueDate + "T00:00:00.000Z"), dueDate: new Date(dueDate + "T00:00:00.000Z"),
    status: "open", competencia, accountId: account.id, launchId: launch.id,
    installmentNumber: 1, installmentTotal: 1, createdBy: actorUserId, updatedBy: actorUserId,
  });
  await ctx.titleChanges.record({
    tenantId, titleId: title.id, kind: "launched", actorUserId,
    changes: { launchId: launch.id, amount, dueDate, installmentNumber: 1, installmentTotal: 1 },
  });
  if (!settlement || !settlementPeriod) return { kind: "applied", titleId: title.id } as const;
  const entry = await applyTitlePaymentInUnit(ctx, {
    tenantId, userId: settlement.historicalAuthorId, title, account, amount: Number(settlement.cents) / 100, ...legacyDifference,
    direction: direction === "receivable" ? "in" : "out", paymentMethod: settlement.paymentMethod,
    occurredAt: new Date(settlement.paidOn + "T00:00:00.000Z"), competencia: settlementPeriod,
    clientActionId: settlementActionId,
  });
  return { kind: "applied", titleId: title.id, entryId: entry.id } as const;
}


export type M04PreparedMoney =
  | { readonly kind: "history"; readonly confirmedPair?: readonly [M04Origin, M04Origin]; readonly legacyGateway?: true }
  | { readonly kind: "hold"; readonly motive: string }
  | {
      readonly kind: "ready";
      readonly projection: M04MoneyProjection;
      readonly revision?: NonNullable<M04SourceProof["revisionProof"]>;
      readonly confirmedPair?: readonly [M04Origin, M04Origin];
      readonly settlement?: Omit<NonNullable<M04ResolvedMoney["settlement"]>, "historicalAuthorId"> & { readonly author?: M04Origin };
    };

function prepareM04PairMoney(
  candidate: Extract<M04PairCandidateDecision, { kind: "candidate" }>,
  halves: readonly [M04PairHalfInput, M04PairHalfInput],
): (Extract<M04PreparedMoney, { kind: "ready" }> & { confirmedPair: typeof candidate.origins }) | undefined {
  const [first, second] = halves;
  const account = first.proof?.accountProducer;
  const party = first.proof?.pairParty;
  const issueDate = m04FinancialDay(candidate.values.cc_emissao);
  const dueDate = m04FinancialDay(candidate.values.cc_vencto);
  if (account?.table !== "bancos" || !account.sourceKey.trim()
    || second.proof?.accountProducer?.table !== account.table
    || second.proof.accountProducer.sourceKey !== account.sourceKey
    || party?.table !== "pessoas" || !party.sourceKey.trim()
    || second.proof?.pairParty?.table !== party.table || second.proof.pairParty.sourceKey !== party.sourceKey
    || !issueDate || !dueDate || second.row.cc_emissao !== first.row.cc_emissao
    || second.row.cc_vencto !== first.row.cc_vencto) return undefined;

  const a = first.proof?.settlementProof;
  const b = second.proof?.settlementProof;
  let settlement;
  if (candidate.entry) {
    const paidOn = m04FinancialDay(candidate.entry.occurredAt);
    if (!paidOn || a?.author?.table !== "usuarios" || !a.author.sourceKey.trim()
      || b?.author?.table !== a.author.table || b.author.sourceKey !== a.author.sourceKey
      || !a.paymentMethod || b.paymentMethod !== a.paymentMethod || first.row.cc_tipo_docto !== second.row.cc_tipo_docto) return undefined;
    settlement = { ...a, paymentMethod: a.paymentMethod, paidOn, cents: candidate.entry.cents };
  } else if (a || b) {
    return undefined;
  }
  return {
    kind: "ready",
    confirmedPair: candidate.origins,
    projection: {
      direction: "receivable",
      cents: candidate.cents,
      accountSourceKey: account.sourceKey,
      partySourceKey: party.sourceKey,
      issueDate,
      dueDate,
    },
    ...(settlement && { settlement }),
  };
}

/** Situação que a conta tem no ERP depois da carga. */
export function m04MoneyStatus({ projection, settlement }: Extract<M04PreparedMoney, { kind: "ready" }>): "open" | "paid" | "partially_paid" {
  if (!settlement) return "open";
  return settlement.cents + (settlement.differenceCents ?? 0n) === projection.cents ? "paid" : "partially_paid";
}

/** Régua única de `contas`: a carga e o retrato da conferência decidem aqui o que está aberto, pago ou em espera. */
export function prepareM04Money(
  plan: ReturnType<typeof compileLegacyM04ColumnPlan>, origin: M04Origin,
  row: M04SourceRow["row"], proof: M04SourceProof,
): M04PreparedMoney {
  const candidate = decideM04AccountCandidate(plan, origin, row, proof);
  if (candidate.kind !== "candidate") return candidate;
  const projection = buildM04MoneyProjection(candidate);
  if (!projection) return { kind: "hold", motive: "valor_invalido" };
  const values = candidate.values;
  let paid: bigint | null;
  try {
    paid = legacyM04MoneyToCents(values.ct_valorpago);
    const fee = legacyM04MoneyToCents(values.ct_taxa);
    if (fee !== null && fee !== 0n) return { kind: "hold", motive: "caixa_ja_efetivado" };
  } catch {
    return { kind: "hold", motive: "valor_invalido" };
  }
  if (!values.ct_pagto && (paid === null || paid === 0n) && values.ct_quitado !== "S" && !proof.settlementProof) {
    return { kind: "ready", projection, revision: proof.revisionProof };
  }
  const paidOn = m04FinancialDay(values.ct_pagto);
  if (!paidOn || paid === null || paid <= 0n) return { kind: "hold", motive: "valor_invalido" };
  if (paid > projection.cents) return { kind: "hold", motive: "sobrepagamento" };
  const proofOfPayment = proof.settlementProof;
  // 4: sem autor na conta, entra paga e sem autor. Autor escrito precisa de prova, e a prova não inventa um.
  const author = values.ct_baixado_por?.trim() ? values.ct_baixado_por : undefined;
  if (!proofOfPayment && !author) return { kind: "hold", motive: "forma_pagamento_a_confirmar" };
  if (!proofOfPayment || proofOfPayment.author?.sourceKey !== author) return { kind: "hold", motive: "autor_baixa_ausente" };
  const { paymentMethod } = proofOfPayment;
  if (!paymentMethod) return { kind: "hold", motive: "forma_pagamento_a_confirmar" };
  // D-DONO-3012: a quitada paga a menor entra quitada, com a diferença registrada. A aberta paga em parte não muda.
  const differenceCents = values.ct_quitado?.trim().toUpperCase() === "S" ? projection.cents - paid : 0n;
  return { kind: "ready", projection, settlement: {
    paidOn, cents: paid, ...(differenceCents > 0n && { differenceCents }), ...proofOfPayment, paymentMethod,
  } };
}
