// B-LEG-M14-02 — contrato tipado das 27 projeções do arquivo histórico.
// Fonte: docs/migracao-legado/inventario-esquema-m14.csv (B-LEG-M14-01), medido com 330 colunas.
// A classificação é fail-closed: campo não listado não entra no JSON consultável.

export type LegacyArchiveJsonPrimitive = string | number | boolean | null;
export type LegacyArchiveJsonValue =
  | LegacyArchiveJsonPrimitive
  | readonly LegacyArchiveJsonValue[]
  | { readonly [key: string]: LegacyArchiveJsonValue };

export const LEGACY_ARCHIVE_PAYLOAD_SCHEMAS = {
  // B-LEG-M05-05 — as quatro origens de remuneração ficam só no acervo.
  // Credenciais e URL de câmera são conhecidas pelo inventário, mas nunca projetadas.
  "patios": {
    version: "patios@1",
    payloadFields: [
      "pa_id", "pa_descricao", "pa_empresa", "pa_setor", "pa_apagado", "pa_perc", "pa_cpfcnpj",
      "pa_rgie", "pa_razao", "pa_fantasia", "pa_endereco", "pa_end_num", "pa_end_comp",
      "pa_bairro", "pa_cidade", "pa_uf", "pa_cep", "pa_fone", "pa_email", "pa_resp_nome",
      "pa_resp_cpf", "pa_conta_num", "pa_conta_num_dig", "pa_conta_agencia",
      "pa_conta_agengia_dig", "pa_conta_cod_banco", "pa_conta_tipo", "pa_s2p_id",
      "pa_delegacia", "pa_caixa", "pa_latitude", "pa_longitude", "pa_cod_cid", "pa_iss", "pa_icms",
    ],
    attachmentFields: [],
    redactedFields: ["pa_url_cameras", "pa_s2p_token", "pa_s2p_secretkey", "pa_s2p_tokensandbox", "pa_s2p_secretkeysandbox"],
    structureFields: [],
    structureOnly: false,
  },
  "patio_split": {
    version: "patio_split@1",
    payloadFields: ["ps_id", "ps_empresa", "ps_patio", "ps_id_s2p", "ps_id_pessoa", "ps_tipo_pessoa", "ps_nome_pessoa", "ps_apagado", "ps_perc"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "itens_planilha_setor_split": {
    version: "itens_planilha_setor_split@1",
    payloadFields: ["ips_id", "ips_id_ips", "ips_empresa", "ips_patio", "ips_id_s2p", "ips_tipo_pessoa", "ips_id_pessoa", "ips_apagado", "ips_perc"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "pessoas": {
    version: "pessoas@1",
    payloadFields: [
      "pe_id", "pe_empresa", "pe_razao", "pe_fantasia", "pe_endereco", "pe_end_num", "pe_end_comp",
      "pe_bairro", "pe_cidade", "pe_uf", "pe_cep", "pe_rgie", "pe_cpfcnpj", "pe_fone", "pe_email",
      "pe_cont", "pe_fonecont", "pe_celular", "pe_banco1", "pe_ag1", "pe_cc1", "pe_contbanco1",
      "pe_banco2", "pe_ag2", "pe_cc2", "pe_contbanco2", "pe_cadastro", "pe_funcionario",
      "pe_observ", "pe_cod_cid", "pe_ativo", "pe_apagado", "pe_cliente", "pe_fornecedor",
      "pe_auto_socorro", "pe_patio", "pe_percentual", "pe_latitude", "pe_longitude", "pe_financeira",
    ],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "usuarios": {
    version: "usuarios@1",
    payloadFields: [
      "us_id", "us_cod", "us_nome", "us_email", "us_status", "us_fantasia", "us_id_depto",
      "us_nivel", "us_empresa", "us_empresa_acesso", "us_patio", "us_setor", "us_delegacia",
      "us_auto_socorro", "us_autoridade", "us_uop", "us_motorista", "us_id_s2p", "us_depto",
      "us_func", "us_apagado", "us_oculto", "us_liberar", "us_date_rec_senha", "us_emite_bloq",
    ],
    attachmentFields: [],
    redactedFields: ["us_senha", "us_key", "us_recuperar_senha"],
    structureFields: [],
    structureOnly: false,
  },
  // B-LEG-M09-01 — as 6 tabelas inteiras do M09 (92 colunas do esquema esperado, dono M09). As colunas
  // sempre vazias medidas ficam em structureFields (documentadas, fora do payload, como no M14); as
  // demais preservam o original íntegro. veiculos/veiculos_autorizados NÃO entram aqui: o dono do
  // registro completo é M01/M08; o M09 só projeta as suas colunas no alvo vivo.
  "atendimento": {
    version: "atendimento@1",
    payloadFields: [
      "at_id", "at_data", "at_hora", "at_autoridade", "at_empresa", "at_setor", "at_delegacia", "at_uop",
      "at_cidade", "at_autoridade_latitude", "at_autoridade_longitude", "at_motorista",
      "at_motorista_latitude", "at_motorista_longitude", "at_km_ate_chegada", "at_km_ate_entrega",
      "at_aberto", "at_em_atendimento", "at_chegou", "at_status", "at_tipo_ocorrencia",
      "at_motorista_latitude_atual", "at_motorista_longitude_atual", "at_km_ate_chegada_atual",
      "at_tempo_ate_chegada_atual", "at_endereco", "at_usuario_visualizou", "at_veic_tipo",
    ],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [
      "at_data_chegada", "at_hora_chegada", "at_data_entrega", "at_hora_entrega", "at_tipo_guincho",
      "at_hora_visualizacao", "at_veic_placa", "at_veic_marca", "at_veic_modelo", "at_veic_obs",
      "at_patio", "at_quant_veic",
    ],
    structureOnly: false,
  },
  "atendimento_seguradora": {
    version: "atendimento_seguradora@1",
    payloadFields: [
      "at_id", "at_usuario", "at_data", "at_hora", "at_ocorrencia_tipo", "at_cliente", "at_empresa",
      "at_endereco", "at_uf", "at_cep", "at_ponto_referencia", "at_ocorrencia_latitude",
      "at_ocorrencia_longitude", "at_status", "at_prestador", "at_valor_prestador", "at_apagado",
      "at_nf", "at_nf_prestador",
    ],
    attachmentFields: [],
    redactedFields: [],
    structureFields: ["at_end_num", "at_bairro", "at_cidade"],
    structureOnly: false,
  },
  "autoridades": {
    version: "autoridades@1",
    payloadFields: [
      "au_id", "au_empresa", "au_descricao", "au_registro", "au_uop", "au_apagado", "au_uf",
      "au_delegacia", "au_setor", "au_cidade", "au_orgao", "au_liberado", "au_lanca_foto",
      "au_cart_funcional",
    ],
    attachmentFields: [],
    redactedFields: [],
    structureFields: ["au_trv"],
    structureOnly: false,
  },
  "departamentos": {
    version: "departamentos@1",
    payloadFields: ["dt_id", "dt_empresa", "dt_descricao", "dt_apagado"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "motoristas": {
    version: "motoristas@1",
    payloadFields: ["mt_id", "mt_empresa", "mt_auto_socorro", "mt_apagado", "mt_placa"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "reboques": {
    version: "reboques@1",
    payloadFields: ["rb_id", "rb_empresa", "rb_placa", "rb_tipo", "rb_auto_socorro", "rb_apagado"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "bloqueios": {
    version: "bloqueios@1",
    payloadFields: ["bl_id", "bl_descricao"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "config": {
    version: "config@1",
    payloadFields: ["id", "contador"],
    attachmentFields: [],
    redactedFields: ["token_check_tudo"],
    structureFields: [],
    structureOnly: false,
  },
  "conta_corrente": {
    version: "conta_corrente@1",
    payloadFields: ["cc_plataforma"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "duvidas": {
    version: "duvidas@1",
    payloadFields: ["dv_id", "dv_topico", "dv_assunto", "dv_apagado", "dv_empresa"],
    attachmentFields: ["dv_obs"],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  // B-LEG-M07-08 — as notas do sistema velho vão ao arquivo histórico (decisão do dono), nunca à reemissão.
  // A coluna `df_json` é sanitizada pelo transformador fiscal antes de chegar aqui; a credencial do emissor não entra.
  "documentos_fiscais": {
    version: "documentos_fiscais@1",
    payloadFields: ["df_id", "df_id_nota", "df_id_veic", "df_empresa", "df_setor", "df_patio", "df_uop", "df_delegacia", "df_placa", "df_modelo", "df_numero", "df_emissao", "df_nome", "df_valor", "df_status", "df_apagado", "df_tipo", "df_serv", "df_json"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "feriados_municipais": {
    version: "feriados_municipais@1",
    payloadFields: ["fm_dia", "fm_nome"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: true,
  },
  "fotos": {
    version: "fotos@1",
    payloadFields: ["ft_id", "ft_id_atendimento", "ft_tipo_atendimento", "ft_empresa", "ft_apagado", "ft_foto1", "ft_foto2", "ft_foto3", "ft_foto4", "ft_foto5", "ft_foto6", "ft_foto7", "ft_foto8", "ft_foto9", "ft_foto10", "ft_foto11", "ft_foto12", "ft_foto13", "ft_foto14", "ft_foto15", "ft_foto16", "ft_foto17", "ft_foto18", "ft_nome_foto1", "ft_nome_foto2", "ft_nome_foto3", "ft_nome_foto4", "ft_nome_foto5", "ft_nome_foto6", "ft_nome_foto7", "ft_nome_foto8", "ft_nome_foto9", "ft_nome_foto10", "ft_nome_foto11", "ft_nome_foto12", "ft_nome_foto13", "ft_nome_foto14", "ft_nome_foto15", "ft_nome_foto16", "ft_nome_foto17", "ft_nome_foto18"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "imobilizado_veiculos": {
    version: "imobilizado_veiculos@1",
    payloadFields: ["iv_id", "iv_descrição", "iv_centr_custo", "iv_apagado", "iv_valor"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "itens_planilha": {
    version: "itens_planilha@1",
    payloadFields: ["it_franquia", "it_cobranca_max"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "itens_planilha_setor_antiga": {
    version: "itens_planilha_setor_antiga@1",
    payloadFields: ["its_id", "its_setor", "its_item", "its_descricao", "its_empresa", "its_tipo_cobranca", "its_valor", "its_apagado", "its_tipo_veiculo", "its_valor_novo"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "log": {
    version: "log@1",
    payloadFields: ["lg_id", "lg_data", "lg_hora", "lg_ip", "lg_id_func", "lg_func_cod", "lg_func_nome", "lg_hist", "lg_obs", "lg_empresa", "lg_matriz", "lg_sistema"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "log_navegacao": {
    version: "log_navegacao@1",
    payloadFields: ["lg_id", "lg_data", "lg_hora", "lg_ip", "lg_func_cod", "lg_func_nome", "lg_hist", "lg_obs", "lg_empresa", "lg_matriz", "lg_sistema"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: true,
  },
  "marcas_fipe": {
    version: "marcas_fipe@1",
    payloadFields: ["ma_id", "ma_descricao", "ma_tipo"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "mensagens": {
    version: "mensagens@1",
    payloadFields: ["ms_id", "ms_empresa", "ms_apagado", "ms_envia_protocolo", "ms_descricao"],
    attachmentFields: ["ms_mensagem"],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "modelos_fipe": {
    version: "modelos_fipe@1",
    payloadFields: ["mo_codigo", "mo_descricao", "mo_codigo_marca", "mo_tipo"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "notificacao": {
    version: "notificacao@1",
    payloadFields: ["nt_cod", "nt_data", "nt_status", "nt_apagado"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: ["nt_id", "nt_empresa"],
    structureOnly: true,
  },
  "origem_veiculos_uf": {
    version: "origem_veiculos_uf@1",
    payloadFields: ["ovu_id", "ovu_origem", "ovu_uf"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "perfil": {
    version: "perfil@1",
    payloadFields: ["pe_id", "pe_empresa", "pe_cod", "pe_descricao", "pe_apagado", "pe_bancos", "pe_bancos_i", "pe_bancos_a", "pe_bancos_e", "pe_cidades", "pe_cidades_i", "pe_cidades_a", "pe_cidades_e", "pe_empresas", "pe_empresas_i", "pe_empresas_a", "pe_empresas_e", "pe_historico", "pe_historico_i", "pe_historico_a", "pe_historico_e", "pe_log", "pe_ramos", "pe_ramos_i", "pe_ramos_a", "pe_ramos_e", "pe_tipo_docto", "pe_tipo_docto_i", "pe_tipo_docto_a", "pe_tipo_docto_e", "pe_usuario", "pe_usuario_i", "pe_usuario_a", "pe_usuario_e", "pe_perfil", "pe_perfil_i", "pe_perfil_a", "pe_perfil_e", "pe_setores", "pe_setores_i", "pe_setores_a", "pe_setores_e", "pe_patios", "pe_patios_i", "pe_patios_a", "pe_patios_e", "pe_auto_socorro", "pe_auto_socorro_i", "pe_auto_socorro_a", "pe_auto_socorro_e", "pe_planilhas", "pe_planilhas_i", "pe_planilhas_a", "pe_planilhas_e", "pe_tipo_veiculo", "pe_tipo_veiculo_i", "pe_tipo_veiculo_a", "pe_tipo_veiculo_e", "pe_entrada", "pe_entrada_i", "pe_entrada_a", "pe_entrada_f", "pe_entrada_c", "pe_entrada_alt_item", "pe_entrada_quitar", "pe_entrada_alt_status", "pe_entrada_e", "pe_entrada_bloquear", "pe_uop", "pe_uop_i", "pe_uop_a", "pe_uop_e", "pe_relatorios", "pe_relat_es_veic", "pe_relat_financ1", "pe_relat_remocao", "pe_relat_estoque", "pe_relat_estat", "pe_relat_serv", "pe_relat_fat_mensal", "pe_relat_recebimentos", "pe_receber", "pe_receber_i", "pe_receber_a", "pe_receber_e", "pe_receber_b", "pe_recebido", "pe_recebido_i", "pe_recebido_a", "pe_recebido_e", "pe_recebido_ext", "pe_pagar", "pe_pagar_i", "pe_pagar_a", "pe_pagar_e", "pe_pagar_b", "pe_pago", "pe_pago_i", "pe_pago_a", "pe_pago_e", "pe_pago_ext", "pe_pessoas", "pe_pessoas_i", "pe_pessoas_a", "pe_pessoas_e", "pe_centro_custo", "pe_centro_custo_i", "pe_centro_custo_a", "pe_centro_custo_e", "pe_origem_conta", "pe_origem_conta_i", "pe_origem_conta_a", "pe_origem_conta_e", "pe_leilao", "pe_reboques", "pe_reboques_i", "pe_reboques_a", "pe_reboques_e", "pe_motoristas", "pe_motoristas_i", "pe_motoristas_a", "pe_motoristas_e", "pe_autoridades", "pe_autoridades_i", "pe_autoridades_a", "pe_autoridades_e", "pe_departamentos", "pe_departamentos_i", "pe_departamentos_a", "pe_departamentos_e", "pe_nota", "pe_nota_i", "pe_nota_a", "pe_nota_e", "pe_duvidas", "pe_duvidas_i", "pe_duvidas_a", "pe_duvidas_e", "pe_cad_empresas", "pe_cad_empresas_i", "pe_cad_empresas_a", "pe_cad_empresas_e", "pe_veic_autorizado", "pe_veic_autorizado_i", "pe_veic_autorizado_a", "pe_veic_autorizado_e", "pe_fiscal", "pe_veic_apresentar", "pe_veic_apresentar_i", "pe_veic_apresentar_a", "pe_veic_apresentar_e", "pe_docto_fiscal", "pe_docto_fiscal_i", "pe_docto_fiscal_a", "pe_docto_fiscal_e", "pe_dashboard", "pe_veic_retirado", "pe_veic_lib_leilao", "pe_analise_veic", "pe_toca_alarme", "pe_veic_notificar", "pe_status_notif", "pe_status_notif_i", "pe_status_notif_a", "pe_status_notif_e", "pe_notif", "pe_notif_i", "pe_notif_a", "pe_notif_e"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "ramos": {
    version: "ramos@1",
    payloadFields: ["rm_cod", "rm_descricao", "nav_bar", "side_bar", "cor_texto_bar", "cor_titulo_tela", "background_img", "background_color", "logo_sistema"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "situacoes": {
    version: "situacoes@1",
    payloadFields: ["st_id", "st_descricao"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "status_notificacao": {
    version: "status_notificacao@1",
    payloadFields: ["sn_id", "sn_empresa", "sn_descricao", "sn_apagado"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "status_veiculos": {
    version: "status_veiculos@1",
    payloadFields: ["sv_id", "sv_descricao", "sv_empresa", "sv_apagado"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "teste": {
    version: "teste@1",
    payloadFields: ["te_id", "te_inicio", "te_fim"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  // B-LEG-M07-08 — tabela vazia no velho (0 linhas): estrutura preservada, sem configuração fiscal ativa.
  "tabela_servicos": {
    version: "tabela_servicos@1",
    payloadFields: ["ts_id", "ts_empresa", "ts_cidade", "ts_cod_nac", "ts_cod_munic", "ts_cnae", "ts_descricao", "ts_apagado"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: true,
  },
  "tipo_veiculo_empresa": {
    version: "tipo_veiculo_empresa@1",
    payloadFields: ["tve_id", "tve_empresa", "tve_tipo_app", "tve_tipo_veiculo", "tve_apagado"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "tipo_veiculo_fipe": {
    version: "tipo_veiculo_fipe@1",
    payloadFields: ["tp_id", "tp_descricao"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "token": {
    version: "token@1",
    payloadFields: ["id", "nome", "ativo"],
    attachmentFields: [],
    redactedFields: ["token"],
    structureFields: [],
    structureOnly: false,
  },
  // B-LEG-M07-08 — alíquota interna sem uso no código vigente fica no histórico; regra fiscal ativa exige
  // decisão do dono e validação do contador (M07 §8 D1). O cadastro IBGE da UF é do M12.
  "unid_fed": {
    version: "unid_fed@1",
    payloadFields: ["uf_uf", "uf_cod_ibge", "uf_aliqinterna"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "veiculos_renajud": {
    version: "veiculos_renajud@1",
    payloadFields: [],
    attachmentFields: [],
    redactedFields: [],
    structureFields: ["vr_id", "vr_id_veic", "vr_processo", "vr_tribunal", "vr_inclusao"],
    structureOnly: true,
  },
  "webhook": {
    version: "webhook@1",
    payloadFields: ["wh_id", "wh_data", "wh_hora", "wh_idtransaction", "wh_referencia"],
    attachmentFields: [],
    redactedFields: ["wh_resposta"],
    structureFields: [],
    structureOnly: false,
  },
} as const;

export type LegacyArchiveSourceTable = keyof typeof LEGACY_ARCHIVE_PAYLOAD_SCHEMAS;
export type LegacyArchivePayloadSchemaVersion<T extends LegacyArchiveSourceTable> =
  (typeof LEGACY_ARCHIVE_PAYLOAD_SCHEMAS)[T]["version"];
export type LegacyArchivePayloadField<T extends LegacyArchiveSourceTable> =
  (typeof LEGACY_ARCHIVE_PAYLOAD_SCHEMAS)[T]["payloadFields"][number];
export type LegacyArchivePayloadFor<T extends LegacyArchiveSourceTable> = Partial<
  Readonly<Record<LegacyArchivePayloadField<T>, LegacyArchiveJsonValue>>
>;

export const LEGACY_ARCHIVE_SOURCE_SYSTEM = "patio_legacy";

export const LEGACY_RECORD_CLASSES = ["work", "historical", "both", "test", "structure_only"] as const;
export type LegacyRecordClass = (typeof LEGACY_RECORD_CLASSES)[number];

export const LEGACY_PERIOD_STATES = ["open", "closed", "undetermined", "historical"] as const;
export type LegacyPeriodState = (typeof LEGACY_PERIOD_STATES)[number];

export const HISTORICAL_ATTACHMENT_KINDS = [
  "photo",
  "signature",
  "pdf",
  "dfe_link",
  "message_body",
  "webhook_body",
] as const;
export type HistoricalAttachmentKind = (typeof HISTORICAL_ATTACHMENT_KINDS)[number];

export const HISTORICAL_ATTACHMENT_STATUSES = ["stored", "missing", "quarantine", "scan_failed"] as const;
export type HistoricalAttachmentStatus = (typeof HISTORICAL_ATTACHMENT_STATUSES)[number];

export const HISTORICAL_LINK_CONFIDENCES = ["exact", "by_rule", "pending"] as const;
export type HistoricalLinkConfidence = (typeof HISTORICAL_LINK_CONFIDENCES)[number];

const PROHIBITED_PROJECTION_KEY =
  /^(?:token|access[_-]?token|refresh[_-]?token|authorization|bearer|password|secret|bucket|storage[_-]?key|file[_-]?url|absolute[_-]?path|local[_-]?path|path|base64|file[_-]?data|binary|tenant[_-]?id)$/i;
const BASE64_DATA_URI = /^data:[^;,]+;base64,/i;
const RAW_BASE64_VALUE = /^(?:[A-Za-z0-9+/]{4}){16,}(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export class LegacyArchiveProjectionError extends Error {
  readonly code = "invalid_legacy_archive_projection";

  constructor(readonly reason: string) {
    super(`invalid_legacy_archive_projection: ${reason}`);
    this.name = "LegacyArchiveProjectionError";
  }
}

export function isLegacyArchiveSourceTable(value: string): value is LegacyArchiveSourceTable {
  return Object.prototype.hasOwnProperty.call(LEGACY_ARCHIVE_PAYLOAD_SCHEMAS, value);
}

export function payloadSchemaVersion<T extends LegacyArchiveSourceTable>(table: T): LegacyArchivePayloadSchemaVersion<T> {
  return LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].version;
}

export function assertLegacyArchiveProjection<T extends LegacyArchiveSourceTable>(
  table: T,
  payload: unknown,
): asserts payload is LegacyArchivePayloadFor<T> {
  if (!isPlainObject(payload)) {
    throw new LegacyArchiveProjectionError("payload_not_object");
  }

  const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table];
  const allowed = new Set<string>(schema.payloadFields);
  for (const [key, value] of Object.entries(payload)) {
    if (!allowed.has(key)) {
      throw new LegacyArchiveProjectionError(`field_not_allowed:${table}.${key}`);
    }
    assertSafeJson(value, key);
  }
}

function assertSafeJson(value: unknown, path: string): void {
  if (value === null || typeof value === "number" || typeof value === "boolean") return;
  if (typeof value === "string") {
    const compact = value.replace(/\s/g, "");
    if (BASE64_DATA_URI.test(value) || RAW_BASE64_VALUE.test(compact)) {
      throw new LegacyArchiveProjectionError(`base64_value_not_allowed:${path}`);
    }
    assertSerializedJsonIsSafe(value, path);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertSafeJson(item, `${path}[${index}]`));
    return;
  }
  if (isPlainObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      if (PROHIBITED_PROJECTION_KEY.test(key)) {
        throw new LegacyArchiveProjectionError(`sensitive_key_not_allowed:${path}.${key}`);
      }
      assertSafeJson(child, `${path}.${key}`);
    }
    return;
  }
  throw new LegacyArchiveProjectionError(`non_json_value:${path}`);
}

function assertSerializedJsonIsSafe(value: string, path: string): void {
  const trimmed = value.trim();
  if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) return;
  try {
    assertSafeJson(JSON.parse(trimmed), `${path}.$json`);
  } catch (error) {
    if (error instanceof LegacyArchiveProjectionError) throw error;
    // Texto legado que apenas começa com delimitador JSON continua sendo texto; o original íntegro fica no acervo.
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
