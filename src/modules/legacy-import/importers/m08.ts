// B-LEG-M08-08 F1 — inventário puro das 19 tabelas de pessoas do sistema antigo.
// A projeção viva pertence à F2; esta fatia fixa o censo e o destino de cada coluna.
import type { LegacyColumnInventoryRow, LegacyColumnPlan } from "../legacy-column-plan.js";
import {
  LEGACY_ARCHIVE_PAYLOAD_SCHEMAS,
  LEGACY_M08_VEICULOS_ATTACHMENT_COLUMNS,
} from "../../legacy-archive/legacy-archive.types.js";
import type { PartyRoleSnapshot, SnapshotContact, SnapshotDocument, ProcessPartyRoleKind } from "../../parties/process-party.types.js";
import type { Party, PartyContact } from "../../parties/party.types.js";
import { isValidCpf, isValidCnpj } from "../../parties/party.validators.js";
import { addressKey, emailKey, nameKey, phoneKey, suggestDuplicatePairs } from "../../parties/merge/party-dedup.js";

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

// ─────────────────────────────────────────────────────────────────────────────────────────────
// B-LEG-M08-08 F2 — planner PURO das pessoas (§3.3, §3.6–§3.15). Nenhuma leitura de banco, rota,
// permissão nova ou efeito externo: só conversão de linha → pessoa/papel/retrato/espera. O executor
// (m08.import.ts) e o alvo Prisma (m08-prisma.target.ts) consomem este plano sob RLS.
// ─────────────────────────────────────────────────────────────────────────────────────────────

// §3.12 — a cidade do procurador medida pelo leitor deslocado NÃO é carregada enquanto a constante
// estiver false. M12 vira true → T-P13/T-R5 ficam vermelhos. ~8,9k linhas (9%) afetadas.
export const LEGACY_VE_PROC_CIDADE_REMEDIADA = false;

// §3.6 — documento estrangeiro nunca passa por isValidCpf (RN-PP-039). País fica "a confirmar" (null).
export type PlannedDocument = {
  readonly documentType: "CPF" | "CNPJ" | "FOREIGN" | "NONE";
  readonly documentKey: string | null;
  readonly documentCountry: string | null;
  readonly confidence: "CONFIRMED" | "PROVISIONAL";
  readonly rawValue: string | null;
  readonly hold: "DOCUMENTO_INVALIDO" | "DOCUMENTO_COM_FORMATO_DE_OUTRO_CAMPO" | null;
};

export type PlannedContact = {
  readonly kind: "ADDRESS" | "PHONE" | "EMAIL";
  readonly source: string;
  readonly street?: string | null;
  readonly number?: string | null;
  readonly complement?: string | null;
  readonly neighborhood?: string | null;
  readonly city?: string | null;
  readonly state?: string | null;
  readonly postalCode?: string | null;
  readonly phone?: string | null;
  readonly email?: string | null;
  readonly validFrom: Date | null;
  readonly normalizedKey: string | null;
};

export type PlannedHold = {
  readonly code: string;
  readonly severity: "blocking" | "review" | "info";
  readonly reason: string;
  readonly column?: string;
  readonly sourceTable: string;
  readonly sourceKey: string;
};

// §3.11 — conta bancária do legado: TODA vira espera blocking; a leitura proposta diz QUAL campo é
// agência/conta, sem ecoar o valor. Nenhum PartyBankAccount nasce na F2.
export type PlannedBankAccountHold = {
  readonly code: "CONTA_BANCARIA_A_CONFIRMAR";
  readonly severity: "blocking";
  readonly reason: string;
  readonly proposedReading: Readonly<Record<string, string>>;
  readonly sourceTable: string;
  readonly sourceKey: string;
};

export type PlannedRole = {
  readonly role: ProcessPartyRoleKind;
  readonly label?: string;
  readonly snapshot: PartyRoleSnapshot;
};

export type PlannedLink = PlannedRole & { readonly vehicleKey: string; readonly sourceKey: string };

export type PlannedParty = {
  readonly sourceTable: string;
  readonly sourceKey: string;
  readonly sourceKeys: readonly string[];
  readonly mapKey: string;
  readonly organizationCode: string;
  readonly kind: "PERSON" | "COMPANY";
  readonly displayName: string;
  readonly document: PlannedDocument;
  readonly contacts: readonly PlannedContact[];
  readonly kinds: readonly string[];
  readonly roles: readonly PlannedRole[];
  readonly links?: readonly PlannedLink[];
  readonly holds: readonly PlannedHold[];
  readonly periodState: "historical" | "open" | "closed" | "undetermined";
  readonly nameKey: string;
  readonly snapshots: readonly PartyRoleSnapshot[];
};

export type LegacySplitText = {
  readonly sourceTable: string;
  readonly sourceKey: string;
  readonly column: string;
  readonly value: string;
};

/** CA-46 — caso só contado no relatório por organização e motivo: não vira espera nem pendência gravada. */
export type PlannedReport = {
  readonly reason: string;
  readonly sourceTable: string;
  readonly sourceKey: string;
};

export type LegacyPeoplePlan = {
  readonly parties: readonly PlannedParty[];
  readonly holds: readonly PlannedHold[];
  readonly bankAccountHolds: readonly PlannedBankAccountHold[];
  readonly splitTexts: readonly LegacySplitText[];
  readonly reports: readonly PlannedReport[];
};
export type LegacyEntryPartiesPlan = LegacyPeoplePlan;
export type LegacyDocumentPartiesPlan = LegacyPeoplePlan;
export type LegacyRegistryPeoplePlan = LegacyPeoplePlan;
export type LegacyYardPartiesPlan = LegacyPeoplePlan;
export type LegacySplitPersonTypesPlan = LegacyPeoplePlan;
// §3.3 — nomes canônicos das famílias restantes (compatíveis com os nomes antigos acima).
export type LegacyBuyersPlan = LegacyPeoplePlan;
export type LegacyPresentationPlan = LegacyPeoplePlan;
export type LegacyTransportersPlan = LegacyPeoplePlan;
export type LegacyRegistryPlan = LegacyPeoplePlan;
export type LegacyYardPlan = LegacyPeoplePlan;
export type LegacyAuthorityPlan = LegacyPeoplePlan;
export type LegacyDriverNamePlan = LegacyPeoplePlan;
export type LegacySplitTextPlan = LegacyPeoplePlan;

// §3.15 — métricas de deduplicação: contagens por código de espera, NENHUM dado pessoal.
export type LegacyDeduplicationMetrics = {
  readonly entries: number;
  readonly parties: number;
  readonly partiesCreated: number;
  readonly partiesReused: number;
  readonly autoMerges: number;
  readonly suggestions: number;
  readonly held: number;
  readonly byReason: Readonly<Record<string, number>>;
};

