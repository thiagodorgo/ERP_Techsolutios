// B-LEG-M08-08 F1 — inventário puro das 19 tabelas de pessoas do sistema antigo.
// A projeção viva pertence à F2; esta fatia fixa o censo e o destino de cada coluna.
import type { LegacyColumnInventoryRow, LegacyColumnPlan } from "../legacy-column-plan.js";
import {
  LEGACY_ARCHIVE_PAYLOAD_SCHEMAS,
  LEGACY_M08_VEICULOS_ATTACHMENT_COLUMNS,
} from "../../legacy-archive/legacy-archive.types.js";

export const LEGACY_M08_TABLES = [
  "atendimento", "atendimento_seguradora", "autoridades", "conta_corrente",
  "itens_planilha_setor_split", "motoristas", "patio_split", "patios", "pessoas",
  "plataforma_pessoa", "veiculos", "veiculos_adicional", "veiculos_apresentar",
  "veiculos_autorizados", "veiculos_documentos", "veiculos_emails",
  "veiculos_enderecos", "veiculos_fones", "veiculos_pessoas",
] as const;
export type LegacyM08Table = (typeof LEGACY_M08_TABLES)[number];
export type LegacyM08Row = Readonly<Record<string, unknown>>;

export const LEGACY_M08_KEY_COLUMNS: Record<LegacyM08Table, string> = {
  atendimento: "at_id", atendimento_seguradora: "at_id", autoridades: "au_id",
  conta_corrente: "cc_id", itens_planilha_setor_split: "ips_id", motoristas: "mt_id",
  patio_split: "ps_id", patios: "pa_id", pessoas: "pe_id", plataforma_pessoa: "pp_id",
  veiculos: "ve_id", veiculos_adicional: "vea_id", veiculos_apresentar: "ve_id",
  veiculos_autorizados: "va_id", veiculos_documentos: "vd_id", veiculos_emails: "ve_id",
  veiculos_enderecos: "ve_id", veiculos_fones: "vf_id", veiculos_pessoas: "vp_id",
};

export const LEGACY_M08_ARCHIVED_TABLES: readonly LegacyM08Table[] = [
  "itens_planilha_setor_split", "patio_split", "patios", "pessoas", "plataforma_pessoa",
  "veiculos", "veiculos_adicional", "veiculos_apresentar", "veiculos_autorizados",
  "veiculos_documentos", "veiculos_emails", "veiculos_enderecos", "veiculos_fones",
  "veiculos_pessoas",
];
export const LEGACY_M08_PROJECT_ONLY_TABLES: readonly LegacyM08Table[] = [
  "atendimento", "atendimento_seguradora", "autoridades", "conta_corrente", "motoristas",
];

const COLUMN_COUNT: Readonly<Record<LegacyM08Table, number>> = {
  atendimento: 1, atendimento_seguradora: 2, autoridades: 2, conta_corrente: 1,
  itens_planilha_setor_split: 1, motoristas: 1, patio_split: 1, patios: 14,
  pessoas: 10, plataforma_pessoa: 1, veiculos: 43, veiculos_adicional: 10,
  veiculos_apresentar: 11, veiculos_autorizados: 11, veiculos_documentos: 34,
  veiculos_emails: 4, veiculos_enderecos: 11, veiculos_fones: 4, veiculos_pessoas: 22,
};

