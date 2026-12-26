// B-LEG-M01-12a — contrato de carga `m01_load@1` das 217 colunas do M01 (pátio e processo de custódia).
//
// Módulo PURO: sem I/O, sem banco, sem relógio, sem log. Quem lê arquivo é o chamador (teste ou, na fatia 12b,
// o projetor do M14). O importador continua sendo do M14; este arquivo só entrega o de-para e a régua:
//   - validador do CSV de colunas (`docs/migracao-legado/m01/colunas.csv`) e do mapa de estados (`estados.csv`);
//   - decisão por veículo: trabalho, histórico ou espera com motivo controlado (§8-D1 = opção C);
//   - datas do sistema antigo (fuso de origem, ausente × inválida, reentrada vinculada);
//   - reconciliação por chave (motor do M14), por situação/pátio e da soma do valor declarado em centavos.
// Nada aqui grava, notifica, cobra ou chama serviço externo. Nada é descartado: o que não passa vai à espera.

import { createHash } from "node:crypto";

import { compileLegacyDictionary, LEGACY_DICTIONARY_EXPECTED_COUNTS, normalizeLegacySourceKey } from "../dictionaries/index.js";
import type { LegacyImportIssueCode } from "../legacy-import-issues.types.js";
import { reconcileLegacySnapshot } from "../reconciliation.engine.js";
import type { LegacyReconciliationReport, LegacyReconciliationSnapshot } from "../reconciliation.types.js";
import type { ImpoundStatus } from "../../impound/impound.types.js";
import { resolveLegacyWallClock } from "../legacy-wall-clock.js";

export const M01_LOAD_CONTRACT_VERSION = "m01_load@1";
export const M01_STATUS_MAP_VERSION = "ve_status@2";

export class M01LoadContractError extends Error {
  readonly code = "invalid_m01_load_contract";

  constructor(readonly problems: readonly string[]) {
    super(`invalid_m01_load_contract: ${problems.slice(0, 20).join(", ")}${problems.length > 20 ? ", ..." : ""}`);
    this.name = "M01LoadContractError";
  }
}

// ── Inventário fechado (PLANO/itens-por-modulo/M01.csv tipo=COL, juntado por tabela.coluna ao MOD/coluna-x-destino.csv)
export const M01_COLUMN_CLASSES = ["trabalho", "correspondencia", "historico", "sem_destino"] as const;
export type M01ColumnClass = (typeof M01_COLUMN_CLASSES)[number];