function text(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  return String(value);
}
function hasText(value: unknown): boolean {
  return text(value).trim().length > 0;
}

// Data de entrada no conventions do issues.service: meio-dia UTC para não derivar fuso (T12:00:00.000Z).
function parseLegacyEntryDate(value: unknown): Date | null {
  const raw = text(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const date = new Date(`${raw}T12:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return null;
  if (date.toISOString().slice(0, 10) !== raw) return null;
  return date;
}

function domesticDocumentDigits(raw: string): string {
  const value = raw.trim();
  if (/^\d+$/.test(value)) return value;
  const cpf = /^\d{3}\.\d{3}\.\d{3}-\d{2}$/;
  const cnpj = /^\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}$/;
  return cpf.test(value) || cnpj.test(value) ? value.replace(/[./-]/g, "") : "";
}

// §3.6 regra 1b/1c — CPF/CNPJ só dígitos + dígito verificador; inválido fica PROVISIONAL sem chave e em
// espera; formato de outro campo (CEP 8, fone 10–11 começando por 0, 14 onde se esperava CPF) é espera
// própria. Estrangeiro (=S) nunca vira CPF.
export function legacyDocument(value: unknown, foreign: unknown, foreignCode: unknown): PlannedDocument {
  const raw = text(value);
  if (foreign === "S") {
    const code = text(foreignCode);
    return { documentType: "FOREIGN", documentKey: code.length > 0 ? code : null, documentCountry: null, confidence: "PROVISIONAL", rawValue: raw.length > 0 ? raw : null, hold: null };
  }
  const digits = domesticDocumentDigits(raw);
  if (digits.length === 11 && isValidCpf(digits)) {
    return { documentType: "CPF", documentKey: digits, documentCountry: null, confidence: "CONFIRMED", rawValue: raw.length > 0 ? raw : null, hold: null };
  }
  if (digits.length === 14 && isValidCnpj(digits)) {
    return { documentType: "CNPJ", documentKey: digits, documentCountry: null, confidence: "CONFIRMED", rawValue: raw.length > 0 ? raw : null, hold: null };
  }
  const allEqual = digits.length > 0 && digits.split("").every((char) => char === digits[0]);
  const looksLikeOtherField = !allEqual && (digits.length === 8 || (digits.length >= 10 && digits.length <= 11 && digits.startsWith("0")) || digits.length === 14);
  const hold = looksLikeOtherField ? "DOCUMENTO_COM_FORMATO_DE_OUTRO_CAMPO" : "DOCUMENTO_INVALIDO";
  return { documentType: "NONE", documentKey: null, documentCountry: null, confidence: "PROVISIONAL", rawValue: raw.length > 0 ? raw : null, hold };
}

function legacyDocumentHoldReason(document: PlannedDocument): string {
  if (document.hold === "DOCUMENTO_COM_FORMATO_DE_OUTRO_CAMPO") return "documento_com_formato_de_outro_campo";
  return document.rawValue?.trim() ? "documento_invalido_no_legado" : "documento_vazio_no_legado";
}

// §3.6 — o nome do retrato preserva a grafia EXATA (sem trim/maiúscula). Vazio → null (PESSOA_SEM_NOME).
export function legacyPersonName(value: unknown): string | null {
  const raw = text(value);
  return raw.length > 0 ? raw : null;
}

type CityIssueContext = {
  readonly sourceTable: string;
  readonly sourceKey: string;
  readonly holds: PlannedHold[];
};

function legacyCity(
  row: LegacyM08Row,
  prefix: string,
  issueContext?: CityIssueContext,
): string | null {
  const cityColumn = `${prefix}_cidade`;
  const rawCity = text(row[cityColumn]);
  const hasCity = !/^ *$/u.test(rawCity);
  const normalizedCity = rawCity.normalize("NFC");
  const suspiciousCity = hasCity && (
    !/^[\p{L} .'’-]{2,40}$/u.test(normalizedCity) || !/\p{L}/u.test(normalizedCity)
  );
  if (suspiciousCity && issueContext) {
    issueContext.holds.push({
      code: "MEDICAO_MISTURADA", severity: "review", reason: "cidade_suspeita_no_legado",
      column: cityColumn, sourceTable: issueContext.sourceTable, sourceKey: issueContext.sourceKey,
    });
  }
  // §3.12 — a observação pode deslocar o leitor da cidade do procurador.
  const displacedCity = prefix === "ve_proc" && !LEGACY_VE_PROC_CIDADE_REMEDIADA && hasText(row.ve_obs_entrada);
  return hasCity && !suspiciousCity && !displacedCity ? rawCity : null;
}

// §3.6 — endereço por entrada: validFrom = data da entrada; chave normalizada CEP+número (addressKey).
export function legacyAddress(
  row: LegacyM08Row,
  prefix: string,
  dateColumn = "ve_data_entrada",
  issueContext?: CityIssueContext,
): PlannedContact | null {
  const street = text(row[`${prefix}_end`]) || text(row[`${prefix}_endereco`]);
  const number = text(row[`${prefix}_end_num`]);
  const complement = text(row[`${prefix}_end_compl`]) || text(row[`${prefix}_end_comp`]);
  const neighborhood = text(row[`${prefix}_bairro`]);
  const city = legacyCity(row, prefix, issueContext);
  const state = text(row[`${prefix}_uf`]) || null;
  const postalCode = text(row[`${prefix}_cep`]).replace(/\D/g, "") || null;
  if (!street && !number && !neighborhood && !city && !postalCode) return null;
  const validFrom = parseLegacyEntryDate(row[dateColumn]);
  const normalizedKey = addressKey(postalCode ?? undefined, number.length > 0 ? number : undefined) ?? null;
  return { kind: "ADDRESS", source: "legacy_import", street: street || null, number: number || null, complement: complement || null, neighborhood: neighborhood || null, city, state, postalCode, validFrom, normalizedKey };
}

// §3.6 — fone com letra vai a espera review (FONE_COM_TEXTO); o original permanece no retrato/acervo.
export function legacyPhone(value: unknown): { readonly contact: PlannedContact | null; readonly hold: "FONE_COM_TEXTO" | null } {
  const raw = text(value);
  if (raw.trim().length === 0) return { contact: null, hold: null };
  if (/[a-zA-Z]/.test(raw)) return { contact: null, hold: "FONE_COM_TEXTO" };
  return { contact: { kind: "PHONE", source: "legacy_import", phone: raw, validFrom: null, normalizedKey: phoneKey(raw) ?? null }, hold: null };
}

// §3.6 — e-mail sem @/domínio vai a espera review (EMAIL_INVALIDO); original permanece no retrato/acervo.
export function legacyEmail(value: unknown): { readonly contact: PlannedContact | null; readonly hold: "EMAIL_INVALIDO" | null } {
  const raw = text(value);
  if (raw.trim().length === 0) return { contact: null, hold: null };
  if (!/^\S+@\S+\.\S+$/.test(raw)) return { contact: null, hold: "EMAIL_INVALIDO" };
  return { contact: { kind: "EMAIL", source: "legacy_import", email: raw, validFrom: null, normalizedKey: emailKey(raw) ?? null }, hold: null };
}

// §3.6 — espécies S geram PartyKind (string livre, CHECK só não-vazio); N não gera. M13 aqui.
export function legacyPartyKinds(row: LegacyM08Row): readonly string[] {
  const kinds: string[] = [];
  if (row.pe_cliente === "S") kinds.push("CLIENTE");
  if (row.pe_fornecedor === "S") kinds.push("FORNECEDOR");
  if (row.pe_auto_socorro === "S") kinds.push("AUTO_SOCORRO");
  if (row.pe_patio === "S") kinds.push("PATIO");
  if (row.pe_financeira === "S") kinds.push("FINANCEIRA");
  return kinds;
}

const LEGACY_BANK_FIELD_READING: Readonly<Record<string, string>> = {
  pa_conta_num: "numero_conta",
  pa_conta_num_dig: "digito_conta",
  pa_conta_agencia: "agencia",
  pa_conta_agengia_dig: "digito_agencia",
  pa_conta_cod_banco: "codigo_banco",
  pa_conta_tipo: "tipo_conta",
};

// §3.11 — qualquer campo de conta preenchido → espera blocking CONTA_BANCARIA_A_CONFIRMAR. A leitura
// proposta é só o rótulo do campo (qual é agência/conta), NUNCA o valor. M14 suprime a espera.
export function legacyBankAccountRead(row: LegacyM08Row): PlannedBankAccountHold | null {
  const fields = ["pa_conta_num", "pa_conta_num_dig", "pa_conta_agencia", "pa_conta_agengia_dig", "pa_conta_cod_banco", "pa_conta_tipo"];
  const filled = fields.filter((field) => hasText(row[field]));
  if (filled.length === 0) return null;
  const proposedReading: Record<string, string> = {};
  for (const field of filled) proposedReading[field] = LEGACY_BANK_FIELD_READING[field] ?? "campo_bancario";
  return { code: "CONTA_BANCARIA_A_CONFIRMAR", severity: "blocking", reason: "conta_bancaria_legado_a_confirmar", proposedReading, sourceTable: "patios", sourceKey: text(row.pa_id) };
}

type RoleCandidate = {
  readonly role: ProcessPartyRoleKind | null;
  readonly label?: string;
  readonly organizationCode: string;
  readonly sourceTable: string;
  readonly sourceKey: string;
  readonly vehicleKey?: string;
  readonly name: string | null;
  /** Força a espécie quando não há CNPJ: autoridades geram COMPANY sem documento (§3.6/Q22). */
  readonly kind?: "PERSON" | "COMPANY";
  readonly document: PlannedDocument;
  readonly documents: readonly SnapshotDocument[];
  readonly contacts: readonly PlannedContact[];
  readonly kinds: readonly string[];
  readonly holds: readonly PlannedHold[];
  readonly recordedAt: Date | null;
  readonly periodState: "historical" | "open" | "closed" | "undetermined";
};

function toSnapshotContact(contact: PlannedContact): SnapshotContact {
  return {
    kind: contact.kind, source: contact.source,
    street: contact.street ?? undefined, number: contact.number ?? undefined, complement: contact.complement ?? undefined,
    neighborhood: contact.neighborhood ?? undefined, city: contact.city ?? undefined, state: contact.state ?? undefined,
    postalCode: contact.postalCode ?? undefined, phone: contact.phone ?? undefined, email: contact.email ?? undefined,
  };
}

function snapshotOf(candidate: RoleCandidate): PartyRoleSnapshot {
  return {
    displayName: candidate.name ?? "",
    documentType: candidate.document.documentType,
    documentKey: candidate.document.documentKey ?? undefined,
    documentCountry: candidate.document.documentCountry ?? undefined,
    documents: candidate.documents,
    contacts: candidate.contacts.map(toSnapshotContact),
    recordedAt: (candidate.recordedAt ?? new Date(0)).toISOString(),
  };
}

const LINK_VEHICLE_COLUMN: Readonly<Record<string, string>> = {
  veiculos: "ve_id",
  veiculos_adicional: "vea_id_veic",
  veiculos_documentos: "vd_id_veiculo",
};

// Constrói um candidato de papel a partir de um prefixo de colunas (ve_prop, ve_condutor, ve_proc, vd_lib…).
function personFromPrefix(
  row: LegacyM08Row, prefix: string, docColumn: string, organizationCode: string,
  sourceTable: string, sourceKey: string, recordedAt: Date | null,
  role: ProcessPartyRoleKind | null, label?: string, dateColumn = "ve_data_entrada",
  options: { readonly readEmail?: boolean } = {},
): { readonly candidate: RoleCandidate; readonly holds: readonly PlannedHold[] } {
  const name = legacyPersonName(row[`${prefix}_nome`]);
  const document = legacyDocument(row[docColumn], row[`${prefix}_estrangeiro`], row[`${prefix}_cod_estrangeiro`]);
  const contacts: PlannedContact[] = [];
  const holds: PlannedHold[] = [];
  const address = legacyAddress(row, prefix, dateColumn, { sourceTable, sourceKey, holds });
  if (address) contacts.push(address);
  const phone = legacyPhone(row[`${prefix}_fone`]);
  if (phone.contact) contacts.push(phone.contact);
  else if (phone.hold) holds.push({ code: phone.hold, severity: "review", reason: "fone_com_texto_no_legado", column: `${prefix}_fone`, sourceTable, sourceKey });
  // vea_comprador_email é de outro módulo (M01) — a §3.6 regra 5 não dá o e-mail do comprador ao M08.
  if (options.readEmail !== false) {
    const email = legacyEmail(row[`${prefix}_email`]);
    if (email.contact) contacts.push(email.contact);
    else if (email.hold) holds.push({ code: email.hold, severity: "review", reason: "email_invalido_no_legado", column: `${prefix}_email`, sourceTable, sourceKey });
  }
  if (document.hold) holds.push({ code: document.hold, severity: "blocking", reason: legacyDocumentHoldReason(document), column: docColumn, sourceTable, sourceKey });
  const documents: SnapshotDocument[] = [];
  if (document.documentKey) documents.push({ type: document.documentType, value: document.documentKey, source: "legacy_import" });
  const cnh = text(row[`${prefix}_cnh`]);
  if (cnh.trim().length > 0) documents.push({ type: "CNH", value: cnh, source: "legacy_import" });
  const vehicleColumn = LINK_VEHICLE_COLUMN[sourceTable];
  const vehicleKey = vehicleColumn === undefined ? "" : text(row[vehicleColumn]).trim();
  const candidate: RoleCandidate = { role, label, organizationCode, sourceTable, sourceKey, vehicleKey, name, document, documents, contacts, kinds: [], holds, recordedAt, periodState: "historical" };
  return { candidate, holds };
}

function planLegacyAttorney(
  row: LegacyM08Row,
  sourceTable: "veiculos" | "veiculos_documentos",
  organizationCode: string,
  sourceKey: string,
  recordedAt: Date | null,
): { readonly candidate: RoleCandidate | null; readonly holds: readonly PlannedHold[] } {
  const isEntry = sourceTable === "veiculos";
  const prefix = isEntry ? "ve_proc" : "vd_proc";
  const nameColumn = `${prefix}_nome`;
  const docColumn = `${prefix}_cpfcnpj`;
  const marked = row[isEntry ? "ve_tem_procurador" : "vd_tem_procurador"] === "S";
  const hasName = hasText(row[nameColumn]);
  const attorney = personFromPrefix(
    row, prefix, docColumn, organizationCode, sourceTable, sourceKey, recordedAt,
    "ATTORNEY", undefined, isEntry ? "ve_data_entrada" : "vd_data",
  );

  // Documento vazio só exige conferência quando há nome. Os valores informados
  // são avaliados mesmo quando a ficha não permite criar o vínculo.
  const holds = attorney.holds.filter((hold) => hold.column !== docColumn || hasName || hasText(row[docColumn]));
  if (marked && !hasName) {
    holds.push({
      code: "PROCURADOR_SEM_DADOS", severity: "blocking", reason: "procurador_sem_dados_no_legado",
      column: nameColumn, sourceTable, sourceKey,
    });
  }

  return { candidate: marked && hasName ? attorney.candidate : null, holds };
}

function contactDedupKey(contact: PlannedContact): string {
  return `${contact.kind}|${contact.normalizedKey ?? ""}|${contact.phone ?? ""}|${contact.email ?? ""}|${contact.street ?? ""}|${contact.number ?? ""}|${contact.postalCode ?? ""}`;
}

// §3.7 — funde SOZINHO só mesmo tipo + mesma chave de documento VÁLIDO na mesma organização. Sem
// documento (ou inválido) cada entrada é pessoa distinta; homônimo nunca funde; organizações não cruzam.
function deduplicateCandidates(candidates: readonly RoleCandidate[]): readonly PlannedParty[] {
  const groups = new Map<string, RoleCandidate[]>();
  let unique = 0;
  for (const candidate of candidates) {
    const key = candidate.document.documentKey !== null
      ? `${candidate.organizationCode}|${candidate.document.documentType}|${candidate.document.documentKey}`
      : `__sem_documento__${unique++}`;
    const group = groups.get(key);
    if (group) group.push(candidate);
    else groups.set(key, [candidate]);
  }
  const parties: PlannedParty[] = [];
  for (const group of groups.values()) {
    const withDocument = group.filter((candidate) => candidate.document.documentKey !== null);
    const pool = withDocument.length > 0 ? withDocument : group;
    const ordered = [...pool].sort((a, b) => {
      const ta = a.recordedAt?.getTime() ?? 0;
      const tb = b.recordedAt?.getTime() ?? 0;
      if (tb !== ta) return tb - ta; // entrada mais recente primeiro
      return a.sourceKey.localeCompare(b.sourceKey); // desempate estável pela chave de origem
    });
    const primary = ordered[0]!;
    const contactMap = new Map<string, PlannedContact>();
    for (const contact of ordered.flatMap((candidate) => candidate.contacts)) {
      // Endereço parcial fica no retrato da ficha. Sem rua ou cidade, não pode ocupar a chave de um contato.
      if (contact.kind === "ADDRESS" && (contact.street == null || contact.city == null)) continue;
      const key = contactDedupKey(contact);
      if (!contactMap.has(key)) contactMap.set(key, contact);
    }
    const roleMap = new Map<ProcessPartyRoleKind, PlannedRole>();
    for (const candidate of group) {
      if (candidate.role === null) continue;
      if (!roleMap.has(candidate.role)) roleMap.set(candidate.role, { role: candidate.role, label: candidate.label, snapshot: snapshotOf(candidate) });
    }
    const kinds = [...new Set(group.flatMap((candidate) => candidate.kinds))];
    const sourceKeys = [...new Set(group.map((candidate) => candidate.sourceKey))];
    parties.push({
      sourceTable: primary.sourceTable,
      sourceKey: primary.sourceKey,
      sourceKeys,
      mapKey: primary.role === null ? primary.sourceKey : `${primary.sourceKey}#${primary.role}`,
      organizationCode: primary.organizationCode,
      kind: primary.kind ?? (primary.document.documentType === "CNPJ" ? "COMPANY" : "PERSON"),
      displayName: primary.name ?? "",
      document: primary.document,
      contacts: [...contactMap.values()],
      kinds,
      roles: [...roleMap.values()],
      links: group.flatMap((candidate) => candidate.role !== null && candidate.vehicleKey
        ? [{ vehicleKey: candidate.vehicleKey, sourceKey: candidate.sourceKey, role: candidate.role, label: candidate.label, snapshot: snapshotOf(candidate) }]
        : []),
      holds: group.flatMap((candidate) => candidate.holds),
      periodState: primary.periodState,
      nameKey: nameKey(primary.name ?? ""),
      snapshots: group.map(snapshotOf),
    });
  }
  return parties;
}