export function compileLegacyM08ColumnPlan(rows: readonly LegacyColumnInventoryRow[]): readonly LegacyColumnPlan[] {
  if (rows.length !== 184) throw new Error(`legacy_m08_column_count:${rows.length}`);
  const ids = new Set<string>();
  const counts = new Map<string, number>();
  const plan = rows.map((row): LegacyColumnPlan => {
    if (ids.has(row.itemId)) throw new Error(`legacy_m08_column_duplicate:${row.itemId}`);
    ids.add(row.itemId);
    const dot = row.itemId.indexOf(".");
    if (dot <= 0 || dot === row.itemId.length - 1) throw new Error(`legacy_m08_column_invalid:${row.itemId}`);
    const table = row.itemId.slice(0, dot);
    if (!(LEGACY_M08_TABLES as readonly string[]).includes(table)) throw new Error(`legacy_m08_table_unknown:${table}`);
    counts.set(table, (counts.get(table) ?? 0) + 1);
    const destination = row.usage === "sempre_vazia" ? "structure_only"
      : row.description === "correspondencia → LegacyRecordMap" ? "record_map"
      : "historical_record";
    return Object.freeze({ ...row, table, column: row.itemId.slice(dot + 1), destination });
  });
  for (const table of LEGACY_M08_TABLES) {
    const count = counts.get(table) ?? 0;
    if (count !== COLUMN_COUNT[table]) throw new Error(`legacy_m08_table_column_count:${table}:${count}`);
  }
  if (plan.filter((item) => item.destination === "structure_only").length !== 41) {
    throw new Error("legacy_m08_structure_only_count");
  }
  return Object.freeze(plan);
}

