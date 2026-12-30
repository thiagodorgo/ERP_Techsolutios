// B-LEG-M14-08 — rótulos PT-BR do arquivo do sistema antigo e da área de espera. A UI nunca mostra o código interno
// (§3 do contrato): o valor desconhecido cai num rótulo neutro, nunca no código cru.
import type { LegacyImportIssue } from "./legacy-archive.types";

export const LEGACY_RECORD_CLASS_LABELS: Readonly<Record<string, string>> = {
  work: "Em trabalho",
  historical: "Histórico",
  both: "Trabalho e histórico",
  test: "Teste do sistema antigo",
  structure_only: "Só estrutura",
};

export const LEGACY_PERIOD_STATE_LABELS: Readonly<Record<string, string>> = {
  open: "Aberto",
  closed: "Fechado",
  undetermined: "Indeterminado",
  historical: "Histórico",
};

export const LEGACY_HOLD_SEVERITY_LABELS: Readonly<Record<LegacyImportIssue["severity"], string>> = {
  blocking: "Bloqueante",
  review: "Revisão",
  info: "Informativa",
};

export const LEGACY_HOLD_STATE_LABELS: Readonly<Record<LegacyImportIssue["state"], string>> = {
  open: "Aberta",
  resolved: "Resolvida",
  accepted: "Aceita no arquivo",
  promoted: "Promovida",
};

// Códigos de `src/modules/legacy-import/legacy-import-issues.types.ts` (LEGACY_IMPORT_ISSUE_CODES).
export const LEGACY_HOLD_ISSUE_LABELS: Readonly<Record<string, string>> = {
  DATE_IMPOSSIBLE: "Data impossível",
  TEST_ROW: "Registro de teste",
  NO_EXIT_DATE: "Sem data de saída",
  AMBIGUOUS_OPEN_STATE: "Situação em aberto ambígua",
  MISSING_MEDIA: "Mídia ausente",
  ORPHAN_PARENT: "Vínculo sem origem",
  UNKNOWN_CODE: "Código desconhecido",
  DUPLICATE_PERSON: "Pessoa duplicada",
  CREDENTIAL_REMOVED: "Credencial removida",
  MONEY_UNEXPLAINED: "Valor sem explicação",
  M05_E01: "Repasse sem percentual definido",
  M05_E02: "Recebedor de teste",
  M05_E03: "Soma do repasse diferente de 100%",
  M05_E04: "Correspondência não encontrada",
  M05_E05: "Percentual de pessoa só no histórico",
  M05_E06: "Percentual ou conta de repasse inválidos",
  M05_E07: "Recebedor do repasse não definido",
  // B-LEG-M05-08b — espera da projeção das apresentações antigas (veiculos_apresentar).
  M05_E08: "Vínculo obrigatório ausente",
  M05_E09: "Correspondência ambígua",
  M05_E10: "Data impossível",
  M05_E11: "Conteúdo ilegível",
  M05_E12: "Situação incompatível",
  M05_E13: "Divergência de origem ou reconciliação",
  hold_missing_criteria: "Cadastro aguardando dados obrigatórios",
  PATIO_FILIAL_DIVERGENTE: "Filial do pátio diferente da do sistema antigo",
  DOCUMENTO_INVALIDO: "Documento inválido",
  DOCUMENTO_COM_FORMATO_DE_OUTRO_CAMPO: "Documento com formato de outro campo",
  PROCURADOR_SEM_DADOS: "Procurador sem dados",
  CONDUTOR_PAPEL_AMBIGUO: "Papel do condutor ambíguo",
  EMAIL_INVALIDO: "E-mail inválido",
  FONE_COM_TEXTO: "Telefone contém texto",
  CONTA_BANCARIA_A_CONFIRMAR: "Conta bancária a confirmar",
  PESSOA_SEM_NOME: "Pessoa sem nome",
  TABELA_SEM_USO_NO_CODIGO: "Tabela sem uso no código antigo",
  MEDICAO_MISTURADA: "Medição de cidade a conferir",
};