function emptyPlan(): { parties: PlannedParty[]; holds: PlannedHold[]; bankAccountHolds: PlannedBankAccountHold[]; splitTexts: LegacySplitText[]; reports: PlannedReport[] } {
  return { parties: [], holds: [], bankAccountHolds: [], splitTexts: [], reports: [] };
}

// §3.6 — veiculos: OWNER (ve_prop), DRIVER (ve_condutor, rótulo D4), ATTORNEY (ve_tem_procurador S + nome).
// Procurador sem nome → PROCURADOR_SEM_DADOS; observação permanece no acervo.
export function planLegacyEntryParties(rows: readonly LegacyM08Row[]): LegacyEntryPartiesPlan {
  const plan = emptyPlan();
  const candidates: RoleCandidate[] = [];
  for (const row of rows) {
    const organizationCode = text(row.ve_empresa);
    const sourceKey = text(row.ve_id);
    const recordedAt = parseLegacyEntryDate(row.ve_data_entrada);
    const owner = personFromPrefix(row, "ve_prop", "ve_prop_cpfcnpj", organizationCode, "veiculos", sourceKey, recordedAt, "OWNER");
    if (hasText(row.ve_prop_nome)) candidates.push(owner.candidate);
    plan.holds.push(...owner.holds);
    if (hasText(row.ve_pagador_nome)) {
      const payer = personFromPrefix(row, "ve_pagador", "ve_pagador_cpf", organizationCode, "veiculos", sourceKey, recordedAt, "PAYER");
      candidates.push(payer.candidate);
      plan.holds.push(...payer.holds);
    }
    if (hasText(row.ve_condutor_nome)) {
      const driver = personFromPrefix(row, "ve_condutor", "ve_condutor_cpf", organizationCode, "veiculos", sourceKey, recordedAt, "DRIVER", "condutor (registro do sistema antigo)");
      candidates.push(driver.candidate);
      plan.holds.push(...driver.holds);
    } else {
      legacyCity(row, "ve_condutor", { sourceTable: "veiculos", sourceKey, holds: plan.holds });
    }
    const attorney = planLegacyAttorney(row, "veiculos", organizationCode, sourceKey, recordedAt);
    plan.holds.push(...attorney.holds);
    if (attorney.candidate) candidates.push(attorney.candidate);
    if (!hasText(row.ve_prop_nome)) {
      plan.holds.push({ code: "PESSOA_SEM_NOME", severity: "blocking", reason: "pessoa_sem_nome_no_legado", column: "ve_prop_nome", sourceTable: "veiculos", sourceKey });
    }
  }
  plan.parties.push(...deduplicateCandidates(candidates));
  return plan;
}