export const M01_COLUMNS_BY_CLASS: Readonly<Record<M01ColumnClass, readonly string[]>> = Object.freeze({
  trabalho: [
    "atendimento.at_placa", "atendimento_seguradora.at_placa", "atendimento_seguradora.at_veic_marca",
    "atendimento_seguradora.at_veic_modelo", "atendimento_seguradora.at_veic_obs", "conta_corrente.cc_veic_placa",
    "delegacias.de_nome", "documentos_fiscais.df_placa", "notificacao_recebida.nr_data",
    "notificacao_recebida.nr_descricao", "origem_veiculos.ov_descricao", "patios.pa_bairro", "patios.pa_cep",
    "patios.pa_cidade", "patios.pa_descricao", "patios.pa_end_comp", "patios.pa_end_num", "patios.pa_endereco",
    "patios.pa_latitude", "patios.pa_longitude", "patios.pa_uf", "pessoas.pe_latitude", "pessoas.pe_longitude",
    "setores.st_descricao", "setores.st_uf", "uop.uop_nome", "veiculos.ve_data_entrada", "veiculos.ve_data_saida",
    "veiculos.ve_hora_chamado", "veiculos.ve_hora_chegada", "veiculos.ve_hora_entrada", "veiculos.ve_hora_saida",
    "veiculos.ve_km_percorrido", "veiculos.ve_leilao_entrada", "veiculos.ve_num_inquerito",
    "veiculos.ve_num_processo", "veiculos.ve_obs_agente", "veiculos.ve_obs_entrada", "veiculos.ve_obs_saida",
    "veiculos.ve_plataforma", "veiculos.ve_referencia", "veiculos.ve_tem_reparo", "veiculos.ve_tem_vistoria_saida",
    "veiculos.ve_veic_ano", "veiculos.ve_veic_chassi", "veiculos.ve_veic_cor", "veiculos.ve_veic_lacre",
    "veiculos.ve_veic_marca", "veiculos.ve_veic_modelo", "veiculos.ve_veic_motor", "veiculos.ve_veic_placa",
    "veiculos.ve_veic_renavan", "veiculos_adicional.vea_bloqueio", "veiculos_adicional.vea_data_envio",
    "veiculos_adicional.vea_financiado", "veiculos_adicional.vea_motivo", "veiculos_adicional.vea_notificado",
    "veiculos_adicional.vea_num_processo", "veiculos_adicional.vea_roubo", "veiculos_adicional.vea_tem_renajud",
    "veiculos_apresentar.ve_data_apresentacao", "veiculos_apresentar.ve_data_baixa",
    "veiculos_apresentar.ve_data_saida", "veiculos_apresentar.ve_notificado", "veiculos_apresentar.ve_obs",
    "veiculos_apresentar.ve_veic_chassi", "veiculos_apresentar.ve_veic_cor", "veiculos_apresentar.ve_veic_marca",
    "veiculos_apresentar.ve_veic_modelo", "veiculos_apresentar.ve_veic_placa", "veiculos_apresentar.ve_veic_renavan",
    "veiculos_autorizados.va_data", "veiculos_autorizados.va_liberado_ate", "veiculos_autorizados.va_marca",
    "veiculos_autorizados.va_modelo", "veiculos_autorizados.va_placa", "veiculos_documentos.vd_data",
    "veiculos_documentos.vd_dias_reparo", "veiculos_documentos.vd_hora", "veiculos_documentos.vd_lib_cpfcnpj",
    "veiculos_documentos.vd_lib_nome", "veiculos_documentos.vd_obs", "veiculos_documentos.vd_placa_transp",
    "veiculos_documentos.vd_tem_reparo", "vistoria.vev_ano_veiculo", "vistoria.vev_cor_veiculo", "vistoria.vev_marca",
    "vistoria.vev_modelo", "vistoria.vev_placa_veiculo", "vistoria.vev_valor_veiculo", "vistoria1.vi_nchassi",
  ],
  correspondencia: [
    "delegacias.de_apagado", "delegacias.de_empresa", "delegacias.de_id", "delegacias.de_setor",
    "notificacao_recebida.nr_apagado", "notificacao_recebida.nr_descritivo", "notificacao_recebida.nr_empresa",
    "notificacao_recebida.nr_id", "notificacao_recebida.nr_id_veiculo", "notificacao_recebida.nr_usuario",
    "origem_veiculos.ov_apagado", "origem_veiculos.ov_empresa", "origem_veiculos.ov_id", "patios.pa_apagado",
    "patios.pa_cod_cid", "patios.pa_delegacia", "patios.pa_empresa", "patios.pa_id", "patios.pa_s2p_id",
    "patios.pa_setor", "setores.st_apagado", "setores.st_empresa", "setores.st_id", "uop.uop_apagado",
    "uop.uop_delegacia", "uop.uop_empresa", "uop.uop_id", "uop.uop_patio", "uop.uop_setor", "veiculos.ve_apagado",
    "veiculos.ve_auto_socorro", "veiculos.ve_autoridade", "veiculos.ve_cod_cid_destino", "veiculos.ve_cod_cid_origem",
    "veiculos.ve_condutor_cod_cid", "veiculos.ve_condutor_cod_pais", "veiculos.ve_data_pagto", "veiculos.ve_destino",
    "veiculos.ve_empresa", "veiculos.ve_id", "veiculos.ve_id_chamado", "veiculos.ve_leilao_class",
    "veiculos.ve_leilao_lote", "veiculos.ve_leilao_num", "veiculos.ve_motorista", "veiculos.ve_origem",
    "veiculos.ve_patio", "veiculos.ve_proc_cod_cid", "veiculos.ve_proc_cod_pais", "veiculos.ve_prop_cod_cid",
    "veiculos.ve_prop_cod_pais", "veiculos.ve_setor", "veiculos.ve_status", "veiculos.ve_tipo_veiculo",
    "veiculos.ve_uop", "veiculos.ve_usuario_entrada", "veiculos.ve_usuario_saida", "veiculos.ve_veic_marca_fipe",
    "veiculos.ve_veic_modelo_fipe", "veiculos_adicional.vea_empresa", "veiculos_adicional.vea_financeira",
    "veiculos_adicional.vea_id", "veiculos_adicional.vea_id_notificacao", "veiculos_adicional.vea_id_veic",
    "veiculos_adicional.vea_situacao", "veiculos_apresentar.ve_apagado", "veiculos_apresentar.ve_empresa",
    "veiculos_apresentar.ve_id", "veiculos_apresentar.ve_status", "veiculos_apresentar.ve_usuario",
    "veiculos_autorizados.va_apagado", "veiculos_autorizados.va_empresa", "veiculos_autorizados.va_id",
    "veiculos_autorizados.va_usuario", "veiculos_documentos.vd_apagado", "veiculos_documentos.vd_empresa",
    "veiculos_documentos.vd_id", "veiculos_documentos.vd_id_veiculo", "veiculos_documentos.vd_placa",
    "veiculos_documentos.vd_tipo_documento", "veiculos_documentos.vd_usuario",
  ],
  historico: [
    "notificacao_recebida.nr_lancto", "origem_veiculos.ov_tipo", "veiculos.ve_confirmado", "veiculos.ve_cons_final",
    "veiculos.ve_drv", "veiculos.ve_historico", "veiculos.ve_nf_para", "veiculos.ve_num_bem", "veiculos.ve_num_re",
    "veiculos.ve_qnt_foto_docto", "veiculos.ve_qnt_foto_reparo", "veiculos.ve_trans_conv_ant",
    "veiculos_adicional.vea_leilao_drv", "veiculos_adicional.vea_qnt_autos", "veiculos_apresentar.ve_confirmado",
    "veiculos_documentos.vd_veic_conv",
  ],
  sem_destino: [
    "notificacao_recebida.nr_arquivo", "notificacao_recebida.nr_link", "patios.pa_s2p_secretkey",
    "patios.pa_s2p_secretkeysandbox", "patios.pa_s2p_token", "patios.pa_s2p_tokensandbox", "patios.pa_url_cameras",
    "veiculos.ve_doctoPDF7", "veiculos.ve_doctoPDF8", "veiculos.ve_nome_foto_adicional1",
    "veiculos.ve_nome_foto_adicional10", "veiculos.ve_nome_foto_adicional11", "veiculos.ve_nome_foto_adicional2",
    "veiculos.ve_nome_foto_adicional3", "veiculos.ve_nome_foto_adicional4", "veiculos.ve_nome_foto_adicional5",
    "veiculos.ve_nome_foto_adicional6", "veiculos.ve_nome_foto_adicional7", "veiculos.ve_nome_foto_adicional8",
    "veiculos.ve_nome_foto_adicional9", "veiculos.ve_veic_local_chave", "veiculos_adicional.vea_comprador_email",
    "veiculos_adicional.vea_comprador_rg", "veiculos_adicional.vea_consulta_final",
    "veiculos_adicional.vea_consulta_proprietario", "veiculos_adicional.vea_data_retorno",
    "veiculos_adicional.vea_divergencia_cadastral", "veiculos_documentos.vd_placa_lib",
    "veiculos_documentos.vd_placa_reboque",
  ],
});

export const M01_EXPECTED_COLUMN_COUNT = 217;
export const M01_EXPECTED_CLASS_COUNTS: Readonly<Record<M01ColumnClass, number>> = Object.freeze({
  trabalho: 91,
  correspondencia: 81,
  historico: 16,
  sem_destino: 29,
});

/** As 18 tabelas de origem e a coluna de chave de cada uma (a chave de origem vai ao `LegacyRecordMap`). */
export const M01_SOURCE_TABLES: Readonly<Record<string, string>> = Object.freeze({
  atendimento: "at_id",
  atendimento_seguradora: "at_id",
  conta_corrente: "cc_id",
  delegacias: "de_id",
  documentos_fiscais: "df_id",
  notificacao_recebida: "nr_id",
  origem_veiculos: "ov_id",
  patios: "pa_id",
  pessoas: "pe_id",
  setores: "st_id",
  uop: "uop_id",
  veiculos: "ve_id",
  veiculos_adicional: "vea_id",
  veiculos_apresentar: "ve_id",
  veiculos_autorizados: "va_id",
  veiculos_documentos: "vd_id",
  vistoria: "vev_id",
  vistoria1: "vi_id",
});
export const M01_EXPECTED_TABLE_COUNT = 18;