/** Motivos da carga M01 e sinais de registros excluídos no sistema antigo. */
export const LEGACY_HOLD_REASON_LABELS: Readonly<Record<string, string>> = {
  placa_fora_do_formato: "Placa fora do formato",
  saida_registrada_com_situacao_aberta: "Saída registrada com situação em aberto",
  leiloado_no_antigo_aguarda_ato_de_venda: "Leiloado no sistema antigo, aguardando ato de venda",
  fora_da_lista_em_patio: "Fora da lista de veículos em pátio",
  status_desconhecido: "Situação do veículo a conferir",
  codigo_sem_ocorrencia: "Situação sem ocorrência a conferir",
  sem_data_saida_fisica: "Sem data de saída física",
  data_saida_invalida: "Data de saída inválida",
  data_entrada_invalida: "Data de entrada inválida",
  entrada_nao_confirmada: "Entrada não confirmada",
  registro_de_teste: "Registro de teste",
  vinculo_ambiguo: "Vínculo a conferir",
  patio_nao_mapeado: "Pátio sem correspondência no ERP",
  filial_nao_mapeada: "Filial sem correspondência no ERP",
  perfil_nao_mapeado: "Perfil sem correspondência no ERP",
  origem_nao_mapeada: "Órgão de origem sem correspondência no ERP",
  marca_exclusao_indefinida: "Marca de exclusão a conferir",
  duplicado_destino_existente: "Registro já carregado anteriormente",
  excluido_no_antigo: "Excluído no sistema antigo",
  excluido_no_antigo_depois_da_carga: "Excluído no sistema antigo após a carga",
  dinheiro_recebido: "Dinheiro recebido",
  cobranca_aberta: "Cobrança em aberto",
  item_travado: "Item travado",
  name: "Falta o nome",
  address: "Falta o endereço",
  zip_code: "Falta o CEP",
  branch_id: "Filial a confirmar",
  yard_group_id: "Falta o grupo de pátios",
  financial_account_id: "Falta a conta financeira",
  city_ibge_code: "Falta a cidade",
  timezone: "Falta o fuso horário",
  name_missing: "Falta o nome",
  email_invalid: "E-mail ausente ou inválido",
  email_duplicated: "E-mail repetido no sistema antigo",
  email_conflicts_with_current_user: "E-mail já cadastrado",
  operational_scope_unresolved: "Vínculo com pátio a confirmar",
  permission_mapping_unresolved: "Perfil de acesso a confirmar",
  shared_account_confirmation_required: "Uso de conta compartilhada a confirmar",
  foto_ou_vistoria: "Foto ou vistoria",
};

export function legacyHoldReasonLabel(reason: string): string {
  // A carga também grava frases prontas; só código interno vira o texto neutro.
  if (/\s/.test(reason.trim()) && !/\w_\w/.test(reason)) return reason;
  return reason.split(";").map((part) => {
    const key = part.trim();
    return Object.hasOwn(LEGACY_HOLD_REASON_LABELS, key) ? LEGACY_HOLD_REASON_LABELS[key]! : "Motivo a conferir";
  }).join("; ");
}
export function legacyHoldIssueLabel(value: string): string {
  return LEGACY_HOLD_ISSUE_LABELS[value] ?? "Outra ocorrência";
}

export function legacyRecordClassLabel(value: string): string {
  return LEGACY_RECORD_CLASS_LABELS[value] ?? "Não classificado";
}

export function legacyPeriodStateLabel(value: string): string {
  return LEGACY_PERIOD_STATE_LABELS[value] ?? "Não informado";
}

// Instante gravado pelo ERP (importação, criação e decisão de pendência): mostrado na hora de São Paulo.
/** M05-05 — ocorrências de linha de teste: preservadas no acervo e fora dos totais. */
export const isTestIssue = (issueCode: string): boolean => issueCode === "TEST_ROW" || issueCode === "M05_E02";