// F10-ORDEM/CA-46 — índice dos veículos da entrada já sanitizada, por código de empresa + ve_id.
// No sistema antigo ve_id é a chave da tabela de veículos, única no banco inteiro: o índice separa por
// empresa para que a ficha adicional resolva o veículo DENTRO da mesma empresa e nunca em outra.
export type LegacyM08VehicleIndex = ReadonlyMap<string, ReadonlyMap<string, LegacyM08Row>>;

export function indexLegacyM08Vehicles(vehicleRows: readonly LegacyM08Row[]): Map<string, Map<string, LegacyM08Row>> {
  const index = new Map<string, Map<string, LegacyM08Row>>();
  for (const row of vehicleRows) {
    const vehicleId = text(row.ve_id);
    if (vehicleId.trim().length === 0) continue;
    const organizationCode = text(row.ve_empresa);
    const byVehicle = index.get(organizationCode);
    if (byVehicle === undefined) index.set(organizationCode, new Map([[vehicleId, row]]));
    else if (!byVehicle.has(vehicleId)) byVehicle.set(vehicleId, row);
  }
  return index;
}

export function resolveLegacyM08Vehicle(index: LegacyM08VehicleIndex | undefined, organizationCode: string, vehicleId: string): LegacyM08Row | undefined {
  if (index === undefined) return undefined;
  const id = text(vehicleId);
  if (id.trim().length === 0) return undefined;
  return index.get(text(organizationCode))?.get(id);
}