// ── Vocabulário fechado das colunas do CSV ─────────────────────────────────────────────────────────────────
export const M01_DESTINATION_KINDS = ["work", "map", "history", "private_archive", "hold", "structure_only"] as const;
export type M01DestinationKind = (typeof M01_DESTINATION_KINDS)[number];

export const M01_TRANSFORMS = [
  "text_trim",
  "text_trim_restricted",
  "plate_normalize",
  "plate_link_check",
  "chassis_normalize",
  "digits_only",
  "document_digits_restricted",
  "uf_code",
  "decimal_coordinate",
  "integer_value",
  "days_after_date",
  "money_decimal_to_cents",
  "flag_sn",
  "legacy_date_sp",
  "legacy_datetime_sp",
  "legacy_time_text",
  "custody_note",
  "status_map_ve_status",
  "domain_code_map",
  "source_key_map",
  "branch_map",
  "yard_map",
  "company_to_branch_map",
  "soft_delete_flag",
  "legacy_user_ref",
  "date_reference_map",
  "history_payload",
  "attachment_pointer",
  "credential_removed",
  "pii_private_archive_only",
  "structure_only_empty",
] as const;
export type M01Transform = (typeof M01_TRANSFORMS)[number];

/** Blocos donos de destino ainda fora da main: a linha fica declarada e a materialização bloqueada. */
export const M01_PENDING_OWNERS = ["M01-01", "M01-04", "M01-06", "M06"] as const;

const CLASS_TO_PRIMARY_KIND: Readonly<Record<M01ColumnClass, M01DestinationKind>> = {
  trabalho: "work",
  correspondencia: "map",
  historico: "history",
  sem_destino: "private_archive",
};

/** Transformações que NUNCA podem expor valor fora do acervo privado. */
const PRIVATE_ONLY_TRANSFORMS: ReadonlySet<M01Transform> = new Set([
  "credential_removed",
  "pii_private_archive_only",
  "structure_only_empty",
  "attachment_pointer",
]);

export const M01_COLUMN_CSV_HEADER = [
  "item_id",
  "source_table",
  "source_column",
  "source_type",
  "study_class",
  "legacy_usage",
  "destination_kind",
  "destination_field",
  "closed_row_destination",
  "transform_id",
  "null_rule",
  "dirty_rule",
  "materialization",
  "source_evidence",
  "contract_version",
] as const;
export type M01ColumnRow = Readonly<Record<(typeof M01_COLUMN_CSV_HEADER)[number], string>>;

export const M01_STATUS_CSV_HEADER = [
  "sv_id",
  "rotulo_dominio",
  "significado_antigo",
  "ocorrencia_dump",
  "modos_tela_antiga",
  "regua_modo_a",
  "classe_com_saida",
  "classe_sem_saida",
  "motivo_espera",
  "presenca_fisica",
  "impound_status",
  "evento_custodia",
  "dependencia",
  "materializacao",
  "map_version",
] as const;
export type M01StatusRow = Readonly<Record<(typeof M01_STATUS_CSV_HEADER)[number], string>>;

// ── Espera (área de espera do M14): motivo controlado + código do produto ──────────────────────────────────
export const M01_HOLD_REASONS = {
  saida_registrada_com_situacao_aberta: "AMBIGUOUS_OPEN_STATE",
  leiloado_no_antigo_aguarda_ato_de_venda: "AMBIGUOUS_OPEN_STATE",
  fora_da_lista_em_patio: "NO_EXIT_DATE",
  status_desconhecido: "UNKNOWN_CODE",
  codigo_sem_ocorrencia: "AMBIGUOUS_OPEN_STATE",
  sem_data_saida_fisica: "NO_EXIT_DATE",
  data_saida_invalida: "DATE_IMPOSSIBLE",
  data_entrada_invalida: "DATE_IMPOSSIBLE",
  entrada_nao_confirmada: "AMBIGUOUS_OPEN_STATE",
  registro_de_teste: "TEST_ROW",
  vinculo_ambiguo: "ORPHAN_PARENT",
  patio_nao_mapeado: "ORPHAN_PARENT",
  filial_nao_mapeada: "ORPHAN_PARENT",
  // B-GRV-CARGA-EXCLUIDOS: marca de exclusão vazia, nula ou fora do domínio não se adivinha.
  marca_exclusao_indefinida: "AMBIGUOUS_OPEN_STATE",
} as const satisfies Readonly<Record<string, LegacyImportIssueCode>>;
export type M01HoldReason = keyof typeof M01_HOLD_REASONS;

/** Régua da tela "Em pátio" (modo A) do sistema antigo — `PLANO/M01.md:16`, RN-PP-002. */
export const M01_MODE_A_STATUS_CODES: readonly string[] = Object.freeze(["5", "9", "1", "7", "8", "12", "13", "15", "16"]);

// ── Leitura de CSV (texto já lido pelo chamador) ─────────────────────────────────────────────────────────────
export function parseM01Delimited(text: string, expectedHeader: readonly string[]): Record<string, string>[] {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter((line) => line.length > 0);
  const [headerLine, ...body] = lines;
  if (headerLine === undefined) throw new M01LoadContractError(["header_missing"]);
  const header = headerLine.split(";");
  if (header.join(";") !== expectedHeader.join(";")) throw new M01LoadContractError([`header_mismatch:${headerLine}`]);
  return body.map((line, index) => {
    const values = line.split(";");
    if (values.length !== header.length) throw new M01LoadContractError([`column_count:line_${index + 2}`]);
    return Object.fromEntries(header.map((name, position) => [name, values[position] ?? ""]));
  });
}

// ── Validador do contrato de colunas (A-01 / T-01) ───────────────────────────────────────────────────────────
export type M01SchemaFields = ReadonlyMap<string, ReadonlySet<string>>;