/** Recusa do servidor na decisão da ocorrência, em português. A ocorrência continua aberta. */
export function legacyHoldRefusal(reason: string | undefined): string {
  if (reason === "test_recipient_archive_proof_required") return "O acervo não comprova que o recebedor é de teste. A ocorrência continua aberta.";
  if (reason === "payouts_reconcile_required") return "Só quem concilia repasses decide esta ocorrência.";
  if (reason === "payout_profile_missing") return "Falta o perfil de repasse deste pátio. Cadastre-o e decida de novo.";
  if (reason === "money_unexplained_cannot_be_accepted") return "Valor sem explicação não pode ser aceito no arquivo.";
  return "Não foi possível registrar a decisão. Recarregue e tente novamente.";
}

export function formatErpInstant(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
}

// Data do fato no sistema antigo: mostrada como veio, sem conversão de fuso (o aviso da tela promete não reinterpretar).
export function formatLegacyBusinessDate(value: string | null): string {
  if (!value) return "sem data";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("pt-BR", { timeZone: "UTC" });
}

// =============================== B-LEG-M11-08b — rótulos do acervo de pessoas ===============================
// Nenhum nome cru de tabela antiga, campo ou código de decisão aparece na tela (§3 do contrato). Os rótulos das fontes
// são os da tabela E2.4 do plano (descrição da chave no dicionário do legado + os da maquete aprovada); o dono ajusta
// numa linha. O valor desconhecido cai num rótulo neutro, nunca no código cru.

/** As fontes do acervo (`SCREEN_SOURCES` do servidor), cada uma com rótulo de negócio. */
export const LEGACY_SOURCE_LABELS: Readonly<Record<string, string>> = {
  bloqueios: "Tipos de bloqueio do veículo",
  config: "Configuração geral",
  conferencia_evidencia: "Conferência de recebimentos do sistema antigo",
  conta_corrente: "Recebimentos de cobrança on-line",
  duvidas: "Perguntas frequentes",
  feriados_municipais: "Feriados municipais",
  imobilizado_veiculos: "Veículos da frota própria",
  itens_planilha: "Itens de cobrança",
  itens_planilha_setor_antiga: "Itens de cobrança por setor (antigos)",
  marcas_fipe: "Marcas da tabela FIPE",
  mensagens: "Mensagens-modelo",
  modelos_fipe: "Modelos da tabela FIPE",
  notificacao: "Notificações",
  origem_veiculos_uf: "Órgãos de origem por estado",
  ramos: "Ramos de atividade",
  situacoes: "Situações do proprietário ou comprador",
  status_notificacao: "Situações da notificação",
  status_veiculos: "Situações do veículo",
  teste: "Registros de teste do sistema antigo",
  tipo_veiculo_empresa: "Tipos de veículo",
  tipo_veiculo_fipe: "Tipos de veículo do app de campo",
  token: "Chaves de integração (só dados de controle)",
  veiculos_renajud: "Restrições RENAJUD",
  webhook: "Avisos de pagamento recebidos",
  documentos_fiscais: "Documentos fiscais",
  tabela_servicos: "Tabela de serviços",
  unid_fed: "Estados (UF)",
  log: "Entradas e liberações registradas",
  log_navegacao: "Navegação registrada",
  fotos: "Fotos",
  perfil: "Perfis antigos",
  usuarios: "Usuários antigos",
  pessoas: "Pessoas e empresas",
  patios: "Pátios do sistema antigo",
  patio_split: "Divisão de recebimentos por pátio",
  itens_planilha_setor_split: "Divisão dos itens de cobrança por setor",
  auto_socorro_planilha: "Itens de cobrança por auto socorro",
  contas: "Contas a pagar e a receber",
  itens_planilha_setor: "Itens de cobrança por setor",
  patios_planilha: "Itens de cobrança por pátio",
  plataforma: "Plataformas de pagamento e consulta",
  plataforma_pessoa: "Plataformas de pagamento por pessoa",
  plataforma_valores: "Valores dos serviços das plataformas",
  tipo_veiculo: "Tipos de veículo da cobrança",
  veiculos: "Veículos em pátio",
  veiculos_adicional: "Dados adicionais do veículo",
  veiculos_custo: "Custos de consulta por veículo",
  veiculos_itens: "Serviços cobrados por veículo",
  vistoria: "Vistorias antigas de carros",
  vistoria1: "Vistorias antigas de carros (outro modelo)",
  vistoriacaminhao: "Vistorias de caminhões",
  vistoriacarro: "Vistorias de carros",
  vistoriamoto: "Vistorias de motos",
  vistoriareboque: "Vistorias de reboques",
};