// B-LEG-M08-08 F2 (EMENDA-ANEXO G1): ordem exata das colunas de cada tabela arquivada no
// docs/migracao-legado/esquema-esperado.csv. O plano de acervo é derivado do esquema de payload
// (LEGACY_ARCHIVE_PAYLOAD_SCHEMAS), nunca do inventário de 184 colunas nem do m01/colunas.csv.
// A ordem do esquema diverge do CSV apenas em patios e veiculos; por isso a ordem é constante explícita.
export const LEGACY_M08_ARCHIVE_CSV_ORDER: Readonly<Record<string, readonly string[]>> = {
  itens_planilha_setor_split: [
    "ips_id", "ips_id_ips", "ips_empresa", "ips_patio", "ips_id_s2p",
    "ips_tipo_pessoa", "ips_id_pessoa", "ips_apagado", "ips_perc",
  ],
  patio_split: [
    "ps_id", "ps_empresa", "ps_patio", "ps_id_s2p", "ps_id_pessoa",
    "ps_tipo_pessoa", "ps_nome_pessoa", "ps_apagado", "ps_perc",
  ],
  patios: [
    "pa_id", "pa_descricao", "pa_empresa", "pa_setor", "pa_apagado", "pa_url_cameras", "pa_perc",
    "pa_cpfcnpj", "pa_rgie", "pa_razao", "pa_fantasia", "pa_endereco", "pa_end_num", "pa_end_comp",
    "pa_bairro", "pa_cidade", "pa_uf", "pa_cep", "pa_fone", "pa_email", "pa_resp_nome", "pa_resp_cpf",
    "pa_conta_num", "pa_conta_num_dig", "pa_conta_agencia", "pa_conta_agengia_dig", "pa_conta_cod_banco",
    "pa_conta_tipo", "pa_s2p_id", "pa_s2p_token", "pa_s2p_secretkey", "pa_s2p_tokensandbox",
    "pa_s2p_secretkeysandbox", "pa_delegacia", "pa_caixa", "pa_latitude", "pa_longitude", "pa_cod_cid",
    "pa_iss", "pa_icms",
  ],
  pessoas: [
    "pe_id", "pe_empresa", "pe_razao", "pe_fantasia", "pe_endereco", "pe_end_num", "pe_end_comp",
    "pe_bairro", "pe_cidade", "pe_uf", "pe_cep", "pe_rgie", "pe_cpfcnpj", "pe_fone", "pe_email",
    "pe_cont", "pe_fonecont", "pe_celular", "pe_banco1", "pe_ag1", "pe_cc1", "pe_contbanco1",
    "pe_banco2", "pe_ag2", "pe_cc2", "pe_contbanco2", "pe_cadastro", "pe_funcionario", "pe_observ",
    "pe_cod_cid", "pe_ativo", "pe_apagado", "pe_cliente", "pe_fornecedor", "pe_auto_socorro",
    "pe_patio", "pe_percentual", "pe_latitude", "pe_longitude", "pe_financeira",
  ],
  plataforma_pessoa: [
    "pp_id", "pp_id_plataforma", "pp_id_pessoa", "pp_tipo_pessoa", "pp_id_pessoanaplataforma",
    "pp_token", "pp_secretkey", "pp_tokensandbox", "pp_secretkeysandbox",
  ],
  veiculos: [
    "ve_id", "ve_setor", "ve_patio", "ve_origem", "ve_tipo_veiculo", "ve_data_entrada", "ve_hora_entrada",
    "ve_usuario_entrada", "ve_status", "ve_drv", "ve_veic_placa", "ve_veic_chassi", "ve_veic_motor",
    "ve_veic_renavan", "ve_veic_marca", "ve_veic_modelo", "ve_veic_cor", "ve_veic_marca_fipe",
    "ve_veic_modelo_fipe", "ve_veic_ano", "ve_veic_lacre", "ve_veic_chave", "ve_veic_local_chave",
    "ve_prop_nome", "ve_prop_cpfcnpj", "ve_prop_cnh", "ve_prop_end", "ve_prop_end_num", "ve_prop_end_compl",
    "ve_prop_bairro", "ve_prop_cidade", "ve_prop_uf", "ve_prop_cep", "ve_prop_fone", "ve_prop_email",
    "ve_prop_estrangeiro", "ve_prop_cod_estrangeiro", "ve_prop_cod_pais", "ve_prop_cod_cid", "ve_data_saida",
    "ve_hora_saida", "ve_usuario_saida", "ve_historico", "ve_empresa", "ve_apagado", "ve_uop",
    "ve_referencia", "ve_auto_socorro", "ve_data_pagto", "ve_condutor_nome", "ve_condutor_cpf",
    "ve_condutor_cnh", "ve_condutor_fone", "ve_condutor_end", "ve_condutor_end_num", "ve_condutor_end_compl",
    "ve_condutor_bairro", "ve_condutor_cidade", "ve_condutor_uf", "ve_condutor_cep", "ve_condutor_estrangeiro",
    "ve_condutor_cod_estrangeiro", "ve_condutor_cod_pais", "ve_condutor_cod_cid", "ve_obs_entrada",
    "ve_obs_saida", "ve_obs_agente", "ve_confirmado",
    "ve_nome_foto_adicional1", "ve_nome_foto_adicional2", "ve_nome_foto_adicional3", "ve_nome_foto_adicional4",
    "ve_nome_foto_adicional5", "ve_nome_foto_adicional6", "ve_nome_foto_adicional7", "ve_nome_foto_adicional8",
    "ve_nome_foto_adicional9", "ve_nome_foto_adicional10", "ve_nome_foto_adicional11",
    "ve_tipo_dfe", "ve_chave_dfe", "ve_num_dfe", "ve_data_dfe", "ve_obs_dfe", "ve_trans_conv_ant",
    "ve_hora_chamado", "ve_hora_chegada", "ve_km_percorrido", "ve_link_dfe", "ve_link2_dfe", "ve_link3_dfe",
    "ve_link4_dfe", "ve_destino", "ve_autoridade", "ve_motorista", "ve_id_chamado", "ve_tem_vistoria_saida",
    "ve_motivo_chamado", "ve_plataforma", "ve_valor", "ve_valor_pago", "ve_cid_origem", "ve_cid_destino",
    "ve_proc_nome", "ve_proc_cpfcnpj", "ve_proc_cnh", "ve_proc_cep", "ve_proc_end", "ve_proc_end_num",
    "ve_proc_end_compl", "ve_proc_bairro", "ve_proc_cidade", "ve_proc_uf", "ve_proc_fone",
    "ve_proc_estrangeiro", "ve_proc_cod_estrangeiro", "ve_proc_cod_pais", "ve_proc_cod_cid", "ve_tem_procurador",
    "ve_qnt_foto_reparo", "ve_qnt_foto_docto",
    "ve_tem_reparo", "ve_doctoPDF1", "ve_doctoPDF2", "ve_doctoPDF3", "ve_doctoPDF4", "ve_doctoPDF5",
    "ve_doctoPDF6", "ve_doctoPDF7", "ve_doctoPDF8", "ve_num_inquerito", "ve_num_processo", "ve_num_re",
    "ve_num_bem", "ve_pagador_nome", "ve_pagador_cpf", "ve_pagador_fone", "ve_data_lancto",
    "ve_leilao_entrada", "ve_leilao_num", "ve_leilao_data", "ve_leilao_lote", "ve_leilao_class",
    "ve_nf_para", "ve_uf_origem", "ve_uf_destino", "ve_cod_cid_origem", "ve_cod_cid_destino",
    "ve_prop_rgie", "ve_cons_final",
  ],
  veiculos_adicional: [
    "vea_id", "vea_id_veic", "vea_empresa", "vea_financiado", "vea_financeira", "vea_tem_renajud",
    "vea_num_processo", "vea_comprador_nome", "vea_comprador_cpfcnpj", "vea_comprador_end",
    "vea_comprador_end_num", "vea_comprador_end_compl", "vea_comprador_bairro", "vea_comprador_cidade",
    "vea_comprador_uf", "vea_comprador_cep", "vea_comprador_rg", "vea_comprador_email", "vea_comprador_fone",
    "vea_notificado", "vea_data_envio", "vea_data_retorno", "vea_id_notificacao", "vea_roubo",
    "vea_pendencias", "vea_val_pendencias", "vea_situacao", "vea_motivo", "vea_qnt_autos", "vea_bloqueio",
    "vea_leilao_drv", "vea_leilao_chassi", "vea_leilao_renavan", "vea_consulta_inicial", "vea_consulta_final",
    "vea_consulta_proprietario", "vea_divergencia_cadastral",
  ],
  veiculos_apresentar: [
    "ve_id", "ve_veic_placa", "ve_veic_chassi", "ve_veic_renavan", "ve_veic_marca", "ve_veic_modelo",
    "ve_veic_cor", "ve_prop_nome", "ve_prop_cpfcnpj", "ve_prop_cnh", "ve_prop_end", "ve_prop_end_num",
    "ve_prop_end_compl", "ve_prop_bairro", "ve_prop_cidade", "ve_prop_uf", "ve_prop_cep", "ve_prop_fone",
    "ve_data_saida", "ve_data_apresentacao", "ve_empresa", "ve_apagado", "ve_reparo", "ve_confirmado",
    "ve_status", "ve_obs", "ve_data_baixa", "ve_usuario", "ve_notificado",
  ],
  veiculos_autorizados: [
    "va_id", "va_placa", "va_placa_reboque", "va_data", "va_liberado_ate", "va_usuario", "va_empresa",
    "va_prop_nome", "va_prop_cpfcnpj", "va_prop_cnh", "va_prop_cep", "va_prop_end", "va_prop_end_num",
    "va_prop_end_compl", "va_prop_bairro", "va_prop_cidade", "va_prop_uf", "va_apagado", "va_marca",
    "va_modelo", "va_prop_fone",
  ],
  veiculos_documentos: [
    "vd_id", "vd_id_veiculo", "vd_placa", "vd_data", "vd_hora", "vd_tipo_documento", "vd_usuario",
    "vd_empresa", "vd_prop_nome", "vd_prop_cpfcnpj", "vd_prop_cnh", "vd_prop_cep", "vd_prop_end",
    "vd_prop_end_num", "vd_prop_end_compl", "vd_prop_bairro", "vd_prop_cidade", "vd_prop_uf", "vd_prop_fone",
    "vd_lib_nome", "vd_lib_cpfcnpj", "vd_lib_cnh", "vd_lib_cep", "vd_lib_end", "vd_lib_end_num",
    "vd_lib_end_compl", "vd_lib_bairro", "vd_lib_cidade", "vd_lib_uf", "vd_lib_fone", "vd_resp_nome",
    "vd_resp_cpf", "vd_obs", "vd_apagado", "vd_proc_nome", "vd_proc_cpfcnpj", "vd_proc_cnh", "vd_proc_cep",
    "vd_proc_end", "vd_proc_end_num", "vd_proc_end_compl", "vd_proc_bairro", "vd_proc_cidade", "vd_proc_uf",
    "vd_proc_fone", "vd_tem_procurador", "vd_placa_lib", "vd_placa_reboque", "vd_tem_reparo", "vd_dias_reparo",
    "vd_veic_conv", "vd_placa_transp",
  ],
  veiculos_emails: ["ve_id", "ve_id_veic", "ve_tipo_pessoa", "ve_email"],
  veiculos_enderecos: [
    "ve_id", "ve_id_veic", "ve_tipo_pessoa", "ve_end_tipo_logradouro", "ve_end_logradouro", "ve_end_num",
    "ve_end_compl", "ve_end_bairro", "ve_end_cidade", "ve_end_uf", "ve_end_cep",
  ],
  veiculos_fones: ["vf_id", "vf_id_veic", "vf_tipo_pessoa", "vf_fone"],
  veiculos_pessoas: [
    "vp_id", "vp_id_veic", "vp_tipo_pessoa", "vp_docto", "vp_tipo_docto", "vp_nome", "vp_nacto",
    "vp_data_consulta", "vp_email", "vp_end_tipo_logradouro", "vp_end_logradouro", "vp_end_num",
    "vp_end_compl", "vp_end_bairro", "vp_end_cidade", "vp_end_uf", "vp_end_cep", "vp_idade", "vp_rg",
    "vp_nome_mae", "vp_sexo", "vp_situacao_docto",
  ],
};