export function validateM01ColumnContract(
  rows: readonly Record<string, string>[],
  options: { readonly schemaFields?: M01SchemaFields } = {},
): readonly string[] {
  const problems: string[] = [];
  const expectedClass = new Map<string, M01ColumnClass>();
  for (const cls of M01_COLUMN_CLASSES) for (const id of M01_COLUMNS_BY_CLASS[cls]) expectedClass.set(id, cls);
  if (expectedClass.size !== M01_EXPECTED_COLUMN_COUNT) problems.push(`inventory_size:${expectedClass.size}`);

  const seen = new Set<string>();
  const tables = new Set<string>();
  const classCounts = new Map<string, number>();
  for (const row of rows) {
    const id = row.item_id ?? "";
    if (seen.has(id)) problems.push(`duplicate:${id}`);
    seen.add(id);
    const cls = expectedClass.get(id);
    if (!cls) {
      problems.push(`unexpected_column:${id}`);
      continue;
    }
    if (`${row.source_table}.${row.source_column}` !== id) problems.push(`id_mismatch:${id}`);
    if (!(row.source_table! in M01_SOURCE_TABLES)) problems.push(`unknown_table:${id}`);
    tables.add(row.source_table!);
    if (row.study_class !== cls) problems.push(`class_mismatch:${id}`);
    classCounts.set(cls, (classCounts.get(cls) ?? 0) + 1);
    if (!row.source_type?.trim()) problems.push(`source_type_empty:${id}`);
    if (!row.source_evidence?.trim()) problems.push(`evidence_empty:${id}`);
    if (row.contract_version !== M01_LOAD_CONTRACT_VERSION) problems.push(`version:${id}`);
    for (const rule of [row.null_rule, row.dirty_rule]) if (!rule?.trim()) problems.push(`rule_empty:${id}`);

    const kinds = (row.destination_kind ?? "").split("|").filter(Boolean);
    if (kinds.length === 0) problems.push(`destination_empty:${id}`);
    for (const kind of kinds) if (!(M01_DESTINATION_KINDS as readonly string[]).includes(kind)) problems.push(`destination_kind:${id}:${kind}`);
    if (new Set(kinds).size !== kinds.length) problems.push(`destination_repeated:${id}`);
    // abraço de mãe: todo registro tem o original no acervo privado; nenhuma coluna é descartada.
    if (!kinds.includes("private_archive")) problems.push(`raw_not_preserved:${id}`);
    const primary = CLASS_TO_PRIMARY_KIND[cls];
    if (cls === "sem_destino") {
      if (kinds.some((kind) => kind === "work" || kind === "map" || kind === "history")) problems.push(`sem_destino_exposed:${id}`);
    } else if (!kinds.includes(primary)) {
      problems.push(`primary_destination_missing:${id}:${primary}`);
    }
    const transform = row.transform_id as M01Transform;
    if (!(M01_TRANSFORMS as readonly string[]).includes(transform)) problems.push(`transform:${id}:${row.transform_id}`);
    if (cls === "sem_destino" && !PRIVATE_ONLY_TRANSFORMS.has(transform)) problems.push(`sem_destino_transform:${id}`);
    if (cls !== "sem_destino" && PRIVATE_ONLY_TRANSFORMS.has(transform)) problems.push(`private_transform_on_live:${id}`);
    if (!row.closed_row_destination?.trim()) problems.push(`closed_destination_empty:${id}`);

    const field = row.destination_field ?? "";
    if (!field.trim()) problems.push(`destination_field_empty:${id}`);
    for (const target of field.split("|")) {
      const pending = /^pending:([^:]+):([A-Za-z]+)\.([a-z_]+)$/.exec(target);
      if (pending) {
        if (!(M01_PENDING_OWNERS as readonly string[]).includes(pending[1]!)) problems.push(`pending_owner:${id}:${pending[1]}`);
        if (!row.materialization?.startsWith("destino_pendente:")) problems.push(`pending_not_blocked:${id}`);
        continue;
      }
      const live = /^([A-Za-z]+)\.([a-z_]+)$/.exec(target);
      if (live) {
        const fields = options.schemaFields?.get(live[1]!);
        if (options.schemaFields && (!fields || !fields.has(live[2]!))) problems.push(`schema_field_missing:${id}:${target}`);
        continue;
      }
      if (cls === "sem_destino" && (target === "acervo_privado" || target === "acervo_cifrado")) continue;
      problems.push(`destination_field_invalid:${id}:${target}`);
    }
  }
  for (const id of expectedClass.keys()) if (!seen.has(id)) problems.push(`missing_column:${id}`);
  if (tables.size !== M01_EXPECTED_TABLE_COUNT) problems.push(`table_count:${tables.size}`);
  for (const cls of M01_COLUMN_CLASSES) {
    const count = classCounts.get(cls) ?? 0;
    if (count !== M01_EXPECTED_CLASS_COUNTS[cls]) problems.push(`class_count:${cls}:${count}`);
  }
  if (rows.length !== M01_EXPECTED_COLUMN_COUNT) problems.push(`row_count:${rows.length}`);
  return problems;
}

export type M01CompiledColumn = {
  readonly itemId: string;
  readonly table: string;
  readonly column: string;
  readonly kinds: readonly M01DestinationKind[];
  readonly transform: M01Transform;
};

export function compileM01ColumnContract(
  rows: readonly Record<string, string>[],
  options: { readonly schemaFields?: M01SchemaFields } = {},
): ReadonlyMap<string, M01CompiledColumn> {
  const problems = validateM01ColumnContract(rows, options);
  if (problems.length > 0) throw new M01LoadContractError(problems);
  return new Map(rows.map((row) => [row.item_id!, Object.freeze({
    itemId: row.item_id!,
    table: row.source_table!,
    column: row.source_column!,
    kinds: Object.freeze(row.destination_kind!.split("|") as M01DestinationKind[]),
    transform: row.transform_id as M01Transform,
  })]));
}

/**
 * Separa uma linha bruta pelas colunas do contrato. Coluna só de acervo privado (credencial, dado pessoal sem
 * campo, ponteiro de anexo, coluna sempre vazia) volta só pelo NOME, nunca pelo valor: o valor bruto vai inteiro
 * ao acervo privado pelo M14 e não aparece em saída pública. Coluna desconhecida falha fechado.
 */
export function splitM01RowByDestination(
  contract: ReadonlyMap<string, M01CompiledColumn>,
  table: string,
  row: Readonly<Record<string, unknown>>,
): {
  readonly live: Readonly<Record<string, unknown>>;
  readonly privateArchiveOnlyColumns: readonly string[];
  readonly outsideM01Columns: readonly string[];
} {
  if (!(table in M01_SOURCE_TABLES)) throw new M01LoadContractError([`unknown_table:${table}`]);
  const live: Record<string, unknown> = {};
  const privateOnly: string[] = [];
  const outside: string[] = [];
  for (const [column, value] of Object.entries(row)) {
    const compiled = contract.get(`${table}.${column}`);
    if (!compiled) {
      outside.push(column);
      continue;
    }
    if (PRIVATE_ONLY_TRANSFORMS.has(compiled.transform)) privateOnly.push(column);
    else live[column] = value;
  }
  return { live, privateArchiveOnlyColumns: privateOnly.sort(), outsideM01Columns: outside.sort() };
}