// Papel INTEIRAMENTE em branco (nenhum campo vea_comprador_* preenchido) não passa por legacyDocument,
// que hoje trata vazio como inválido (plano, C-46).
const LEGACY_M08_BUYER_COLUMNS = [
  "vea_comprador_nome", "vea_comprador_cpfcnpj", "vea_comprador_end", "vea_comprador_end_num",
  "vea_comprador_end_compl", "vea_comprador_bairro", "vea_comprador_cidade", "vea_comprador_uf",
  "vea_comprador_cep", "vea_comprador_rg", "vea_comprador_email", "vea_comprador_fone",
] as const;

export function isBlankBuyer(row: LegacyM08Row): boolean {
  return LEGACY_M08_BUYER_COLUMNS.every((column) => !hasText(row[column]));
}

// "Foi a leilão" = situação 7, 8, 11, 20 ou 21, ou número de leilão preenchido, lido da ficha do veículo.
const LEGACY_M08_AUCTION_SITUATIONS: ReadonlySet<string> = new Set(["7", "8", "11", "20", "21"]);
export function wentToAuction(vehicle: LegacyM08Row | undefined): boolean {
  if (vehicle === undefined) return false;
  return LEGACY_M08_AUCTION_SITUATIONS.has(text(vehicle.ve_status).trim()) || hasText(vehicle.ve_leilao_num);
}

// A saída só vem de ve_data_saida pelo leitor vigente de datas; NUNCA se deduz saída de valor ou de
// número de leilão. Data vazia ou inválida para o leitor → sem saída (a ficha fica a conferir).
export function hasLegacyVehicleExit(vehicle: LegacyM08Row | undefined): boolean {
  return vehicle !== undefined && parseLegacyEntryDate(vehicle.ve_data_saida) !== null;
}

/** Chave do relatório por organização: comprador em branco que foi a leilão e já saiu — só contado, sem espera. */
export const LEGACY_M08_BUYER_AUCTION_EXITED_REPORT = "COMPRADOR_LEILAO_COM_SAIDA";

// §3.6 — veiculos_adicional: BUYER (vea_comprador_*). O e-mail do comprador é de outro módulo (M01,
// fora da §3.6 regra 5) e este planner não o projeta como contato.
// CA-46 — comprador em branco classifica pelo veículo da MESMA empresa: sem veículo resolvido fica a
// evidência do vínculo não resolvido (a conferir); sem leilão não há pendência; com leilão e saída
// conta só no relatório; com leilão e sem saída a ficha fica a conferir. Dado preenchido sem nome
// preserva o caso já existente (PESSOA_SEM_NOME).
export function planLegacyBuyers(rows: readonly LegacyM08Row[], vehicles?: LegacyM08VehicleIndex): LegacyBuyersPlan {
  const plan = emptyPlan();
  const candidates: RoleCandidate[] = [];
  for (const row of rows) {
    const organizationCode = text(row.vea_empresa);
    const sourceKey = text(row.vea_id);
    const vehicle = resolveLegacyM08Vehicle(vehicles, organizationCode, text(row.vea_id_veic));
    if (isBlankBuyer(row) && vehicle === undefined) {
      plan.holds.push({ code: "ORPHAN_PARENT", severity: "review", reason: "ficha_adicional_sem_veiculo_no_legado", column: "vea_id_veic", sourceTable: "veiculos_adicional", sourceKey });
      continue;
    }
    if (isBlankBuyer(row) && !wentToAuction(vehicle)) continue;
    if (isBlankBuyer(row)) {
      if (hasLegacyVehicleExit(vehicle)) plan.reports.push({ reason: LEGACY_M08_BUYER_AUCTION_EXITED_REPORT, sourceTable: "veiculos_adicional", sourceKey });
      else plan.holds.push({ code: "NO_EXIT_DATE", severity: "review", reason: "comprador_em_branco_leilao_sem_saida_no_legado", column: "ve_data_saida", sourceTable: "veiculos_adicional", sourceKey });
      continue;
    }
    const buyer = personFromPrefix(row, "vea_comprador", "vea_comprador_cpfcnpj", organizationCode, "veiculos_adicional", sourceKey, null, "BUYER", undefined, "ve_data_entrada", { readEmail: false });
    if (hasText(row.vea_comprador_nome)) candidates.push(buyer.candidate);
    plan.holds.push(...buyer.holds);
    if (!hasText(row.vea_comprador_nome)) {
      plan.holds.push({ code: "PESSOA_SEM_NOME", severity: "blocking", reason: "pessoa_sem_nome_no_legado", column: "vea_comprador_nome", sourceTable: "veiculos_adicional", sourceKey });
    }
  }
  plan.parties.push(...deduplicateCandidates(candidates));
  return plan;
}

