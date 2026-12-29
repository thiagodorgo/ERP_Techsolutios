import type { LegacyImportIssueSeverity } from "../legacy-import-issues.types.js";

export type LegacyIssueClass = LegacyImportIssueSeverity | "reject";

type ClassesByCode = Readonly<Record<string, LegacyIssueClass>>;
type ClassesByReason = Readonly<Record<string, ClassesByCode>>;
type IssuePolicy = Readonly<Record<string, ClassesByReason>>;

// Origem → motivo de classificação → código. Motivos discriminam casos com o mesmo código.
// O produtor mantém o texto exibido e decide quando o caso é só de relatório ou não gera pendência.
export const LEGACY_ISSUE_POLICY: IssuePolicy = {
  m08: {
    comprador_em_branco_leilao_com_saida_no_legado: { COMPRADOR_LEILAO_COM_SAIDA: "info" },
    comprador_em_branco_leilao_sem_saida_no_legado: { NO_EXIT_DATE: "review" },
    ficha_adicional_sem_veiculo_no_legado: { ORPHAN_PARENT: "review" },
    sem_veiculo: { ORPHAN_PARENT: "info" },
    sem_proprietario_no_antigo: { PESSOA_SEM_NOME: "review" },
    documento_vazio_no_legado: { DOCUMENTO_INVALIDO: "review" },
    documento_invalido_no_legado: { DOCUMENTO_INVALIDO: "review" },
    documento_com_formato_de_outro_campo: { DOCUMENTO_COM_FORMATO_DE_OUTRO_CAMPO: "review" },
    pessoa_sem_nome_no_legado: { PESSOA_SEM_NOME: "review" },
    papel_pessoa_nao_classificado_no_legado: { UNKNOWN_CODE: "review" },
    procurador_sem_dados_no_legado: { PROCURADOR_SEM_DADOS: "review" },
    papel_em_branco_no_legado: { PESSOA_SEM_NOME: "review" },
    conta_bancaria_legado_a_confirmar: {
      CONTA_BANCARIA_A_CONFIRMAR: "blocking",
    },
    cidade_suspeita_no_legado: { MEDICAO_MISTURADA: "review" },
    organizacao_sem_depara_aprovado: { ORPHAN_PARENT: "reject" },
    organizacao_sem_depara_informado: { ORPHAN_PARENT: "review" },
    organizacao_codigo_zero: { ORPHAN_PARENT: "review" },
    fone_com_texto_no_legado: { FONE_COM_TEXTO: "review" },
    email_invalido_no_legado: { EMAIL_INVALIDO: "review" },
    transportador_sem_email_no_legado: { EMAIL_INVALIDO: "review" },
    condutor_papel_ambiguo_no_legado: { CONDUTOR_PAPEL_AMBIGUO: "review" },
    mesmo_documento_nomes_diferentes: { DUPLICATE_PERSON: "review" },
    veiculo_inexistente_no_legado: { ORPHAN_PARENT: "review" },
    tabela_sem_uso_no_codigo: { TABELA_SEM_USO_NO_CODIGO: "info" },
  },
  m01: {
    sem_data_saida_fisica: { NO_EXIT_DATE: "review" },
    fora_da_lista_em_patio: { NO_EXIT_DATE: "review" },
    leiloado_no_antigo_aguarda_ato_de_venda: { AMBIGUOUS_OPEN_STATE: "review" },
    saida_registrada_com_situacao_aberta: { AMBIGUOUS_OPEN_STATE: "review" },
    entrada_nao_confirmada: { AMBIGUOUS_OPEN_STATE: "review" },
    marca_exclusao_indefinida: { AMBIGUOUS_OPEN_STATE: "review" },
    excluido_com_dinheiro: { AMBIGUOUS_OPEN_STATE: "review" },
    placa_fora_do_formato: { AMBIGUOUS_OPEN_STATE: "review" },
    placa_repetida: { AMBIGUOUS_OPEN_STATE: "review" },
    possivel_saida: { AMBIGUOUS_OPEN_STATE: "review" },
    em_transito_antigo: { AMBIGUOUS_OPEN_STATE: "review" },
    situacao_antiga_7: { AMBIGUOUS_OPEN_STATE: "review" },
    situacao_antiga_9: { AMBIGUOUS_OPEN_STATE: "review" },
    situacao_antiga_12: { AMBIGUOUS_OPEN_STATE: "review" },
    situacao_antiga_15: { AMBIGUOUS_OPEN_STATE: "review" },
    situacao_antiga_16: { AMBIGUOUS_OPEN_STATE: "review" },
    patio_nao_mapeado: { ORPHAN_PARENT: "review" },
    perfil_nao_mapeado: { ORPHAN_PARENT: "review" },
    origem_nao_mapeada: { ORPHAN_PARENT: "review" },
    filial_nao_mapeada: { ORPHAN_PARENT: "review" },
    perfil_regime_invalido: { ORPHAN_PARENT: "review" },
    data_saida_invalida: { DATE_IMPOSSIBLE: "review" },
    registro_de_teste: { TEST_ROW: "info" },
  },
  m02: {
    data_vistoria_invalida: { DATE_IMPOSSIBLE: "review" },
    hora_vistoria_invalida: { DATE_IMPOSSIBLE: "review" },
    veiculo_inexistente: { ORPHAN_PARENT: "review" },
    veiculo_em_espera: { ORPHAN_PARENT: "review" },
    veiculo_ausente: { ORPHAN_PARENT: "review" },
    sentido_vistoria_invalido: { UNKNOWN_CODE: "review" },
    quilometragem_invalida: { UNKNOWN_CODE: "review" },
    item_vistoria_fora_do_vocabulario: { UNKNOWN_CODE: "review" },
  },
  "m02-midia": {
    arquivo_ausente: { MISSING_MEDIA: "review" },
    arquivo_indispensavel_ausente_na_virada: { MISSING_MEDIA: "blocking" },
    contador_de_foto_invalido: { MISSING_MEDIA: "reject" },
  },
  m05: {
    "Falta definir recebedor: regra de repasse do pátio não cadastrada.": { M05_E07: "blocking" },
    "Percentual antigo inválido exige conferência.": { M05_E06: "blocking" },
    "Perfil fiscal do pátio ausente, ambíguo ou divergente do legado.": { M05_E06: "blocking" },
    "Percentual antigo zero ou vazio com pagamento exige conferência.": { M05_E01: "blocking" },
    "Linha de teste preservada no acervo e fora dos totais financeiros.": { M05_E02: "info" },
    matricula_de_teste: { M05_E02: "info" },
    "Correspondência de pátio ausente.": { M05_E04: "review" },
    "Correspondência de pessoa ausente.": { M05_E04: "review" },
    "Soma histórica do split diverge de 100%.": { M05_E03: "review" },
    "Percentual de pessoa é apenas histórico.": { M05_E05: "review" },
    "Percentual de split histórico inválido.": { M05_E06: "blocking" },
  },
  m10: {
    "Credencial de pagamento antigo removida do acervo; o valor original não é preservado no arquivo.": { CREDENTIAL_REMOVED: "info" },
  },
  comum: {
    "Linha de teste preservada e excluída dos totais.": { TEST_ROW: "info" },
    "Data inválida preservada para decisão humana.": { DATE_IMPOSSIBLE: "review" },
    "Situação de abertura ambígua preservada para revisão.": { AMBIGUOUS_OPEN_STATE: "review" },
  },
  cidades: {
    "cid_cod vazio sem nome+UF exatos no catálogo IBGE; original preservado para decisão.": { GEOGRAPHIC_EMPTY_CODE: "review" },
    "grafia divergente com código de origem; a sugestão nunca vira escrita.": { GEOGRAPHIC_NAME_MISMATCH: "review" },
  },
  uf_atendida: {
    "UF atendida sem canônica no catálogo IBGE.": { GEOGRAPHIC_EXTRA_UF: "review" },
  },
};

function ownEntry<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

/** A classe "reject" indica que o produtor deve interromper antes de gravar. */
export function issueSeverity(origin: string, code: string, reason: string): LegacyIssueClass {
  // issueForHeldGeography inclui a sigla presente no texto, sem mudar o motivo da classificação.
  const reasonKey = origin === "uf_atendida"
    && code === "GEOGRAPHIC_EXTRA_UF"
    && /^UF atendida "[\s\S]+" sem canônica no catálogo IBGE\.(?![\s\S])/.test(reason)
    ? "UF atendida sem canônica no catálogo IBGE."
    : reason;
  const byReason = ownEntry(LEGACY_ISSUE_POLICY, origin);
  const byCode = ownEntry(byReason, reasonKey);
  const entry = ownEntry(byCode, code);
  if (entry === undefined) throw new Error("legacy_issue_unclassified");
  return entry;
}