// ── Mapa de estados `ve_status@1` (A-02 / T-02) ──────────────────────────────────────────────────────────────
export type M01StatusClass = "trabalho" | "historico" | "espera";
export type M01StatusEntry = {
  readonly code: string;
  readonly label: string;
  readonly modeA: boolean;
  readonly classWithExit: M01StatusClass;
  readonly classWithoutExit: M01StatusClass;
  readonly holdReason: M01HoldReason | null;
  readonly physicalPresence: string;
  readonly impoundStatus: ImpoundStatus | null;
  readonly dependency: string | null;
};

const STATUS_CLASSES: readonly M01StatusClass[] = ["trabalho", "historico", "espera"];

export function compileM01StatusMap(rows: readonly Record<string, string>[]): ReadonlyMap<string, M01StatusEntry> {
  // A contagem do domínio é a do PRODUTO: o compilador de dicionário do M14 lança erro se não forem 23.
  compileLegacyDictionary(
    "status_veiculos",
    M01_STATUS_MAP_VERSION,
    rows.map((row) => ({ sourceCode: row.sv_id ?? "", label: row.rotulo_dominio ?? "", targetId: `${M01_STATUS_MAP_VERSION}:${row.sv_id ?? ""}` })),
  );
  const problems: string[] = [];
  const entries = new Map<string, M01StatusEntry>();
  for (const row of rows) {
    const code = normalizeLegacySourceKey(row.sv_id ?? "");
    if (!/^\d+$/.test(code)) problems.push(`code:${row.sv_id}`);
    const modeA = M01_MODE_A_STATUS_CODES.includes(code);
    if ((row.regua_modo_a === "sim") !== modeA) problems.push(`mode_a_mismatch:${code}`);
    const withExit = row.classe_com_saida as M01StatusClass;
    const withoutExit = row.classe_sem_saida as M01StatusClass;
    if (!STATUS_CLASSES.includes(withExit) || !STATUS_CLASSES.includes(withoutExit)) problems.push(`class:${code}`);
    const occurred = row.ocorrencia_dump === "com_ocorrencia";
    if (!occurred && row.ocorrencia_dump !== "sem_ocorrencia") problems.push(`occurrence:${code}`);
    // §8-D1 opção C: régua do modo A produz trabalho (com ou sem saída).
    if (modeA && (withExit !== "espera" || withoutExit !== "trabalho")) problems.push(`mode_a_not_work:${code}`);
    // Fora do modo A nada vira trabalho; sem saída física vai à espera com motivo.
    if (!modeA && (withExit === "trabalho" || withoutExit !== "espera")) problems.push(`outside_a_rule:${code}`);
    // Código do domínio sem ocorrência: reserva → espera (Emenda 1/2).
    if (!occurred && (withExit !== "espera" || withoutExit !== "espera" || row.motivo_espera !== "codigo_sem_ocorrencia")) {
      problems.push(`reserve_rule:${code}`);
    }
    if (occurred && !modeA && row.motivo_espera !== "sem_data_saida_fisica") problems.push(`no_exit_reason:${code}`);
    const holdReason = row.motivo_espera ? (row.motivo_espera as M01HoldReason) : null;
    if (holdReason !== null && !(holdReason in M01_HOLD_REASONS)) problems.push(`hold_reason:${code}`);
    if ((withExit === "espera" || withoutExit === "espera") && holdReason === null) problems.push(`hold_without_reason:${code}`);
    const impoundStatus = row.impound_status ? (row.impound_status as ImpoundStatus) : null;
    if (impoundStatus === null && modeA && !row.dependencia) problems.push(`work_without_state_or_dependency:${code}`);
    if (!modeA && impoundStatus !== null) problems.push(`state_on_non_work:${code}`);
    if (row.dependencia && !(M01_PENDING_OWNERS as readonly string[]).includes(row.dependencia)) problems.push(`dependency:${code}`);
    if (row.map_version !== M01_STATUS_MAP_VERSION) problems.push(`version:${code}`);
    if (entries.has(code)) problems.push(`duplicate:${code}`);
    entries.set(code, Object.freeze({
      code,
      label: row.rotulo_dominio ?? "",
      modeA,
      classWithExit: withExit,
      classWithoutExit: withoutExit,
      holdReason,
      physicalPresence: row.presenca_fisica ?? "",
      impoundStatus,
      dependency: row.dependencia ? row.dependencia : null,
    }));
  }
  if (entries.size !== LEGACY_DICTIONARY_EXPECTED_COUNTS.status_veiculos) problems.push(`domain_size:${entries.size}`);
  for (const code of M01_MODE_A_STATUS_CODES) if (!entries.has(code)) problems.push(`mode_a_code_missing:${code}`);
  if (problems.length > 0) throw new M01LoadContractError(problems);
  return entries;
}

// ── Datas do sistema antigo (A-03 / T-03) ────────────────────────────────────────────────────────────────────
/** Piso de plausibilidade. 0000, 1899, 1970 e séculos implausíveis (`PLANO/M01.md:181`) ficam abaixo dele. */
export const M01_PLAUSIBLE_DATE_FLOOR = "1990-01-01";
export const M01_SOURCE_TIME_ZONE = "America/Sao_Paulo";

export type M01LegacyDate =
  | { readonly kind: "absent" }
  | { readonly kind: "invalid"; readonly code: "malformed" | "impossible_calendar" | "implausible" }
  | { readonly kind: "valid"; readonly civilDate: string };

/** `ceiling` é a data do original da virada (nunca o relógio da máquina). */
export function parseM01LegacyDate(value: unknown, ceiling: string): M01LegacyDate {
  if (value === null || value === undefined) return { kind: "absent" };
  if (typeof value !== "string") return { kind: "invalid", code: "malformed" };
  const text = value.trim();
  if (text === "") return { kind: "absent" };
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T]00:00:00)?$/.exec(text);
  if (!match) return { kind: "invalid", code: "malformed" };
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (month < 1 || month > 12 || day < 1 || probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1
    || probe.getUTCDate() !== day) {
    return { kind: "invalid", code: "impossible_calendar" };
  }
  const civilDate = `${match[1]}-${match[2]}-${match[3]}`;
  if (civilDate < M01_PLAUSIBLE_DATE_FLOOR || civilDate > ceiling) return { kind: "invalid", code: "implausible" };
  return { kind: "valid", civilDate };
}