// §3.6 — veiculos_apresentar: o OWNER registrado na apresentação (ve_prop_*), vigência pela data de apresentação.
export function planLegacyPresentationOwners(rows: readonly LegacyM08Row[]): LegacyPresentationPlan {
  const plan = emptyPlan();
  const candidates: RoleCandidate[] = [];
  for (const row of rows) {
    const organizationCode = text(row.ve_empresa);
    const sourceKey = text(row.ve_id);
    const recordedAt = parseLegacyEntryDate(row.ve_data_apresentacao);
    const owner = personFromPrefix(row, "ve_prop", "ve_prop_cpfcnpj", organizationCode, "veiculos_apresentar", sourceKey, recordedAt, "OWNER", undefined, "ve_data_apresentacao");
    if (hasText(row.ve_prop_nome)) candidates.push(owner.candidate);
    plan.holds.push(...owner.holds);
    if (!hasText(row.ve_prop_nome)) {
      plan.holds.push({ code: "PESSOA_SEM_NOME", severity: "blocking", reason: "pessoa_sem_nome_no_legado", column: "ve_prop_nome", sourceTable: "veiculos_apresentar", sourceKey });
    }
  }
  plan.parties.push(...deduplicateCandidates(candidates));
  return plan;
}

// §3.6/Q21 — veiculos_autorizados: TRANSPORTER. A tabela NÃO tem coluna de e-mail: entra ATIVO e a
// espera review sinaliza a pendência do gestor completar (transportador_sem_email_no_legado). Nada é descartado.
export function planLegacyTransporters(rows: readonly LegacyM08Row[]): LegacyTransportersPlan {
  const plan = emptyPlan();
  const candidates: RoleCandidate[] = [];
  for (const row of rows) {
    const organizationCode = text(row.va_empresa);
    const sourceKey = text(row.va_id);
    const recordedAt = parseLegacyEntryDate(row.va_data);
    const transporter = personFromPrefix(row, "va_prop", "va_prop_cpfcnpj", organizationCode, "veiculos_autorizados", sourceKey, recordedAt, "TRANSPORTER", undefined, "va_data");
    if (hasText(row.va_prop_nome)) candidates.push(transporter.candidate);
    plan.holds.push(...transporter.holds);
    if (!hasText(row.va_prop_nome)) {
      plan.holds.push({ code: "PESSOA_SEM_NOME", severity: "blocking", reason: "pessoa_sem_nome_no_legado", column: "va_prop_nome", sourceTable: "veiculos_autorizados", sourceKey });
    }
    // Não há coluna de e-mail: a pendência é sempre emitida para quem tem nome (quem entra ativo).
    if (hasText(row.va_prop_nome)) {
      plan.holds.push({ code: "EMAIL_INVALIDO", severity: "review", reason: "transportador_sem_email_no_legado", column: "va_prop_nome", sourceTable: "veiculos_autorizados", sourceKey });
    }
  }
  plan.parties.push(...deduplicateCandidates(candidates));
  return plan;
}

// §3.6/Q22 — autoridades: uma pessoa JURÍDICA (COMPANY) por unidade da autoridade. Sem documento (nada de
// CNPJ na tabela); a resolução de unidade é do executor (resolveAuthorityUnitId), nunca por nome.
export function planLegacyAuthorityContacts(rows: readonly LegacyM08Row[]): LegacyAuthorityPlan {
  const plan = emptyPlan();
  const candidates: RoleCandidate[] = [];
  for (const row of rows) {
    const organizationCode = text(row.au_empresa);
    const sourceKey = text(row.au_id);
    const name = legacyPersonName(row.au_descricao);
    const document = legacyDocument(null, "N", "");
    const contacts: PlannedContact[] = [];
    const holds: PlannedHold[] = [];
    // O M09 arquiva au_cidade. A ficha da autoridade fornece cidade sem rua.
    legacyCity(row, "au", { sourceTable: "autoridades", sourceKey, holds });
    const phone = legacyPhone(row.au_fone);
    if (phone.contact) contacts.push(phone.contact);
    else if (phone.hold) holds.push({ code: phone.hold, severity: "review", reason: "fone_com_texto_no_legado", column: "au_fone", sourceTable: "autoridades", sourceKey });
    const email = legacyEmail(row.au_email);
    if (email.contact) contacts.push(email.contact);
    else if (email.hold) holds.push({ code: email.hold, severity: "review", reason: "email_invalido_no_legado", column: "au_email", sourceTable: "autoridades", sourceKey });
    const candidate: RoleCandidate = {
      role: null, kind: "COMPANY", organizationCode, sourceTable: "autoridades", sourceKey, name, document,
      documents: [], contacts, kinds: [], holds, recordedAt: null, periodState: "historical",
    };
    plan.holds.push(...holds);
    if (name) candidates.push(candidate);
    else plan.holds.push({ code: "PESSOA_SEM_NOME", severity: "blocking", reason: "pessoa_sem_nome_no_legado", column: "au_descricao", sourceTable: "autoridades", sourceKey });
  }
  plan.parties.push(...deduplicateCandidates(candidates));
  return plan;
}

// §3.6 — motoristas + atendimento: nomes registrados de motorista (guincho), sem papel de processo e sem
// documento; viram Party PROVISIONAL de cadastro, nunca um papel DRIVER do processo (regra 7 é ve_condutor).
export function planLegacyDriverNames(rows: readonly LegacyM08Row[]): LegacyDriverNamePlan {
  const plan = emptyPlan();
  const candidates: RoleCandidate[] = [];
  const pushDriver = (row: LegacyM08Row, table: "motoristas" | "atendimento", keyColumn: "mt_id" | "at_id", nameColumn: "mt_descricao" | "at_motorista_nome") => {
    const sourceKey = text(row[keyColumn]);
    if (sourceKey.length === 0) return;
    const name = legacyPersonName(row[nameColumn]);
    const candidate: RoleCandidate = {
      role: null, organizationCode: text(row[table === "motoristas" ? "mt_empresa" : "at_empresa"]),
      sourceTable: table, sourceKey, name,
      document: legacyDocument(null, "N", ""), documents: [], contacts: [], kinds: [], holds: [],
      recordedAt: null, periodState: "historical",
    };
    if (name) candidates.push(candidate);
    else plan.holds.push({ code: "PESSOA_SEM_NOME", severity: "blocking", reason: "pessoa_sem_nome_no_legado", column: nameColumn, sourceTable: table, sourceKey });
  };
  for (const row of rows) {
    pushDriver(row, "motoristas", "mt_id", "mt_descricao");
    pushDriver(row, "atendimento", "at_id", "at_motorista_nome");
  }
  plan.parties.push(...deduplicateCandidates(candidates));
  return plan;
}

