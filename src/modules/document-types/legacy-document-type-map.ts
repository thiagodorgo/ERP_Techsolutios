import { isDocumentTypePaymentMethod, type DocumentTypePaymentMethod } from "./document-types.types.js";

// B-LEG-M12-03 — carregador do mapa das formas legadas (tipo_docto do sistema velho) para os 6 meios
// fixos do ERP (FinancialEntry.payment_method). O mapa de siglas é o APROVADO na decisão 3 (recomendação
// A), medido em F3v2/mapa-dinheiro.csv:96: PX→pix, BL→boleto, CC/CD/CF→card, CH→check. BN saiu do mapa em 30/12:
// o cadastro medido diz "Bonificação", não boleto. As demais siglas (BN, CN, DC, DN, DP, FT, PR, VA) não têm correspondência confirmada e vão para a área de espera,
// nunca para um meio inventado. Os VALORES reais das 14 formas só são lidos na virada
// (D-MIG-BANCO-SO-NA-VIRADA); este carregador é exercitado com dados INVENTADOS
// (legacy-document-type-fixture.ts) e será invocado pelo importador do M14 quando os valores reais chegarem.

export type LegacyDocumentTypeInput = {
  // dc_id do sistema velho (1..14). NÃO é o id do ERP — vira LegacyRecordMap.legacy_code no M14.
  readonly legacyId: number;
  // dc_codigo — chave de negócio do cadastro (int NOT NULL no velho). Preservado no DocumentType.code.
  readonly code: number;
  // dc_descricao (varchar(30)) — nome da forma como aparece nas telas.
  readonly description: string;
  // dc_sigla (char(2)) — a chave que resolve o mapa (PX, BL, CC, CH, …).
  readonly shortName: string;
  // dc_empresa — organização dona no velho. Preservada SÓ para o carregador; o tenant real vem dos
  // claims do ator autenticado na carga (nunca de *_empresa — regra 5 do método).
  readonly companyId?: number;
  // dc_apagado ('S' = excluído lógico). Forma apagada vira histórico (não aparece em lançamento novo).
  readonly deleted?: boolean;
};

export type LegacyDocumentTypeMappingStatus = "matched" | "unmatched" | "deleted";

export type LegacyDocumentTypeMapping = {
  readonly input: LegacyDocumentTypeInput;
  readonly paymentMethod: DocumentTypePaymentMethod | null;
  readonly status: LegacyDocumentTypeMappingStatus;
};

// Mapa de sigla → meio aprovado (F3v2/mapa-dinheiro.csv:96). Somente correspondências confirmadas;
// qualquer outra sigla → null (área de espera), nunca um meio inventado.
const DOCUMENT_TYPE_SIGLA_TO_PAYMENT_METHOD: Readonly<Record<string, DocumentTypePaymentMethod>> = {
  PX: "pix",
  BL: "boleto",
  CC: "card",
  CD: "card",
  CF: "card",
  CH: "check",
};

export function normalizeLegacyShortName(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function mapLegacyDocumentTypeShortName(shortName: string): DocumentTypePaymentMethod | null {
  const normalized = normalizeLegacyShortName(shortName);
  if (!normalized) return null;
  return DOCUMENT_TYPE_SIGLA_TO_PAYMENT_METHOD[normalized] ?? null;
}

// Baixa das contas antigas: a tradução certa é a do NOME gravado no cadastro do próprio retrato, nas formas que a
// decisão 3 do M12 nomeia (dinheiro, PIX, boleto, cartão, transferência e cheque). A sigla sozinha não basta aqui: no
// cadastro medido em 30/12, BN é "Bonificação". Nome fora da lista volta null e a conta vai para a lista.
const DOCUMENT_TYPE_NAME_TO_PAYMENT_METHOD: Readonly<Record<string, DocumentTypePaymentMethod>> = {
  DINHEIRO: "cash",
  PIX: "pix",
  BOLETO: "boleto",
  "CARTAO DE CREDITO": "card",
  "CARTAO DE DEBITO": "card",
  TRANSFERENCIA: "transfer",
  // D-DONO-3012-CARGA-QUITADA-A-MENOR-E-DEBITO: a conta paga por débito em conta entra como transferência.
  "DEBITO EM CONTA": "transfer",
  CHEQUE: "check",
};

export function legacyPaymentMethodByName(name: string): DocumentTypePaymentMethod | null {
  const normalized = normalizeLegacyShortName(name);
  return Object.hasOwn(DOCUMENT_TYPE_NAME_TO_PAYMENT_METHOD, normalized) ? DOCUMENT_TYPE_NAME_TO_PAYMENT_METHOD[normalized]! : null;
}

export function mapLegacyDocumentType(input: LegacyDocumentTypeInput): LegacyDocumentTypeMapping {
  const paymentMethod = mapLegacyDocumentTypeShortName(input.shortName);
  if (paymentMethod === null) {
    // Sem correspondência confirmada → área de espera, nunca chuta meio (nem apagado).
    return { input, paymentMethod: null, status: "unmatched" };
  }
  return input.deleted === true
    ? { input, paymentMethod, status: "deleted" }
    : { input, paymentMethod, status: "matched" };
}

export function mapLegacyDocumentTypes(inputs: readonly LegacyDocumentTypeInput[]): readonly LegacyDocumentTypeMapping[] {
  return inputs.map(mapLegacyDocumentType);
}

// O M14 consome as linhas "matched": cria um DocumentType ativo (name=description, short_name=sigla,
// payment_method=meio) e grava a correspondência no LegacyRecordMap. "unmatched" vai para a área de
// espera da migração; "deleted" vai para o histórico (is_active=false, nunca em lançamento novo) e
// CARREGA o meio derivado da sigla — document_types.payment_method é NOT NULL, e meio não é chutado:
// apagado sem sigla reconhecível cai em "unmatched" (área de espera).
export function partitionLegacyDocumentTypes(mappings: readonly LegacyDocumentTypeMapping[]): {
  readonly matched: readonly LegacyDocumentTypeMapping[];
  readonly unmatched: readonly LegacyDocumentTypeMapping[];
  readonly deleted: readonly LegacyDocumentTypeMapping[];
} {
  return {
    matched: mappings.filter((mapping) => mapping.status === "matched"),
    unmatched: mappings.filter((mapping) => mapping.status === "unmatched"),
    deleted: mappings.filter((mapping) => mapping.status === "deleted"),
  };
}

// Guard de sanidade do carregador: todo meio derivado é um dos 6 meios FIXOS do ERP (nunca um
// app-code livre). É exercitado no teste do mapa com a fixture inventada.
export function assertMappedPaymentMethodsValid(mappings: readonly LegacyDocumentTypeMapping[]): void {
  for (const mapping of mappings) {
    if (mapping.paymentMethod !== null && !isDocumentTypePaymentMethod(mapping.paymentMethod)) {
      throw new Error(`Legacy document type mapped to invalid payment method: ${mapping.paymentMethod}`);
    }
  }
}