/** Hora `HH:MM` do sistema antigo; qualquer outra forma é tratada como ausente (nunca inventada). */
export function parseM01LegacyTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(value.trim());
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return null;
  return `${match[1]}:${match[2]}`;
}

/**
 * Data civil (+ hora, se houver) no fuso de origem → instante UTC. A data civil é devolvida intacta: a virada de
 * dia do UTC não muda o dia do processo. Sem hora válida, o instante é o início do dia civil e vem marcado.
 */
export function composeM01SourceInstant(civilDate: string, time: string | null): {
  readonly civilDate: string;
  readonly instantUtc: string;
  readonly timeSource: "legacy_time" | "date_only";
} {
  const [year, month, day] = civilDate.split("-").map(Number) as [number, number, number];
  const [hour, minute] = time ? (time.split(":").map(Number) as [number, number]) : [0, 0];
  const instant = resolveLegacyWallClock(year, month, day, hour, minute, 0, M01_SOURCE_TIME_ZONE).instantMs;
  return { civilDate, instantUtc: new Date(instant).toISOString(), timeSource: time ? "legacy_time" : "date_only" };
}

/** A hora legada existe no relógio de parede do fuso de origem? Sem hora (`null`) conta como existente. */
export function m01LegacyWallTimeExists(civilDate: string, time: string | null): boolean {
  if (time === null) return true;
  const [year, month, day] = civilDate.split("-").map(Number) as [number, number, number];
  const [hour, minute] = time.split(":").map(Number) as [number, number];
  return resolveLegacyWallClock(year, month, day, hour, minute, 0, M01_SOURCE_TIME_ZONE).exists;
}

export function nextM01CalendarDay(civilDate: string): string {
  const [year, month, day] = civilDate.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
}

export type M01PassageLink = { readonly sourceKey: string; readonly exitDate: unknown };

/**
 * Fluxos 037/038 — reentrada. O vínculo vem da chave de origem e da passagem (nunca da placa isolada).
 * Data explícita válida prevalece sempre. Sem data: só a passagem vinculada a UMA anterior com saída conhecida
 * recebe o default "dia seguinte à saída"; primeira passagem e saída desconhecida não recebem default.
 */
export function resolveM01ReentryEntryDate(input: {
  readonly explicitEntryDate: unknown;
  readonly linkedPreviousPassages: readonly M01PassageLink[];
  readonly plateOnlyMatches: number;
  readonly ceiling: string;
}):
  | { readonly kind: "explicit"; readonly civilDate: string }
  | { readonly kind: "default_next_day"; readonly civilDate: string; readonly previousSourceKey: string }
  | { readonly kind: "no_default"; readonly reason: "first_passage" | "previous_exit_unknown" | "explicit_date_invalid" }
  | { readonly kind: "hold"; readonly reason: "vinculo_ambiguo" } {
  const explicit = parseM01LegacyDate(input.explicitEntryDate, input.ceiling);
  if (explicit.kind === "valid") return { kind: "explicit", civilDate: explicit.civilDate };
  if (explicit.kind === "invalid") return { kind: "no_default", reason: "explicit_date_invalid" };
  if (input.linkedPreviousPassages.length > 1) return { kind: "hold", reason: "vinculo_ambiguo" };
  const [previous] = input.linkedPreviousPassages;
  if (!previous) return input.plateOnlyMatches > 0 ? { kind: "hold", reason: "vinculo_ambiguo" } : { kind: "no_default", reason: "first_passage" };
  const exit = parseM01LegacyDate(previous.exitDate, input.ceiling);
  if (exit.kind !== "valid") return { kind: "no_default", reason: "previous_exit_unknown" };
  return { kind: "default_next_day", civilDate: nextM01CalendarDay(exit.civilDate), previousSourceKey: previous.sourceKey };
}

// ── Decisão por veículo (A-02 / A-03 / T-02 / T-03) ──────────────────────────────────────────────────────────
export type M01VehicleRow = {
  readonly sourceKey: string;
  readonly status: unknown;
  /** `veiculos.ve_apagado`. Obrigatória: quem monta a linha não pode esquecer a marca de exclusão. */
  readonly deletionMark: unknown;
  readonly confirmed?: unknown;
  readonly entryDate?: unknown;
  readonly entryTime?: unknown;
  readonly exitDate?: unknown;
  readonly yardKey?: unknown;
  readonly companyKey?: unknown;
};

export type M01DecisionContext = {
  /** Organização do ATOR autenticado. Nenhum campo da linha (ve_empresa, corpo) decide organização. */
  readonly actorTenantId: string;
  readonly statusMap: ReadonlyMap<string, M01StatusEntry>;
  /** Mapa aprovado pátio antigo → referência do pátio no ERP (M14). */
  readonly yardMap: ReadonlyMap<string, string>;
  /** Pátios de teste (E-061): linha deles nunca vira processo vivo. */
  readonly testYardKeys: ReadonlySet<string>;
  /** Mapa aprovado empresa antiga → filial (D-M02-7). */
  readonly branchMap: ReadonlyMap<string, string>;
  /** Data do original da virada (teto de plausibilidade). */
  readonly ceiling: string;
};

export type M01VehicleDecision =
  | {
      readonly kind: "work";
      readonly tenantId: string;
      readonly sourceKey: string;
      readonly statusCode: string;
      readonly impoundStatus: ImpoundStatus | null;
      readonly materialization: "awaiting_m14_projection" | "blocked_dependency";
      readonly dependency: string | null;
      readonly yardRef: string;
      readonly branchRef: string;
      readonly entry: ReturnType<typeof composeM01SourceInstant>;
    }
  | {
      readonly kind: "history";
      readonly tenantId: string;
      readonly sourceKey: string;
      readonly statusCode: string;
      readonly periodState: "historical" | "undetermined";
      readonly exitCivilDate: string;
    }
  | {
      /** Excluído no sistema antigo: fica só no arquivo, nunca vira processo (B-GRV-CARGA-EXCLUIDOS). */
      readonly kind: "excluded";
      readonly tenantId: string;
      readonly sourceKey: string;
      readonly statusCode: string | null;
      readonly originalPreserved: true;
    }
  | {
      readonly kind: "hold";
      readonly tenantId: string;
      readonly sourceKey: string;
      readonly statusCode: string | null;
      readonly reason: M01HoldReason;
      readonly issueCode: LegacyImportIssueCode;
      readonly recordClass: "historical" | "test";
      readonly originalPreserved: true;
    };

