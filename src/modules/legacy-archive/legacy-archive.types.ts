// B-LEG-M14-02 — contrato tipado das 27 projeções do arquivo histórico.
// Fonte: docs/migracao-legado/inventario-esquema-m14.csv (B-LEG-M14-01), medido com 330 colunas.
// A classificação é fail-closed: campo não listado não entra no JSON consultável.

import { M03_ARCHIVE_FINANCIAL_SOURCES } from "../legacy-import/importers/m03.js";

export type LegacyArchiveJsonPrimitive = string | number | boolean | null;
export type LegacyArchiveJsonValue =
  | LegacyArchiveJsonPrimitive
  | readonly LegacyArchiveJsonValue[]
  | { readonly [key: string]: LegacyArchiveJsonValue };

export const LEGACY_ARCHIVE_PAYLOAD_SCHEMAS = {
  "veiculos_itens": {
    version: "veiculos_itens@1",
    payloadFields: ["vei_id", "vei_id_veic", "vei_id_planilha_setor", "vei_item", "vei_descricao", "vei_tipo_cobranca", "vei_quant", "vei_selecionado", "vei_empresa", "vei_apagado", "vei_valunit", "vei_valtotal", "vei_quant_cobrada", "vei_inicio", "vei_final", "vei_obs"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "veiculos_custo": {
    version: "veiculos_custo@1",
    payloadFields: ["vc_cod_servico", "vc_id", "vc_id_veic"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "tipo_veiculo": {
    version: "tipo_veiculo@1",
    payloadFields: ["tv_id", "tv_descricao", "tv_empresa", "tv_apagado"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "plataforma_valores": {
    version: "plataforma_valores@1",
    payloadFields: ["pv_id", "pv_id_plataforma", "pv_cod_servico", "pv_desc_servico", "pv_valor"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "plataforma": {
    version: "plataforma@1",
    payloadFields: ["pl_id", "pl_nome", "pl_tx_pix", "pl_tx_cart_cred", "pl_tx_boleto"],
    attachmentFields: [],
    redactedFields: ["pl_token", "pl_secretkey", "pl_tokensandbox", "pl_secretkeysandbox"],
    structureFields: ["pl_tx_cart_deb"],
    structureOnly: false,
  },
  "patios_planilha": {
    version: "patios_planilha@1",
    payloadFields: ["pap_id", "pap_patio", "pap_item", "pap_descricao", "pap_empresa", "pap_tipo_cobranca", "pap_valor", "pap_apagado", "pap_tipo_veiculo"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "itens_planilha_setor": {
    version: "itens_planilha_setor@1",
    payloadFields: ["its_id", "its_setor", "its_item", "its_descricao", "its_empresa", "its_tipo_cobranca", "its_valor", "its_apagado", "its_tipo_veiculo", "its_valor_novo"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "contas": {
    version: "contas@1",
    payloadFields: ["ct_pix_chave", "ct_idtransaction", "ct_plataforma", "ct_id"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: ["ct_bloq", "ct_pix_id", "ct_bloq_digitableline", "ct_bloq_barcode", "ct_bloq_url", "ct_bloq_codegateway", "cl_bloq_intermediador_nome", "cl_bloq_intermediador_id"],
    structureOnly: false,
  },
  "auto_socorro_planilha": {
    version: "auto_socorro_planilha@1",
    payloadFields: ["asp_id", "asp_auto_socorro", "asp_item", "asp_descricao", "asp_empresa", "asp_tipo_cobranca", "asp_valor", "asp_apagado", "asp_tipo_veiculo"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "leilao_nome": { version: "leilao_nome@1", payloadFields: ["le_id", "le_empresa", "le_nome", "le_apagado", "le_data", "le_classificacao", "le_cadastro", "le_status", "le_data_edital"], attachmentFields: [], redactedFields: [], structureFields: [], structureOnly: false },
  "leilao_classificacao": { version: "leilao_classificacao@1", payloadFields: ["lc_id", "lc_empresa", "lc_nome", "lc_apagado"], attachmentFields: [], redactedFields: [], structureFields: [], structureOnly: false },
  "leilao_veiculos": { version: "leilao_veiculos@1", payloadFields: ["lv_id", "lv_id_leilao", "lv_id_veic", "lv_classificacao", "lv_status", "lv_apagado", "lv_valor_divida", "lv_valor_arremate"], attachmentFields: [], redactedFields: [], structureFields: [], structureOnly: false },
  "classificacao_veiculos": { version: "classificacao_veiculos@1", payloadFields: ["cv_id", "cv_nome", "cv_dias"], attachmentFields: [], redactedFields: [], structureFields: [], structureOnly: false },
  "conferencia_evidencia": {
    version: "conferencia_evidencia@1",
    payloadFields: ["signals", "frozenUnpaid", "openCharge", "items", "batchReceipt", "batchNothingBilled"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  // B-LEG-M05-05 F1 — fontes documentadas sem linhas no acervo do sistema antigo.
  "perc_rateio_contas": {
    version: "perc_rateio_contas@1",
    payloadFields: [],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: true,
  },
  "rateio_contas": {
    version: "rateio_contas@1",
    payloadFields: [],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: true,
  },
  // B-LEG-M08-08 F1 — registro completo das 14 tabelas de pessoas do sistema antigo.
  "itens_planilha_setor_split": {
    version: "itens_planilha_setor_split@1",
    payloadFields: [
      "ips_id", "ips_id_ips", "ips_empresa", "ips_patio", "ips_id_s2p",
      "ips_tipo_pessoa", "ips_id_pessoa", "ips_apagado", "ips_perc"
    ],
    attachmentFields: [
    ],
    redactedFields: [
    ],
    structureFields: [
    ],
    structureOnly: false,
  },
  "patio_split": {
    version: "patio_split@1",
    payloadFields: [
      "ps_id", "ps_empresa", "ps_patio", "ps_id_s2p", "ps_id_pessoa",
      "ps_tipo_pessoa", "ps_nome_pessoa", "ps_apagado", "ps_perc"
    ],
    attachmentFields: [
    ],
    redactedFields: [
    ],
    structureFields: [
    ],
    structureOnly: false,
  },
  "patios": {
    version: "patios@1",
    payloadFields: [
      "pa_id", "pa_descricao", "pa_empresa", "pa_setor", "pa_apagado",
      "pa_perc", "pa_cpfcnpj", "pa_rgie", "pa_razao",
      "pa_fantasia", "pa_endereco", "pa_end_num", "pa_end_comp", "pa_bairro",
      "pa_cidade", "pa_uf", "pa_cep", "pa_fone", "pa_email",
      "pa_resp_nome", "pa_resp_cpf", "pa_conta_num", "pa_conta_num_dig", "pa_conta_agencia",
      "pa_conta_agengia_dig", "pa_conta_cod_banco", "pa_conta_tipo", "pa_s2p_id", "pa_delegacia",
      "pa_caixa", "pa_latitude", "pa_longitude", "pa_cod_cid", "pa_iss",
      "pa_icms"
    ],
    attachmentFields: [
    ],
    redactedFields: [
      "pa_url_cameras", "pa_s2p_token", "pa_s2p_secretkey", "pa_s2p_tokensandbox", "pa_s2p_secretkeysandbox"
    ],
    structureFields: [
    ],
    structureOnly: false,
  },
  "pessoas": {
    version: "pessoas@1",
    payloadFields: [
      "pe_id", "pe_empresa", "pe_razao", "pe_fantasia", "pe_endereco",
      "pe_end_num", "pe_end_comp", "pe_bairro", "pe_cidade", "pe_uf",
      "pe_cep", "pe_rgie", "pe_cpfcnpj", "pe_fone", "pe_email",
      "pe_cont", "pe_fonecont", "pe_celular", "pe_banco1", "pe_ag1",
      "pe_cc1", "pe_contbanco1", "pe_banco2", "pe_ag2", "pe_cc2",
      "pe_contbanco2", "pe_cadastro", "pe_funcionario", "pe_observ", "pe_cod_cid",
      "pe_ativo", "pe_apagado", "pe_cliente", "pe_fornecedor", "pe_auto_socorro",
      "pe_patio", "pe_percentual", "pe_latitude", "pe_longitude", "pe_financeira"
    ],
    attachmentFields: [
    ],
    redactedFields: [
    ],
    structureFields: [
    ],
    structureOnly: false,
  },
  "plataforma_pessoa": {
    version: "plataforma_pessoa@1",
    payloadFields: [
      "pp_id", "pp_id_plataforma", "pp_id_pessoa", "pp_tipo_pessoa", "pp_id_pessoanaplataforma"
    ],
    attachmentFields: [
    ],
    redactedFields: [
      "pp_token", "pp_secretkey", "pp_tokensandbox", "pp_secretkeysandbox"
    ],
    structureFields: [
    ],
    structureOnly: false,
  },
  "veiculos": {
    version: "veiculos@2",
    payloadFields: [
      "ve_id", "ve_setor", "ve_patio", "ve_origem", "ve_tipo_veiculo",
      "ve_data_entrada", "ve_hora_entrada", "ve_usuario_entrada", "ve_status", "ve_drv",
      "ve_veic_placa", "ve_veic_chassi", "ve_veic_motor", "ve_veic_renavan", "ve_veic_marca",
      "ve_veic_modelo", "ve_veic_cor", "ve_veic_marca_fipe", "ve_veic_modelo_fipe", "ve_veic_ano",
      "ve_veic_lacre", "ve_veic_chave", "ve_veic_local_chave", "ve_prop_nome", "ve_prop_cpfcnpj",
      "ve_prop_cnh", "ve_prop_end", "ve_prop_end_num", "ve_prop_end_compl", "ve_prop_bairro",
      "ve_prop_cidade", "ve_prop_uf", "ve_prop_cep", "ve_prop_fone", "ve_prop_email",
      "ve_prop_estrangeiro", "ve_prop_cod_estrangeiro", "ve_prop_cod_pais", "ve_prop_cod_cid", "ve_data_saida",
      "ve_hora_saida", "ve_usuario_saida", "ve_historico", "ve_empresa", "ve_apagado",
      "ve_uop", "ve_referencia", "ve_auto_socorro", "ve_data_pagto", "ve_condutor_nome",
      "ve_condutor_cpf", "ve_condutor_cnh", "ve_condutor_fone", "ve_condutor_end", "ve_condutor_end_num",
      "ve_condutor_end_compl", "ve_condutor_bairro", "ve_condutor_cidade", "ve_condutor_uf", "ve_condutor_cep",
      "ve_condutor_estrangeiro", "ve_condutor_cod_estrangeiro", "ve_condutor_cod_pais", "ve_condutor_cod_cid", "ve_obs_entrada",
      "ve_obs_saida", "ve_obs_agente", "ve_confirmado",
      "ve_nome_foto_adicional1", "ve_nome_foto_adicional2", "ve_nome_foto_adicional3", "ve_nome_foto_adicional4", "ve_nome_foto_adicional5",
      "ve_nome_foto_adicional6", "ve_nome_foto_adicional7", "ve_nome_foto_adicional8", "ve_nome_foto_adicional9", "ve_nome_foto_adicional10",
      "ve_nome_foto_adicional11",
      "ve_tipo_dfe", "ve_chave_dfe",
      "ve_num_dfe", "ve_data_dfe", "ve_obs_dfe", "ve_trans_conv_ant", "ve_hora_chamado",
      "ve_hora_chegada", "ve_km_percorrido", "ve_link_dfe", "ve_link2_dfe", "ve_link3_dfe",
      "ve_link4_dfe", "ve_destino", "ve_autoridade", "ve_motorista", "ve_id_chamado",
      "ve_tem_vistoria_saida", "ve_motivo_chamado", "ve_plataforma", "ve_valor", "ve_valor_pago",
      "ve_cid_origem", "ve_cid_destino", "ve_proc_nome", "ve_proc_cpfcnpj", "ve_proc_cnh",
      "ve_proc_cep", "ve_proc_end", "ve_proc_end_num", "ve_proc_end_compl", "ve_proc_bairro",
      "ve_proc_cidade", "ve_proc_uf", "ve_proc_fone", "ve_proc_estrangeiro", "ve_proc_cod_estrangeiro",
      "ve_proc_cod_pais", "ve_proc_cod_cid", "ve_tem_procurador",
      "ve_qnt_foto_reparo", "ve_qnt_foto_docto",
      "ve_tem_reparo", "ve_doctoPDF1",
      "ve_doctoPDF2", "ve_doctoPDF3", "ve_doctoPDF4", "ve_doctoPDF5", "ve_doctoPDF6",
      "ve_doctoPDF7", "ve_doctoPDF8", "ve_num_inquerito", "ve_num_processo", "ve_num_re",
      "ve_num_bem", "ve_pagador_nome", "ve_pagador_cpf", "ve_pagador_fone", "ve_data_lancto",
      "ve_leilao_entrada", "ve_leilao_num", "ve_leilao_data", "ve_leilao_lote", "ve_leilao_class",
      "ve_nf_para", "ve_uf_origem", "ve_uf_destino", "ve_cod_cid_origem", "ve_cod_cid_destino",
      "ve_prop_rgie", "ve_cons_final"
    ],
    attachmentFields: [
    ],
    redactedFields: [
    ],
    structureFields: [
    ],
    structureOnly: false,
  },
  "veiculos_adicional": {
    version: "veiculos_adicional@1",
    payloadFields: [
      "vea_id", "vea_id_veic", "vea_empresa", "vea_financiado", "vea_financeira",
      "vea_tem_renajud", "vea_num_processo", "vea_comprador_nome", "vea_comprador_cpfcnpj", "vea_comprador_end",
      "vea_comprador_end_num", "vea_comprador_end_compl", "vea_comprador_bairro", "vea_comprador_cidade", "vea_comprador_uf",
      "vea_comprador_cep", "vea_comprador_rg", "vea_comprador_email", "vea_comprador_fone", "vea_notificado",
      "vea_data_envio", "vea_data_retorno", "vea_id_notificacao", "vea_roubo", "vea_pendencias",
      "vea_val_pendencias", "vea_situacao", "vea_motivo", "vea_qnt_autos", "vea_bloqueio",
      "vea_leilao_drv", "vea_leilao_chassi", "vea_leilao_renavan", "vea_consulta_inicial", "vea_consulta_final",
      "vea_consulta_proprietario", "vea_divergencia_cadastral"
    ],
    attachmentFields: [
    ],
    redactedFields: [
    ],
    structureFields: [
    ],
    structureOnly: false,
  },
  "veiculos_apresentar": {
    version: "veiculos_apresentar@1",
    payloadFields: [
      "ve_id", "ve_veic_placa", "ve_veic_chassi", "ve_veic_renavan", "ve_veic_marca",
      "ve_veic_modelo", "ve_veic_cor", "ve_prop_nome", "ve_prop_cpfcnpj", "ve_prop_cnh",
      "ve_prop_end", "ve_prop_end_num", "ve_prop_end_compl", "ve_prop_bairro", "ve_prop_cidade",
      "ve_prop_uf", "ve_prop_cep", "ve_prop_fone", "ve_data_saida", "ve_data_apresentacao",
      "ve_empresa", "ve_apagado", "ve_reparo", "ve_confirmado", "ve_status",
      "ve_obs", "ve_data_baixa", "ve_usuario", "ve_notificado"
    ],
    attachmentFields: [
    ],
    redactedFields: [
    ],
    structureFields: [
    ],
    structureOnly: false,
  },
  "veiculos_autorizados": {
    version: "veiculos_autorizados@1",
    payloadFields: [
      "va_id", "va_placa", "va_placa_reboque", "va_data", "va_liberado_ate",
      "va_usuario", "va_empresa", "va_prop_nome", "va_prop_cpfcnpj", "va_prop_cnh",
      "va_prop_cep", "va_prop_end", "va_prop_end_num", "va_prop_end_compl", "va_prop_bairro",
      "va_prop_cidade", "va_prop_uf", "va_apagado", "va_marca", "va_modelo",
      "va_prop_fone"
    ],
    attachmentFields: [
    ],
    redactedFields: [
    ],
    structureFields: [
    ],
    structureOnly: false,
  },
  "veiculos_documentos": {
    version: "veiculos_documentos@1",
    payloadFields: [
      "vd_id", "vd_id_veiculo", "vd_placa", "vd_data", "vd_hora",
      "vd_tipo_documento", "vd_usuario", "vd_empresa", "vd_prop_nome", "vd_prop_cpfcnpj",
      "vd_prop_cnh", "vd_prop_cep", "vd_prop_end", "vd_prop_end_num", "vd_prop_end_compl",
      "vd_prop_bairro", "vd_prop_cidade", "vd_prop_uf", "vd_prop_fone", "vd_lib_nome",
      "vd_lib_cpfcnpj", "vd_lib_cnh", "vd_lib_cep", "vd_lib_end", "vd_lib_end_num",
      "vd_lib_end_compl", "vd_lib_bairro", "vd_lib_cidade", "vd_lib_uf", "vd_lib_fone",
      "vd_resp_nome", "vd_resp_cpf", "vd_obs", "vd_apagado", "vd_proc_nome",
      "vd_proc_cpfcnpj", "vd_proc_cnh", "vd_proc_cep", "vd_proc_end", "vd_proc_end_num",
      "vd_proc_end_compl", "vd_proc_bairro", "vd_proc_cidade", "vd_proc_uf", "vd_proc_fone",
      "vd_tem_procurador", "vd_placa_lib", "vd_placa_reboque", "vd_tem_reparo", "vd_dias_reparo",
      "vd_veic_conv", "vd_placa_transp"
    ],
    attachmentFields: [
    ],
    redactedFields: [
    ],
    structureFields: [
    ],
    structureOnly: false,
  },
  "veiculos_emails": {
    version: "veiculos_emails@1",
    payloadFields: [
    ],
    attachmentFields: [
    ],
    redactedFields: [
    ],
    structureFields: [
      "ve_id", "ve_id_veic", "ve_tipo_pessoa", "ve_email"
    ],
    structureOnly: true,
  },
  "veiculos_enderecos": {
    version: "veiculos_enderecos@1",
    payloadFields: [
    ],
    attachmentFields: [
    ],
    redactedFields: [
    ],
    structureFields: [
      "ve_id", "ve_id_veic", "ve_tipo_pessoa", "ve_end_tipo_logradouro", "ve_end_logradouro",
      "ve_end_num", "ve_end_compl", "ve_end_bairro", "ve_end_cidade", "ve_end_uf",
      "ve_end_cep"
    ],
    structureOnly: true,
  },
  "veiculos_fones": {
    version: "veiculos_fones@1",
    payloadFields: [
    ],
    attachmentFields: [
    ],
    redactedFields: [
    ],
    structureFields: [
      "vf_id", "vf_id_veic", "vf_tipo_pessoa", "vf_fone"
    ],
    structureOnly: true,
  },
  "veiculos_pessoas": {
    version: "veiculos_pessoas@1",
    payloadFields: [
    ],
    attachmentFields: [
    ],
    redactedFields: [
    ],
    structureFields: [
      "vp_id", "vp_id_veic", "vp_tipo_pessoa", "vp_docto", "vp_tipo_docto",
      "vp_nome", "vp_nacto", "vp_data_consulta", "vp_email", "vp_end_tipo_logradouro",
      "vp_end_logradouro", "vp_end_num", "vp_end_compl", "vp_end_bairro", "vp_end_cidade",
      "vp_end_uf", "vp_end_cep", "vp_idade", "vp_rg", "vp_nome_mae",
      "vp_sexo", "vp_situacao_docto"
    ],
    structureOnly: true,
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
    version: "atendimento@2",
    payloadFields: [
      "at_id", "at_data", "at_hora", "at_autoridade", "at_empresa", "at_setor", "at_delegacia", "at_uop",
      "at_cidade", "at_autoridade_latitude", "at_autoridade_longitude", "at_motorista",
      "at_motorista_latitude", "at_motorista_longitude", "at_motorista_nome", "at_km_ate_chegada", "at_km_ate_entrega",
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
    version: "atendimento_seguradora@2",
    payloadFields: [
      "at_id", "at_usuario", "at_data", "at_hora", "at_ocorrencia_tipo", "at_cliente", "at_empresa",
      "at_endereco", "at_uf", "at_cep", "at_ponto_referencia", "at_ocorrencia_latitude",
      "at_ocorrencia_longitude", "at_status", "at_prestador", "at_valor_prestador", "at_apagado",
      "at_nf", "at_nf_prestador", "at_fone", "at_email_resp",
    ],
    attachmentFields: [],
    redactedFields: [],
    structureFields: ["at_end_num", "at_bairro", "at_cidade"],
    structureOnly: false,
  },
  "autoridades": {
    version: "autoridades@2",
    payloadFields: [
      "au_id", "au_empresa", "au_descricao", "au_registro", "au_uop", "au_apagado", "au_uf",
      "au_delegacia", "au_setor", "au_cidade", "au_orgao", "au_liberado", "au_lanca_foto",
      "au_cart_funcional", "au_fone", "au_email",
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
    version: "motoristas@2",
    payloadFields: ["mt_id", "mt_empresa", "mt_auto_socorro", "mt_apagado", "mt_placa", "mt_descricao"],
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
    version: "conta_corrente@2",
    payloadFields: ["cc_plataforma", "cc_tipo_pessoa", "cc_id", "cc_id_plataforma", "cc_id_pessoa", "cc_docto", "cc_saldo", "cc_bloq", "cc_pix_chave", "cc_status_nome", "cc_idtransaction", "cc_bloq_digitableline", "cc_bloq_barcode", "cc_bloq_url", "cc_bloq_codegateway", "cc_bloq_aceite", "cc_bloq_intermediador_nome", "cc_bloq_intermediador_id", "cc_empresa", "cc_cart_id_adquirente", "cc_cart_cod_autorizacao", "card_last4"],
    attachmentFields: [],
    redactedFields: ["cc_json", "cc_cart_token", "cc_cart_num"],
    structureFields: ["cc_pix_id"],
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
    version: "itens_planilha@3",
    payloadFields: ["it_franquia", "it_cobranca_max", "it_descricao", "it_apagado", "it_id", "it_empresa"],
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
  // B-LEG-M02-15a (E2.3-D3) — as seis tabelas de vistoria do pátio: o projetor grava o original
  // inteiro no acervo; as colunas de assinatura viram anexo pendente (attachmentFields).
  "vistoria": {
    version: "vistoria@1",
    payloadFields: ["vev_id", "vev_id_veiculo", "vev_auto_socorro", "vev_localidade", "vev_marca", "vev_modelo", "vev_quant_portas", "vev_ano_veiculo", "vev_placa_veiculo", "vev_cor_veiculo", "vev_tipo_combustivel", "vev_quant_combustivel", "vev_km", "vev_chave", "vev_data_vistoria", "vev_estado_pneu", "vev_vd_blindado", "vev_direcao", "vev_motor_partida", "vev_triangulo", "vev_vidro_frente", "vev_vidro_traseiro", "vev_banco", "vev_macaco", "vev_prob_motor", "vev_chave_roda", "vev_rodas", "vev_crlv", "vev_sensor_re", "vev_cambio", "vev_estepe", "vev_som", "vev_lataria", "vev_grade", "vev_chave_reserva", "vev_tapecaria", "vev_manual", "vev_airbag", "vev_abs", "vev_pmotor", "vev_teto_solar", "vev_ar", "vev_delaminado", "vev_chassi_ox", "vev_capo", "vev_parabrisa", "vev_limp_parabrisa", "vev_tem_chave", "vev_chassi_remarcado", "vev_parachoque_d", "vev_farol_e", "vev_farol_milha_e", "vev_farol_milha_d", "vev_lanterna_dianteiro_e", "vev_farol_d", "vev_lanterna_dianteiro_d", "vev_paralama_dianteiro_d", "vev_retrovisor_direito", "vev_porta_dianteiro_d", "vev_porta_traseira_d", "vev_lateral_traseiro_d", "vev_vidro_lateral_d", "vev_roda_dianteira_d", "vev_roda_traseira_d", "vev_pneu_dianteiro_d", "vev_pneu_traseiro_d", "vev_lanterna_traseiro_d", "vev_lanterna_traseiro_e", "vev_capo_traseiro", "vev_parachoque_t", "vev_lateral_traseiro_e", "vev_vidro_lateral_e", "vev_porta_traseira_e", "vev_porta_dianteira_e", "vev_retrovisor_e", "vev_paralama_dianteiro_e", "vev_pneu_dianteiro_e", "vev_pneu_traseiro_e", "vev_roda_dianteira_e", "vev_roda_traseira_e", "vev_teto", "vev_banco_dianteiro_d", "vev_banco_traseiro", "vev_banco_dianteiro_e", "vev_painel_instrumentos", "vev_forracao_porta_d_d", "vev_forracao_porta_d_e", "vev_forracao_porta_t_d", "vev_forracao_porta_t_e", "vev_pintura", "vev_bateria", "vev_valor_veiculo", "vev_obs", "vev_es", "vev_frisos_laterais"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "vistoria1": {
    version: "vistoria1@1",
    payloadFields: ["vi_id", "vi_id_veiculo", "vi_es", "vi_data", "vi_hora", "vi_pneus_dianteiros", "vi_pneus_traseiros", "vi_retrovisor_eletrico", "vi_retrovisor_comum", "vi_frisos_laterais", "vi_farol_milha", "vi_farol_neblina", "vi_rodas_liga", "vi_rodas_aco", "vi_calotas", "vi_chaves", "vi_chave_codificada", "vi_bateria", "vi_radio", "vi_radio_cd_player", "vi_radio_transmissor", "vi_caixa_selada", "vi_painel_digital", "vi_painel_analogico", "vi_geladeira", "vi_cozinha", "vi_acendedor_cigarro", "vi_alto_falantes", "vi_amplificador", "vi_antena_eletrica", "vi_antena_comum", "vi_antena_interna", "vi_console", "vi_tapetes", "vi_tampao_traseiro", "vi_buzina_ar_eletrica", "vi_banco_dianteiro_d", "vi_banco_dianteiro_e", "vi_banco_traseiro", "vi_alarme", "vi_extintor", "vi_estepe", "vi_triangulo", "vi_macaco", "vi_protecao_carter", "vi_suspensao", "vi_interclima", "vi_ar_condicionado", "vi_tacografo", "vi_rodoar", "vi_localizador_gps", "vi_documentos", "vi_compart_motor", "vi_etiq_batente_porta", "vi_etiq_assoalho", "vi_gravacao_vis_vidro_d", "vi_gravacao_vis_vidro_t", "vi_gravacao_vis_vidro_dd", "vi_gravacao_vis_vidro_de", "vi_gravacao_vis_vidro_td", "vi_gravacao_vis_vidro_te", "vi_placa_lacre", "vi_motor", "vi_cambio", "vi_chave_roda", "vi_km", "vi_nchassi", "vi_nmotor", "vi_quantcombustivel", "vi_obs"],
    attachmentFields: [],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "vistoriacarro": {
    version: "vistoriacarro@1",
    payloadFields: ["vi_id", "vi_id_veic", "tipo", "vi_placa", "vi_chave_ignicao", "vi_painel", "vi_tacografo", "vi_radio", "vi_auto_falante", "vi_banco_d", "vi_banco_t", "vi_retrovisor_d", "vi_retrovisor_e", "vi_farol_d", "vi_farol_t", "vi_lanterna_d", "vi_lanterna_e", "vi_paralama_d", "vi_paralama_t", "vi_parabrisa", "vi_limp_parabrisa", "vi_buzina", "vi_vidros_ld_let", "vi_vidros_td_tet", "vi_vidros_t", "vi_retrovisor_c", "vi_pneus_t_d", "vi_pneus_t_e", "vi_roda_liga", "vi_roda_aco", "vi_antena", "vi_estepe", "vi_triangulo", "vi_macaco", "vi_chave_rodas", "vi_obs", "vi_data", "vi_hora", "vi_es", "vi_usuario", "vi_km", "vi_qntcombustivel", "vi_vidros_d", "vi_grav_vidros_d", "vi_grav_vidros_t", "vi_placa_tras", "vi_amplificador", "vi_caixa_selada", "vi_vidros_e", "vi_grav_vidros_e", "vi_banco_e", "vi_painel_dig", "vi_bateria", "vi_motor"],
    attachmentFields: ["vi_assinatura", "vi_assinatura_responsavel"],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "vistoriamoto": {
    version: "vistoriamoto@1",
    payloadFields: ["vi_id", "vi_id_veic", "tipo", "vi_km", "vi_qntcombustivel", "vi_painel", "vi_chave_ignicao", "vi_suporte_celular", "vi_espelho_retrovisor", "vi_retrovisor_esq", "vi_manete", "vi_manete_esq", "vi_antena", "vi_farol_d", "vi_seta_diant", "vi_seta_diant_esq", "vi_paralama_d", "vi_pneu_d", "vi_roda_liga", "vi_roda_ferro", "vi_buzina", "vi_motor_ld", "vi_transmissao", "vi_escapamento", "vi_banco", "vi_bau", "vi_pneu_t", "vi_farol_tras", "vi_seta_tras", "vi_seta_tras_esq", "vi_paralama_t", "vi_placa", "vi_obs", "vi_data", "vi_hora", "vi_es", "vi_usuario"],
    attachmentFields: ["vi_assinatura", "vi_assinatura_responsavel"],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "vistoriacaminhao": {
    version: "vistoriacaminhao@1",
    payloadFields: ["vi_id", "vi_id_veic", "tipo", "vi_placa", "vi_chave_ignicao", "vi_painel", "vi_tacografo", "vi_radio", "vi_banco_d", "vi_banco_t", "vi_retrovisor_d", "vi_retrovisor_e", "vi_farol_d", "vi_farol_e", "vi_calotas", "vi_alerta_d", "vi_alerta_e", "vi_lanterna_d", "vi_lanterna_e", "vi_paralama_d", "vi_paralama_e", "vi_parabrisa", "vi_limp_parabrisa", "vi_buzina", "vi_vidros_ld_let", "vi_vidros_td_tet", "vi_retrovisor_c", "vi_vidros_t", "vi_pneus_t_d", "vi_pneus_t_e", "vi_roda_liga", "vi_roda_aco", "vi_antena", "vi_estepe", "vi_chave_rodas", "vi_triangulo", "vi_macaco", "vi_climatizador", "vi_modulo", "vi_extintor", "vi_obs", "vi_data", "vi_hora", "vi_es", "vi_usuario", "vi_km", "vi_qntcombustivel", "vi_vidros_d", "vi_vidros_e", "vi_grav_vidros_d", "vi_grav_vidros_e", "vi_grav_vidros_t", "vi_placa_tras", "vi_amplificador", "vi_caixa_selada", "vi_tanque", "vi_banco_e", "vi_bateria", "vi_motor"],
    attachmentFields: ["vi_assinatura", "vi_ass_cliente", "vi_assinatura_responsavel"],
    redactedFields: [],
    structureFields: [],
    structureOnly: false,
  },
  "vistoriareboque": {
    version: "vistoriareboque@1",
    payloadFields: ["vi_id", "vi_id_veic", "tipo", "vi_placa", "vi_lateral_d", "vi_lateral_e", "vi_alerta_d_e", "vi_alerta_t_e", "vi_lanterna_d", "vi_lanterna_e", "vi_pneus_l_e", "vi_pneus_l_d", "vi_pneus_t_d", "vi_pneus_t_e", "vi_cozinha", "vi_geladeira", "vi_caixaferramentas", "vi_gas", "vi_obs", "vi_data", "vi_hora", "vi_es", "vi_usuario", "vi_estepe"],
    attachmentFields: ["vi_assinatura", "vi_assinatura_responsavel"],
    redactedFields: [],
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
  "legacy_base64",
] as const;
export type HistoricalAttachmentKind = (typeof HISTORICAL_ATTACHMENT_KINDS)[number];

export const HISTORICAL_ATTACHMENT_STATUSES = ["stored", "missing", "quarantine", "scan_failed", "pending_ingestion"] as const;
export type HistoricalAttachmentStatus = (typeof HISTORICAL_ATTACHMENT_STATUSES)[number];

export const HISTORICAL_LINK_CONFIDENCES = ["exact", "by_rule", "pending"] as const;
export type HistoricalLinkConfidence = (typeof HISTORICAL_LINK_CONFIDENCES)[number];

// B-LEG-M02-15b-fix (PR-2) — contrato de escopo do acervo: recorte do ator para o registro histórico.
// ORGANIZATION vê tudo; o resto vê por filial (branch_id) e pelo vínculo de pátio do registro (record_yard).
export type LegacyArchiveRecordScope = {
  readonly organizationWide: boolean;
  readonly branchIds: readonly string[];
  readonly yardIds: readonly string[];
};

// B-LEG-M08-08 F2 (EMENDA-ANEXO G1 / ERRATAS-ANEXO-R2 A2 / ERRATAS-CONF-ANEXO D1):
// as 13 colunas de anexo de veiculos ficam no payload privado veiculos@2 exatamente como vieram.
// 11 nomes (string, inclusive "", ou null) e 2 contadores (inteiro seguro >= 0, null, "" ou raw sujo explicado).
export const LEGACY_M08_VEICULOS_ATTACHMENT_COLUMNS = [
  "ve_nome_foto_adicional1", "ve_nome_foto_adicional2", "ve_nome_foto_adicional3",
  "ve_nome_foto_adicional4", "ve_nome_foto_adicional5", "ve_nome_foto_adicional6",
  "ve_nome_foto_adicional7", "ve_nome_foto_adicional8", "ve_nome_foto_adicional9",
  "ve_nome_foto_adicional10", "ve_nome_foto_adicional11",
  "ve_qnt_foto_reparo", "ve_qnt_foto_docto",
] as const;
export type LegacyM08VeiculosAttachmentColumn = (typeof LEGACY_M08_VEICULOS_ATTACHMENT_COLUMNS)[number];

const LEGACY_M08_VEICULOS_ATTACHMENT_NAME_COLUMNS: ReadonlySet<string> = new Set(
  LEGACY_M08_VEICULOS_ATTACHMENT_COLUMNS.filter((column) => column.startsWith("ve_nome_foto_adicional")),
);
const LEGACY_M08_VEICULOS_ATTACHMENT_COUNTER_COLUMNS: ReadonlySet<string> = new Set([
  "ve_qnt_foto_reparo", "ve_qnt_foto_docto",
]);

// Preserva o valor original da coluna de anexo de veiculos no payload privado (sem eco, sem conversao destrutiva).
export function preserveLegacyVehicleAttachmentValue(column: string, value: unknown): LegacyArchiveJsonValue {
  if (LEGACY_M08_VEICULOS_ATTACHMENT_NAME_COLUMNS.has(column)) {
    if (value === null || value === undefined) return null;
    if (typeof value === "string") return value;
    return value as LegacyArchiveJsonValue;
  }
  if (value === null || value === undefined) return null;
  if (value === "") return "";
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    if (/^(0|[1-9][0-9]*)$/.test(value)) {
      const parsed = Number(value);
      if (Number.isSafeInteger(parsed)) return parsed;
    }
    return value;
  }
  return value as LegacyArchiveJsonValue;
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function assertLegacyVehicleAttachmentName(value: unknown, path: string): void {
  if (value === null) return;
  if (typeof value !== "string") {
    throw new LegacyArchiveProjectionError(`attachment_name_not_string:${path}`);
  }
  if (value === "") return;
  const backslash = String.fromCharCode(92);
  if (value.includes("/") || value.includes(backslash) || value.includes(":") || value.includes("..") || hasControlCharacter(value)) {
    throw new LegacyArchiveProjectionError(`attachment_name_unsafe:${path}`);
  }
}

function assertLegacyVehicleAttachmentCounter(value: unknown, path: string): void {
  if (value === null || value === "") return;
  if (typeof value === "number") {
    if (Number.isSafeInteger(value) && value >= 0) return;
    throw new LegacyArchiveProjectionError(`attachment_counter_not_safe_integer:${path}`);
  }
  if (typeof value === "string") return;
  throw new LegacyArchiveProjectionError(`attachment_counter_invalid_type:${path}`);
}

const PROHIBITED_PROJECTION_KEY =
  /^(?:token|access[_-]?token|refresh[_-]?token|authorization|bearer|password|secret|bucket|storage[_-]?key|file[_-]?url|absolute[_-]?path|local[_-]?path|path|base64|file[_-]?data|binary|tenant[_-]?id)$/i;
const BASE64_DATA_URI = /^data:[^;,]+;base64,/i;
const RAW_BASE64_VALUE = /^(?:[A-Za-z0-9+/]{4}){16,}(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
// B-GRV-LEGADO-CONTEUDO (E1-01, D-DONO-1812-RESPOSTAS-1045 item 1): base64 cru só é recusado quando a
// decodificação estrita começa por assinatura de arquivo desta lista FECHADA. Texto legítimo que apenas tem
// a forma lexical de base64 (descrição longa sem espaço, hash hexadecimal) passa byte a byte.
const LEGACY_RAW_BASE64_FILE_SIGNATURES: readonly string[] = [
  "ffd8ff", // JPEG
  "89504e47", // PNG
  "47494638", // GIF
  "25504446", // PDF
  "504b0304", // ZIP / Office
  "52494646", // RIFF / WEBP
  "424d", // BMP
];

function isLegacyRawBase64File(compact: string): boolean {
  if (!RAW_BASE64_VALUE.test(compact)) return false;
  const decoded = Buffer.from(compact, "base64");
  if (decoded.toString("base64") !== compact) return false;
  const head = decoded.subarray(0, 8).toString("hex");
  return LEGACY_RAW_BASE64_FILE_SIGNATURES.some((signature) => head.startsWith(signature));
}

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
  version: string = payloadSchemaVersion(table),
): asserts payload is LegacyArchivePayloadFor<T> {
  if (!isPlainObject(payload)) {
    throw new LegacyArchiveProjectionError("payload_not_object");
  }

  const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table];
  const prior = table === "conta_corrente" && version === "conta_corrente@1" ? ["cc_plataforma"]
    : table === "itens_planilha" && version === "itens_planilha@1" ? ["it_franquia", "it_cobranca_max"]
    : table === "itens_planilha" && version === "itens_planilha@2"
      ? ["it_franquia", "it_cobranca_max", "it_descricao", "it_apagado", "it_id"] : null;
  if (!prior && version !== schema.version) throw new LegacyArchiveProjectionError("payload_schema_version_mismatch");
  const retainStructure = (M03_ARCHIVE_FINANCIAL_SOURCES as readonly string[]).includes(table);
  const allowed = new Set<string>(prior ?? [...schema.payloadFields, ...(retainStructure ? schema.structureFields : [])]);
  for (const [key, value] of Object.entries(payload)) {
    if (!allowed.has(key)) {
      throw new LegacyArchiveProjectionError(`field_not_allowed:${table}.${key}`);
    }
    if (table === "veiculos") {
      if (LEGACY_M08_VEICULOS_ATTACHMENT_NAME_COLUMNS.has(key)) {
        assertLegacyVehicleAttachmentName(value, key);
      } else if (LEGACY_M08_VEICULOS_ATTACHMENT_COUNTER_COLUMNS.has(key)) {
        assertLegacyVehicleAttachmentCounter(value, key);
      }
    }
    if (table === "conta_corrente" && key === "card_last4" && (typeof value !== "string" || !/^\*{12}\d{4}$/.test(value))) {
      throw new LegacyArchiveProjectionError("invalid_card_mask");
    }
    assertSafeJson(value, key);
  }
}

function assertSafeJson(value: unknown, path: string): void {
  if (value === null || typeof value === "number" || typeof value === "boolean") return;
  if (typeof value === "string") {
    const compact = value.replace(/\s/g, "");
    if (BASE64_DATA_URI.test(value) || isLegacyRawBase64File(compact)) {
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

// Moram aqui, e não nos validadores, para quem só lê a lista (a prova da tela) não carregar o cliente do banco.
export const LEGACY_ARCHIVE_F08B_LINKED_SOURCES: ReadonlySet<LegacyArchiveSourceTable> = new Set([
  "patios", "patio_split", "itens_planilha_setor_split",
]);

// B-LEG-M07-08 — o arquivo fiscal antigo é leitura financeira: exige `legacy_archive:read_financial`.
export const FINANCE_ARCHIVE_PROJECTED_SOURCES: ReadonlySet<LegacyArchiveSourceTable> = new Set([
  "conta_corrente", "contas", "documentos_fiscais", "itens_planilha_setor", "itens_planilha",
  "patios_planilha", "auto_socorro_planilha", "itens_planilha_setor_antiga", "patio_split",
  "itens_planilha_setor_split", "plataforma", "plataforma_valores", "tabela_servicos",
]);

export const FINANCIAL_LEGACY_SOURCES: readonly LegacyArchiveSourceTable[] = [
  ...M03_ARCHIVE_FINANCIAL_SOURCES,
  "conferencia_evidencia", "webhook", "itens_planilha_setor_antiga",
  "documentos_fiscais", "tabela_servicos", "unid_fed", ...LEGACY_ARCHIVE_F08B_LINKED_SOURCES, "pessoas",
];