export function legacySourceLabel(key: string): string {
  return LEGACY_SOURCE_LABELS[key] ?? "Tabela do sistema antigo";
}

/** Situação do usuário no sistema velho (a partição do servidor: apagado > inativo > oculto > ativo). */
export const LEGACY_USER_SITUATION_LABELS: Readonly<Record<string, string>> = {
  ativo: "Ativo",
  inativo: "Inativo",
  apagado: "Apagado",
  oculto: "Oculto",
};

export function legacyUserSituationLabel(value: string | null | undefined): string {
  return (value && LEGACY_USER_SITUATION_LABELS[value]) || "Não informada";
}

/** Rótulo de cada campo do usuário antigo que o detalhe mostra (o nome cru do campo nunca vai à tela). */
export const LEGACY_USER_FIELD_LABELS: Readonly<Record<string, string>> = {
  us_nome: "Nome",
  us_email: "E-mail",
  us_cod: "Código antigo",
  us_nivel: "Perfil antigo",
  us_empresa: "Empresa no sistema antigo",
  us_id_depto: "Departamento",
  us_depto: "Departamento",
  us_patio: "Pátio",
  us_setor: "Setor",
  us_uop: "UOP",
  us_delegacia: "Delegacia",
  us_auto_socorro: "Auto socorro",
  us_senha: "Senha",
  us_key: "Chave do segundo fator",
  us_recuperar_senha: "Pedido de troca de senha",
};

/**
 * As 62 áreas do perfil antigo (`perfil@1` sem `pe_id`, `pe_empresa`, `pe_cod`, `pe_descricao`, `pe_apagado` e sem os
 * sufixos `_i`/`_a`/`_e` de quem tem base). Rótulo tirado da descrição da coluna no dicionário do legado. Só história:
 * nenhuma destas marcas vira permissão no ERP.
 */