function present(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text === "" ? null : text;
}

export function decideM01VehicleRow(row: M01VehicleRow, context: M01DecisionContext): M01VehicleDecision {
  const tenantId = context.actorTenantId;
  const sourceKey = row.sourceKey;
  const rawStatus = present(row.status);
  const statusCode = rawStatus === null ? null : normalizeLegacySourceKey(rawStatus);
  const hold = (reason: M01HoldReason, recordClass: "historical" | "test" = "historical"): M01VehicleDecision => ({
    kind: "hold",
    tenantId,
    sourceKey,
    statusCode,
    reason,
    issueCode: M01_HOLD_REASONS[reason],
    recordClass,
    originalPreserved: true,
  });
  const excluded = (): M01VehicleDecision => ({ kind: "excluded", tenantId, sourceKey, statusCode, originalPreserved: true });

  const yardKey = present(row.yardKey);
  if (yardKey !== null && context.testYardKeys.has(yardKey)) return hold("registro_de_teste", "test");

  // A tela antiga só mostrava `ve_apagado = 'N'`; comparação exata, sem aparar nem trocar caixa.
  const mark = row.deletionMark;
  if (mark === "S") return excluded();
  if (mark !== "N") return hold("marca_exclusao_indefinida");

  const entry = statusCode === null ? undefined : context.statusMap.get(statusCode);
  if (!entry || statusCode === null) return hold("status_desconhecido");
  const exit = parseM01LegacyDate(row.exitDate, context.ceiling);

  if (!entry.modeA) {
    if (entry.classWithExit === "espera") return hold(entry.holdReason ?? "status_desconhecido");
    if (exit.kind === "absent") return hold(["20", "21", "23"].includes(statusCode) ? "fora_da_lista_em_patio" : "sem_data_saida_fisica");
    if (exit.kind === "invalid") return hold("data_saida_invalida");
    const entryDate = parseM01LegacyDate(row.entryDate, context.ceiling);
    return {
      kind: "history",
      tenantId,
      sourceKey,
      statusCode,
      periodState: entryDate.kind === "valid" ? "historical" : "undetermined",
      exitCivilDate: exit.civilDate,
    };
  }

  if (exit.kind !== "absent") return hold("saida_registrada_com_situacao_aberta");
  if (statusCode === "8") return hold("leiloado_no_antigo_aguarda_ato_de_venda");

  // Régua do modo A → trabalho. `ve_confirmado = N` só entra como trabalho quando o próprio estado diz que o
  // veículo ainda está a caminho (Em Trânsito → IN_REMOVAL); fora disso não vira custódia por chute.
  const confirmed = present(row.confirmed);
  if (confirmed !== null && confirmed.toUpperCase() === "N" && entry.physicalPresence !== "a_caminho") {
    return hold("entrada_nao_confirmada");
  }
  if (yardKey === null || !context.yardMap.has(yardKey)) return hold("patio_nao_mapeado");
  const companyKey = present(row.companyKey);
  if (companyKey === null || !context.branchMap.has(companyKey)) return hold("filial_nao_mapeada");
  const entryDate = parseM01LegacyDate(row.entryDate, context.ceiling);
  if (entryDate.kind !== "valid") return hold("data_entrada_invalida");
  const entryTime = parseM01LegacyTime(row.entryTime);
  return {
    kind: "work",
    tenantId,
    sourceKey,
    statusCode,
    impoundStatus: entry.impoundStatus,
    materialization: entry.dependency === null && entry.impoundStatus !== null ? "awaiting_m14_projection" : "blocked_dependency",
    dependency: entry.dependency,
    yardRef: context.yardMap.get(yardKey)!,
    branchRef: context.branchMap.get(companyKey)!,
    entry: composeM01SourceInstant(entryDate.civilDate, entryTime !== null && m01LegacyWallTimeExists(entryDate.civilDate, entryTime) ? entryTime : null),
  };
}

// ── Valor declarado (`vistoria.vev_valor_veiculo`, decimal(10,2)) → centavos exatos, sem ponto flutuante ─────
export type M01DeclaredValue =
  | { readonly bucket: "absent"; readonly cents: null }
  | { readonly bucket: "invalid"; readonly cents: null }
  | { readonly bucket: "valid"; readonly cents: string };

export function parseM01DeclaredValueCents(value: unknown): M01DeclaredValue {
  if (value === null || value === undefined) return { bucket: "absent", cents: null };
  const text = String(value).trim();
  if (text === "") return { bucket: "absent", cents: null };
  const match = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return { bucket: "invalid", cents: null };
  const cents = BigInt(match[1]!) * 100n + BigInt((match[2] ?? "").padEnd(2, "0"));
  return { bucket: "valid", cents: cents.toString() };
}

// ── Reconciliação (A-04 / T-04) ──────────────────────────────────────────────────────────────────────────────
export type M01TableKeys = {
  readonly sourceKeys: readonly string[];
  readonly preservedKeys: readonly string[];
  readonly heldKeys: readonly string[];
  readonly structureOnlyKeys: readonly string[];
};

/** Monta o instantâneo de chaves das 18 tabelas para o motor de reconciliação do M14 (sem dinheiro do M03/M04). */
export function buildM01KeySnapshot(batchId: string, tables: Readonly<Record<string, M01TableKeys>>): LegacyReconciliationSnapshot {
  const names = Object.keys(tables).sort();
  const expected = Object.keys(M01_SOURCE_TABLES).sort();
  if (names.join(",") !== expected.join(",")) {
    throw new M01LoadContractError([`tables:${names.filter((name) => !expected.includes(name)).join("|")}:${expected.filter((name) => !names.includes(name)).join("|")}`]);
  }
  return {
    batchId,
    tables: names.map((sourceTable) => ({
      sourceTable,
      sourceKeys: [...tables[sourceTable]!.sourceKeys],
      preservedKeys: [...tables[sourceTable]!.preservedKeys],
      heldKeys: [...tables[sourceTable]!.heldKeys],
      structureOnlyKeys: [...tables[sourceTable]!.structureOnlyKeys],
    })),
    money: [],
    fiscal: [],
    media: [],
    parity: [],
  };
}