// §3.6 — veiculos_documentos: AUCTION_WINNER no leiloado (vd_prop, nunca sobrescreve OWNER, RN-PP-031);
// RECIPIENT só com vd_lib_* preenchido; divergência condutor × liberação → CONDUTOR_PAPEL_AMBIGUO (só DRIVER).
export function planLegacyDocumentParties(rows: readonly LegacyM08Row[]): LegacyDocumentPartiesPlan {
  const plan = emptyPlan();
  const candidates: RoleCandidate[] = [];
  for (const row of rows) {
    const organizationCode = text(row.vd_empresa);
    const sourceKey = text(row.vd_id);
    const recordedAt = parseLegacyEntryDate(row.vd_data);
    const tipo = text(row.vd_tipo_documento);
    if (tipo === "Liberação de Veículo Leiloado" && (hasText(row.vd_prop_nome) || hasText(row.vd_prop_cpfcnpj))) {
      const winner = personFromPrefix(row, "vd_prop", "vd_prop_cpfcnpj", organizationCode, "veiculos_documentos", sourceKey, recordedAt, "AUCTION_WINNER", undefined, "vd_data");
      candidates.push(winner.candidate);
      plan.holds.push(...winner.holds);
    } else {
      legacyCity(row, "vd_prop", { sourceTable: "veiculos_documentos", sourceKey, holds: plan.holds });
    }
    const libPresent = hasText(row.vd_lib_nome);
    const condutorPresent = hasText(row.ve_condutor_nome);
    const divergent = libPresent && condutorPresent && (
      text(row.vd_lib_nome) !== text(row.ve_condutor_nome) ||
      (domesticDocumentDigits(text(row.vd_lib_cpfcnpj)) || text(row.vd_lib_cpfcnpj)) !==
        (domesticDocumentDigits(text(row.ve_condutor_cpf)) || text(row.ve_condutor_cpf))
    );
    if (divergent) {
      plan.holds.push({ code: "CONDUTOR_PAPEL_AMBIGUO", severity: "review", reason: "condutor_papel_ambiguo_no_legado", column: "vd_lib_nome", sourceTable: "veiculos_documentos", sourceKey });
      const driver = personFromPrefix(row, "ve_condutor", "ve_condutor_cpf", organizationCode, "veiculos_documentos", sourceKey, recordedAt, "DRIVER", "condutor (registro do sistema antigo)", "vd_data");
      candidates.push(driver.candidate);
      plan.holds.push(...driver.holds);
    } else if (libPresent) {
      const roles = new Set<ProcessPartyRoleKind>();
      roles.add("RECIPIENT");
      for (const role of roles) {
        const recipient = personFromPrefix(row, "vd_lib", "vd_lib_cpfcnpj", organizationCode, "veiculos_documentos", sourceKey, recordedAt, role, undefined, "vd_data");
        candidates.push(recipient.candidate);
        plan.holds.push(...recipient.holds);
      }
    }
    if (divergent || !libPresent) {
      legacyCity(row, "vd_lib", { sourceTable: "veiculos_documentos", sourceKey, holds: plan.holds });
    }
    // §3.6 regra 6 — procurador do documento (vd_tem_procurador S): ATTORNEY com nome; S sem nome → espera.
    const attorney = planLegacyAttorney(row, "veiculos_documentos", organizationCode, sourceKey, recordedAt);
    plan.holds.push(...attorney.holds);
    if (attorney.candidate) candidates.push(attorney.candidate);
    // §3.6 — oficina responsável SÓ na Autorização de Reparo (vd_resp_*).
    if (tipo === "Autorização de Reparo" && hasText(row.vd_resp_nome)) {
      const repair = personFromPrefix(row, "vd_resp", "vd_resp_cpf", organizationCode, "veiculos_documentos", sourceKey, recordedAt, "REPAIR_SHOP_CONTACT", undefined, "vd_data");
      candidates.push(repair.candidate);
      plan.holds.push(...repair.holds);
    }
  }
  plan.parties.push(...deduplicateCandidates(candidates));
  return plan;
}

// §3.6 — pessoas: cadastro → PartyKind por espécie S; sem papel de processo (registro civil).
export function planLegacyRegistryPeople(rows: readonly LegacyM08Row[]): LegacyRegistryPeoplePlan {
  const plan = emptyPlan();
  const candidates: RoleCandidate[] = [];
  for (const row of rows) {
    const organizationCode = text(row.pe_empresa);
    const sourceKey = text(row.pe_id);
    const recordedAt = parseLegacyEntryDate(row.pe_cadastro);
    const name = legacyPersonName(row.pe_razao);
    const document = legacyDocument(row.pe_cpfcnpj, "N", "");
    const contacts: PlannedContact[] = [];
    const holds: PlannedHold[] = [];
    const address = legacyAddress(row, "pe", "pe_cadastro", { sourceTable: "pessoas", sourceKey, holds });
    if (address) contacts.push(address);
    const phone = legacyPhone(row.pe_fone);
    if (phone.contact) contacts.push(phone.contact);
    else if (phone.hold) holds.push({ code: phone.hold, severity: "review", reason: "fone_com_texto_no_legado", column: "pe_fone", sourceTable: "pessoas", sourceKey });
    const email = legacyEmail(row.pe_email);
    if (email.contact) contacts.push(email.contact);
    else if (email.hold) holds.push({ code: email.hold, severity: "review", reason: "email_invalido_no_legado", column: "pe_email", sourceTable: "pessoas", sourceKey });
    if (document.hold) holds.push({ code: document.hold, severity: "blocking", reason: legacyDocumentHoldReason(document), column: "pe_cpfcnpj", sourceTable: "pessoas", sourceKey });
    const documents: SnapshotDocument[] = document.documentKey ? [{ type: document.documentType, value: document.documentKey, source: "legacy_import" }] : [];
    const kinds = legacyPartyKinds(row);
    plan.holds.push(...holds);
    if (name) candidates.push({ role: null, organizationCode, sourceTable: "pessoas", sourceKey, name, document, documents, contacts, kinds, holds, recordedAt, periodState: "historical" });
    else plan.holds.push({ code: "PESSOA_SEM_NOME", severity: "blocking", reason: "pessoa_sem_nome_no_legado", column: "pe_razao", sourceTable: "pessoas", sourceKey });
  }
  plan.parties.push(...deduplicateCandidates(candidates));
  return plan;
}