export const LEGACY_PROFILE_AREA_LABELS: Readonly<Record<string, string>> = {
  pe_bancos: "Caixas e bancos",
  pe_cidades: "Cadastro de cidades",
  pe_empresas: "Cadastro de empresas (antigo)",
  pe_historico: "Históricos bancários",
  pe_log: "Registro de ações do sistema",
  pe_ramos: "Ramos de atividade",
  pe_tipo_docto: "Tipos de documento",
  pe_usuario: "Usuários",
  pe_perfil: "Perfis de usuários",
  pe_setores: "Setores",
  pe_patios: "Pátios",
  pe_auto_socorro: "Autos socorros (guinchos)",
  pe_planilhas: "Tabela de serviços e valores",
  pe_tipo_veiculo: "Tipos de veículo",
  pe_entrada: "Veículos em pátio",
  pe_entrada_f: "Destino do veículo (saída, leilão)",
  pe_entrada_c: "Cálculo de débitos e liberação",
  pe_entrada_alt_item: "Alterar serviços da entrada",
  pe_entrada_quitar: "Estornar ou reabrir liberação",
  pe_entrada_alt_status: "Alterar a situação do veículo",
  pe_entrada_bloquear: "Bloquear veículo na entrada",
  pe_uop: "Unidades operacionais (UOP)",
  pe_relatorios: "Menu de relatórios",
  pe_relat_es_veic: "Relatório de entrada e saída de veículos",
  pe_relat_financ1: "Relatório de faturamento",
  pe_relat_remocao: "Relatório de remoções e guarda",
  pe_relat_estoque: "Relatório de estoque do pátio",
  pe_relat_estat: "Relatório de estatísticas",
  pe_relat_serv: "Relatório de serviços por veículo",
  pe_relat_fat_mensal: "Relatório de faturamento mensal",
  pe_relat_recebimentos: "Relatório de recebimentos",
  pe_receber: "Contas a receber",
  pe_receber_b: "Baixar contas a receber",
  pe_recebido: "Contas recebidas",
  pe_recebido_ext: "Estornar contas recebidas",
  pe_pagar: "Contas a pagar",
  pe_pagar_b: "Baixar contas a pagar",
  pe_pago: "Contas pagas",
  pe_pago_ext: "Estornar contas pagas",
  pe_pessoas: "Fornecedores e pessoas",
  pe_centro_custo: "Centros de custo",
  pe_origem_conta: "Origem das contas",
  pe_leilao: "Movimentar leilão",
  pe_reboques: "Reboques",
  pe_motoristas: "Motoristas",
  pe_autoridades: "Autoridades",
  pe_departamentos: "Departamentos",
  pe_nota: "Notas",
  pe_duvidas: "Dúvidas",
  pe_cad_empresas: "Empresas clientes do sistema",
  pe_veic_autorizado: "Veículos autorizados a transportar",
  pe_fiscal: "Acesso fiscal",
  pe_veic_apresentar: "Veículos a apresentar",
  pe_docto_fiscal: "Documentos fiscais",
  pe_dashboard: "Painel inicial",
  pe_veic_retirado: "Veículos liberados e retirados",
  pe_veic_lib_leilao: "Veículos liberados por leilão",
  pe_analise_veic: "Análise de veículos em pátio",
  pe_toca_alarme: "Alarme de novos chamados",
  pe_veic_notificar: "Veículos a notificar",
  pe_status_notif: "Situações das notificações",
  pe_notif: "Controle de notificações",
};

/** Destino de cada usuário antigo na migração (Q-08B-1 = A) e o passo que cabe a ele. */
export const LEGACY_DESTINATION_LABELS: Readonly<Record<string, string>> = {
  awaiting_invitation: "Aguarda convite no ERP",
  identity_pending: "Identidade a revisar",
  permission_pending: "Permissões a revisar",
  scope_pending: "Lotação a revisar",
  authority_review: "Autoridade a revisar",
  blocked_historical: "Fica só no acervo",
  without_decision: "Sem decisão ainda",
};

export function legacyDestinationLabel(value: string | null | undefined): string {
  return (value && LEGACY_DESTINATION_LABELS[value]) || "Sem decisão ainda";
}

/** Motivo da decisão de cada usuário antigo (`reason` da reconciliação), em linguagem de negócio. */
export const LEGACY_DESTINATION_REASON_LABELS: Readonly<Record<string, string>> = {
  name_missing: "O cadastro antigo não tem nome",
  email_invalid: "O e-mail do cadastro antigo não é válido",
  email_duplicated: "O mesmo e-mail aparece em mais de um usuário antigo",
  email_conflicts_with_current_user: "O e-mail já pertence a um usuário do ERP",
  activity_evidence_not_auditable: "O último acesso não pôde ser comprovado",
  organization_mapping_unresolved: "A empresa do sistema antigo ainda não tem organização no ERP",
  permission_mapping_unresolved: "O perfil antigo ainda não tem permissões equivalentes no ERP",
  operational_scope_unresolved: "O pátio ou setor ainda não tem equivalente no ERP",
  legacy_deleted: "Apagado no sistema antigo",
  legacy_inactive: "Inativo no sistema antigo",
  authority_without_recent_proof: "Autoridade sem acesso recente comprovado",
  outside_activity_window: "Sem acesso recente no sistema antigo",
  eligible_recent_activity: "Acesso recente no sistema antigo",
};

export function legacyDestinationReasonLabel(value: string | null | undefined): string {
  return (value && LEGACY_DESTINATION_REASON_LABELS[value]) || "Motivo não informado";
}