/** Distribui as decisões de veículo nos destinos da reconciliação: trabalho/histórico/excluído preservam, espera segura. */
export function m01VehicleKeys(sourceKeys: readonly string[], decisions: readonly M01VehicleDecision[]): M01TableKeys {
  return {
    sourceKeys,
    preservedKeys: decisions.filter((decision) => decision.kind !== "hold").map((decision) => decision.sourceKey),
    heldKeys: decisions.filter((decision) => decision.kind === "hold").map((decision) => decision.sourceKey),
    structureOnlyKeys: [],
  };
}

export type M01DimensionRecord = {
  readonly sourceKey: string;
  readonly statusCode: string | null;
  readonly yardKey: string | null;
  readonly destination: "work" | "history" | "excluded" | "hold" | "test";
};

export type M01DeclaredValueRecord = {
  readonly sourceKey: string;
  readonly statusCode: string | null;
  readonly yardKey: string | null;
  readonly held: boolean;
  readonly value: M01DeclaredValue;
};

export type M01ReconciliationBlocker = {
  readonly code: "DIMENSION_UNEXPLAINED" | "DECLARED_VALUE_UNEXPLAINED";
  readonly dimension: string;
  readonly differenceCount?: number;
  readonly differenceCents?: string;
};

export type M01ReconciliationReport = {
  readonly version: typeof M01_LOAD_CONTRACT_VERSION;
  readonly status: "ready" | "blocked";
  readonly keys: LegacyReconciliationReport;
  readonly dimensions: readonly {
    readonly axis: "status" | "yard" | "destination";
    readonly ref: string;
    readonly sourceCount: number;
    readonly targetCount: number;
  }[];
  readonly declaredValue: readonly {
    readonly statusRef: string;
    readonly yardRef: string;
    readonly valueClass: "valid" | "absent" | "invalid" | "held";
    readonly sourceCents: string;
    readonly targetCents: string;
    readonly sourceCount: number;
    readonly targetCount: number;
  }[];
  readonly blockers: readonly M01ReconciliationBlocker[];
};

function dimensionRef(axis: "status" | "yard" | "destination", value: string | null): string {
  if (value === null) return "nulo";
  if (axis === "yard") return opaqueM01Ref(value);
  return value;
}

/** Referência opaca para relatório público: nunca o valor de origem. */
export function opaqueM01Ref(value: string): string {
  return `sha256:${createHash("sha256").update(value, "utf8").digest("hex").slice(0, 24)}`;
}

function countBy(records: readonly M01DimensionRecord[], pick: (record: M01DimensionRecord) => string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const record of records) counts.set(pick(record), (counts.get(pick(record)) ?? 0) + 1);
  return counts;
}

export function reconcileM01Load(input: {
  readonly keySnapshot: LegacyReconciliationSnapshot;
  readonly sourceVehicles: readonly M01DimensionRecord[];
  readonly targetVehicles: readonly M01DimensionRecord[];
  readonly sourceDeclaredValues: readonly M01DeclaredValueRecord[];
  readonly targetDeclaredValues: readonly M01DeclaredValueRecord[];
}): M01ReconciliationReport {
  const keys = reconcileLegacySnapshot(input.keySnapshot);
  const blockers: M01ReconciliationBlocker[] = [];

  const dimensions: M01ReconciliationReport["dimensions"][number][] = [];
  const axes: readonly ["status" | "yard" | "destination", (record: M01DimensionRecord) => string][] = [
    ["status", (record) => dimensionRef("status", record.statusCode)],
    ["yard", (record) => dimensionRef("yard", record.yardKey)],
    ["destination", (record) => record.destination],
  ];
  for (const [axis, pick] of axes) {
    const source = countBy(input.sourceVehicles, pick);
    const target = countBy(input.targetVehicles, pick);
    for (const ref of [...new Set([...source.keys(), ...target.keys()])].sort()) {
      const sourceCount = source.get(ref) ?? 0;
      const targetCount = target.get(ref) ?? 0;
      dimensions.push({ axis, ref, sourceCount, targetCount });
      if (sourceCount !== targetCount) {
        blockers.push({ code: "DIMENSION_UNEXPLAINED", dimension: `${axis}.${ref}`, differenceCount: sourceCount - targetCount });
      }
    }
  }

  const valueGroups = new Map<string, { statusRef: string; yardRef: string; bucket: "valid" | "absent" | "invalid" | "held"; source: bigint; target: bigint; sourceCount: number; targetCount: number }>();
  const addValue = (record: M01DeclaredValueRecord, side: "source" | "target"): void => {
    const bucket = record.held ? "held" : record.value.bucket;
    const statusRef = dimensionRef("status", record.statusCode);
    const yardRef = dimensionRef("yard", record.yardKey);
    const key = `${statusRef}\u001f${yardRef}\u001f${bucket}`;
    const group = valueGroups.get(key) ?? { statusRef, yardRef, bucket, source: 0n, target: 0n, sourceCount: 0, targetCount: 0 };
    const cents = record.value.bucket === "valid" ? BigInt(record.value.cents) : 0n;
    if (side === "source") {
      group.source += cents;
      group.sourceCount += 1;
    } else {
      group.target += cents;
      group.targetCount += 1;
    }
    valueGroups.set(key, group);
  };
  for (const record of input.sourceDeclaredValues) addValue(record, "source");
  for (const record of input.targetDeclaredValues) addValue(record, "target");
  const declaredValue = [...valueGroups.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, group]) => {
    // Sem tolerância: um centavo ou uma linha de diferença bloqueia.
    if (group.source !== group.target || group.sourceCount !== group.targetCount) {
      blockers.push({
        code: "DECLARED_VALUE_UNEXPLAINED",
        dimension: `declared_value.${group.statusRef}.${group.yardRef}.${group.bucket}`,
        differenceCents: (group.source - group.target).toString(),
        differenceCount: group.sourceCount - group.targetCount,
      });
    }
    return {
      statusRef: group.statusRef,
      yardRef: group.yardRef,
      valueClass: group.bucket,
      sourceCents: group.source.toString(),
      targetCents: group.target.toString(),
      sourceCount: group.sourceCount,
      targetCount: group.targetCount,
    };
  });

  return {
    version: M01_LOAD_CONTRACT_VERSION,
    status: keys.status === "blocked" || blockers.length > 0 ? "blocked" : "ready",
    keys,
    dimensions,
    declaredValue,
    blockers,
  };
}