// §3.6/§3.11 — patios: organização COMPANY (CNPJ); conta bancária preenchida só vira espera blocking.
export function planLegacyYardParties(rows: readonly LegacyM08Row[]): LegacyYardPartiesPlan {
  const plan = emptyPlan();
  const candidates: RoleCandidate[] = [];
  for (const row of rows) {
    const organizationCode = text(row.pa_empresa);
    const sourceKey = text(row.pa_id);
    const name = legacyPersonName(row.pa_razao);
    const document = legacyDocument(row.pa_cpfcnpj, "N", "");
    const contacts: PlannedContact[] = [];
    const holds: PlannedHold[] = [];
    const address = legacyAddress(row, "pa", "", { sourceTable: "patios", sourceKey, holds });
    if (address) contacts.push(address);
    const phone = legacyPhone(row.pa_fone);
    if (phone.contact) contacts.push(phone.contact);
    else if (phone.hold) holds.push({ code: phone.hold, severity: "review", reason: "fone_com_texto_no_legado", column: "pa_fone", sourceTable: "patios", sourceKey });
    const email = legacyEmail(row.pa_email);
    if (email.contact) contacts.push(email.contact);
    else if (email.hold) holds.push({ code: email.hold, severity: "review", reason: "email_invalido_no_legado", column: "pa_email", sourceTable: "patios", sourceKey });
    if (document.hold) holds.push({ code: document.hold, severity: "blocking", reason: legacyDocumentHoldReason(document), column: "pa_cpfcnpj", sourceTable: "patios", sourceKey });
    const documents: SnapshotDocument[] = document.documentKey ? [{ type: document.documentType, value: document.documentKey, source: "legacy_import" }] : [];
    const candidate: RoleCandidate = { role: null, organizationCode, sourceTable: "patios", sourceKey, name, document, documents, contacts, kinds: [], holds, recordedAt: null, periodState: "historical" };
    const bank = legacyBankAccountRead(row);
    if (bank) plan.bankAccountHolds.push(bank);
    plan.holds.push(...holds);
    if (name) candidates.push(candidate);
    else plan.holds.push({ code: "PESSOA_SEM_NOME", severity: "blocking", reason: "pessoa_sem_nome_no_legado", column: "pa_razao", sourceTable: "patios", sourceKey });
  }
  plan.parties.push(...deduplicateCandidates(candidates));
  return plan;
}

// §3.6 — texto de split (cc/ps/ips/pp_tipo_pessoa) fica ÍNTEGRA para M05 + LegacyRecordMap; nenhum papel/espécie.
export function planLegacySplitPersonTypes(rows: readonly LegacyM08Row[]): LegacySplitPersonTypesPlan {
  const plan = emptyPlan();
  const splits: readonly { readonly table: string; readonly key: string; readonly column: string }[] = [
    { table: "conta_corrente", key: "cc_id", column: "cc_tipo_pessoa" },
    { table: "patio_split", key: "ps_id", column: "ps_tipo_pessoa" },
    { table: "itens_planilha_setor_split", key: "ips_id", column: "ips_tipo_pessoa" },
    { table: "plataforma_pessoa", key: "pp_id", column: "pp_tipo_pessoa" },
  ];
  for (const row of rows) {
    for (const split of splits) {
      if (row[split.key] === undefined || row[split.key] === null) continue;
      const value = text(row[split.column]);
      if (value.trim().length === 0) continue;
      plan.splitTexts.push({ sourceTable: split.table, sourceKey: text(row[split.key]), column: split.column, value });
    }
  }
  return plan;
}

// Sintetiza um Party mínimo para reusar suggestDuplicatePairs SEM editar o módulo de fusão (§3.7/E9).
function toSyntheticParty(party: PlannedParty, index: number): Party {
  const contacts: PartyContact[] = party.contacts.map((contact, contactIndex) => ({
    id: `${party.sourceTable}:${party.sourceKey}:c${contactIndex}`,
    kind: contact.kind, source: contact.source,
    street: contact.street ?? undefined, number: contact.number ?? undefined, complement: contact.complement ?? undefined,
    neighborhood: contact.neighborhood ?? undefined, city: contact.city ?? undefined, state: contact.state ?? undefined,
    postalCode: contact.postalCode ?? undefined, phone: contact.phone ?? undefined, email: contact.email ?? undefined,
    validFrom: contact.validFrom ?? new Date(0), isCurrent: true,
  }));
  return {
    id: `${party.sourceTable}:${party.sourceKey}:${index}`,
    tenantId: party.organizationCode,
    kind: party.kind,
    displayName: party.displayName,
    documentType: party.document.documentType,
    documentKey: party.document.documentKey ?? undefined,
    documentCountry: party.document.documentCountry ?? undefined,
    identityConfidence: party.document.confidence === "CONFIRMED" ? "CONFIRMED" : "PROVISIONAL",
    isActive: true,
    documents: [],
    contacts,
    kinds: [...party.kinds],
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
}

// §3.15 — métrica DO PLANO (contagens puras do planejador): autoMerges = reaproveitamentos por documento
// válido; suggestions via suggestDuplicatePairs (contadas, não persistidas, sem PartyMergeEvent);
// byReason = contagem por espera. O executor (m08.import.ts) usa apenas `suggestions` desta métrica.
export function summarizePartyDeduplication(parties: readonly PlannedParty[]): LegacyDeduplicationMetrics {
  const entries = parties.reduce((total, party) => total + party.snapshots.length, 0);
  let autoMerges = 0;
  for (const party of parties) {
    if (party.document.documentKey !== null && party.snapshots.length > 1) autoMerges += party.snapshots.length - 1;
  }
  const byOrganization = new Map<string, Party[]>();
  parties.forEach((party, index) => {
    const synthetic = toSyntheticParty(party, index);
    const group = byOrganization.get(party.organizationCode);
    if (group) group.push(synthetic);
    else byOrganization.set(party.organizationCode, [synthetic]);
  });
  let suggestions = 0;
  for (const group of byOrganization.values()) suggestions += suggestDuplicatePairs(group).length;
  const byReason: Record<string, number> = {};
  let held = 0;
  for (const party of parties) {
    for (const hold of party.holds) {
      byReason[hold.code] = (byReason[hold.code] ?? 0) + 1;
      held += 1;
    }
  }
  return { entries, parties: parties.length, partiesCreated: parties.length, partiesReused: autoMerges, autoMerges, suggestions, held, byReason };
}