/** O próximo passo da decisão (`nextAction`), dito como ação de quem administra o ERP. */
export const LEGACY_DESTINATION_NEXT_ACTION_LABELS: Readonly<Record<string, string>> = {
  review_identity: "conferir nome e e-mail antes de convidar",
  approve_organization_mapping: "aprovar a organização equivalente",
  review_permissions: "escolher as permissões no ERP",
  review_operational_scope: "definir pátio e setor no ERP",
  request_reactivation_review: "só volta com pedido de reativação",
  review_authority_individually: "confirmar a autoridade com o órgão",
  invite_in_m11_05: "convidar pela tela de Usuários",
};

export function legacyDestinationNextActionLabel(value: string | null | undefined): string {
  return (value && LEGACY_DESTINATION_NEXT_ACTION_LABELS[value]) || "sem próximo passo definido";
}

/** "Marcado" no sistema antigo: o mesmo conjunto da reconciliação (`true`, `1`, ou texto s/sim/1/true sem caixa). */
export function isLegacyMarked(value: unknown): boolean {
  return value === true || value === 1 || (typeof value === "string" && ["s", "sim", "1", "true"].includes(value.trim().toLowerCase()));
}

/** Data civil do legado (AAAA-MM-DD ou AAAA-MM) mostrada como veio, sem fuso. */
export function formatLegacyCivilDate(value: string | null | undefined): string {
  if (!value) return "—";
  const day = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (day) return `${day[3]}/${day[2]}/${day[1]}`;
  const month = /^(\d{4})-(\d{2})$/.exec(value);
  if (month) return `${month[2]}/${month[1]}`;
  return value;
}

const MONTH_SHORT = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

/** "2026-12" → "dez/26" (rótulo curto do mês nos gráficos e nas etiquetas). */
export function legacyMonthShort(month: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return month;
  return `${MONTH_SHORT[Number(match[2]) - 1] ?? match[2]}/${match[1].slice(2)}`;
}

const LEGACY_CRITERIA_LABELS: Readonly<Record<string, string>> = {
  name: "Nome", address: "Endereço", yard_group_id: "Grupo de pátios",
  financial_account_id: "Conta financeira", city_ibge_code: "Código da cidade (IBGE)",
  zip_code: "CEP", timezone: "Fuso horário", branch_id: "Filial",
  email: "E-mail", legacyProfileKey: "Perfil do sistema anterior", yardLegacyIds: "Pátios de acesso",
};

export function legacyCriteriaLabel(field: string) {
  return LEGACY_CRITERIA_LABELS[field] ?? "Critério de cadastro";
}

export function legacyHoldSourceLabel(table: string) {
  if (table === "patios") return "Pátios";
  if (table === "usuarios") return "Usuários";
  if (table === "veiculos") return "Veículos";
  return legacySourceLabel(table);
}

/** Recusa da carga de um pátio. Sem resposta conhecida depois de mandar gravar, a carga pode ter andado. */
export function legacyPullRefusal(reason: string | undefined, writing: boolean) {
  switch (reason) {
    case "legacy_import_yard_target_not_found": return "Nenhum pátio com este código no sistema antigo.";
    case "area_needs_whole_company": return "Só quem alcança a organização inteira pode puxar um pátio.";
    case "legacy_import_run_required": return "Seu perfil não pode puxar pátios.";
    case "legacy_import_destination_required": return "Escolha a organização de destino antes de puxar o pátio.";
    case "legacy_import_source_unavailable": return "Os dados do sistema antigo ainda não estão liberados para esta organização.";
    case "legacy_import_in_progress": return "Já existe uma carga em andamento. Aguarde e tente de novo.";
    case "cutover_in_progress": return "A carga está suspensa durante a virada.";
    default: return writing
      ? "Não foi possível confirmar a carga. Confira a lista antes de tentar de novo."
      : "Não foi possível conferir este pátio. Nada foi gravado.";
  }
}