const LEGACY_M08_VEICULOS_ATTACHMENT_COLUMN_SET: ReadonlySet<string> = new Set(LEGACY_M08_VEICULOS_ATTACHMENT_COLUMNS);

// Plano de acervo puro: ordem do CSV + destino pelo esquema de payload corrente.
// Exceção G1: as 13 colunas de anexo de veiculos mantêm destino historical_attachment no plano
// (para alcançar o desvio do transformer), mas pousam no payloadFields de veiculos@2.
export function compileLegacyM08ArchivePlan(table: (typeof LEGACY_M08_ARCHIVED_TABLES)[number]): readonly LegacyColumnPlan[] {
  const order = LEGACY_M08_ARCHIVE_CSV_ORDER[table];
  if (!order) throw new Error(`legacy_m08_archive_table_unknown:${table}`);
  const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table];
  const payload = new Set<string>(schema.payloadFields);
  const attachment = new Set<string>(schema.attachmentFields);
  const redacted = new Set<string>(schema.redactedFields);
  const structure = new Set<string>(schema.structureFields);
  const plan = order.map((column): LegacyColumnPlan => {
    let destination: LegacyColumnPlan["destination"];
    if (table === "veiculos" && LEGACY_M08_VEICULOS_ATTACHMENT_COLUMN_SET.has(column)) {
      destination = "historical_attachment";
    } else if (attachment.has(column)) {
      destination = "historical_attachment";
    } else if (redacted.has(column)) {
      destination = "credential_removed";
    } else if (structure.has(column)) {
      destination = "structure_only";
    } else if (payload.has(column)) {
      destination = "historical_record";
    } else {
      throw new Error(`legacy_m08_archive_column_unclassified:${table}.${column}`);
    }
    return Object.freeze({ itemId: `${table}.${column}`, description: "acervo", usage: "ativo", table, column, destination });
  });
  return Object.freeze(plan);
}
