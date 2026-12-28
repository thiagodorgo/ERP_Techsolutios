import { isDeepStrictEqual } from "node:util";

import { isLegacyPaymentCredential } from "../card-screening.mjs";
import { LEGACY_DELETION_MARKS, M03_CATALOG_DELETION_MARK } from "../contracts/legacy-deletion-marks.js";
import type { LegacyColumnDestination, LegacyColumnInventoryRow, LegacyColumnPlan } from "../legacy-column-plan.js";
import type { LegacyImportIssueDraft } from "../legacy-import-issues.types.js";
import type { LegacyHistoricalRecordInput } from "../legacy-import.types.js";

/** Fontes financeiras antigas; a lista não habilita a leitura ou a importação. */
export const M03_ARCHIVE_FINANCIAL_SOURCES = [
  "auto_socorro_planilha", "conta_corrente", "contas", "itens_planilha",
  "itens_planilha_setor", "patios_planilha", "plataforma", "plataforma_pessoa",
  "plataforma_valores", "tipo_veiculo", "veiculos", "veiculos_adicional",
  "veiculos_custo", "veiculos_itens",
] as const;

export type M03SourceTable = (typeof M03_ARCHIVE_FINANCIAL_SOURCES)[number];

/** Contrato de nomes físicos do recorte M03; não ativa importação. */
const M03_COLUMN_IDS = new Set<string>([
  "auto_socorro_planilha.asp_apagado",
  "auto_socorro_planilha.asp_auto_socorro",
  "auto_socorro_planilha.asp_descricao",
  "auto_socorro_planilha.asp_empresa",
  "auto_socorro_planilha.asp_id",
  "auto_socorro_planilha.asp_item",
  "auto_socorro_planilha.asp_tipo_cobranca",
  "auto_socorro_planilha.asp_tipo_veiculo",
  "auto_socorro_planilha.asp_valor",
  "conta_corrente.cc_bloq",
  "conta_corrente.cc_bloq_aceite",
  "conta_corrente.cc_bloq_barcode",
  "conta_corrente.cc_bloq_codegateway",
  "conta_corrente.cc_bloq_digitableline",
  "conta_corrente.cc_bloq_intermediador_id",
  "conta_corrente.cc_bloq_intermediador_nome",
  "conta_corrente.cc_bloq_url",
  "conta_corrente.cc_cart_cod_autorizacao",
  "conta_corrente.cc_cart_id_adquirente",
  "conta_corrente.cc_cart_num",
  "conta_corrente.cc_cart_token",
  "conta_corrente.cc_docto",
  "conta_corrente.cc_empresa",
  "conta_corrente.cc_id",
  "conta_corrente.cc_id_pessoa",
  "conta_corrente.cc_id_plataforma",
  "conta_corrente.cc_idtransaction",
  "conta_corrente.cc_json",
  "conta_corrente.cc_pix_chave",
  "conta_corrente.cc_pix_id",
  "conta_corrente.cc_saldo",
  "conta_corrente.cc_status_nome",
  "contas.cl_bloq_intermediador_id",
  "contas.cl_bloq_intermediador_nome",
  "contas.ct_bloq",
  "contas.ct_bloq_barcode",
  "contas.ct_bloq_codegateway",
  "contas.ct_bloq_digitableline",
  "contas.ct_bloq_url",
  "contas.ct_idtransaction",
  "contas.ct_pix_chave",
  "contas.ct_pix_id",
  "contas.ct_plataforma",
  "itens_planilha.it_apagado",
  "itens_planilha.it_descricao",
  "itens_planilha_setor.its_apagado",
  "itens_planilha_setor.its_descricao",
  "itens_planilha_setor.its_empresa",
  "itens_planilha_setor.its_id",
  "itens_planilha_setor.its_item",
  "itens_planilha_setor.its_setor",
  "itens_planilha_setor.its_tipo_cobranca",
  "itens_planilha_setor.its_tipo_veiculo",
  "itens_planilha_setor.its_valor",
  "itens_planilha_setor.its_valor_novo",
  "patios_planilha.pap_apagado",
  "patios_planilha.pap_descricao",
  "patios_planilha.pap_empresa",
  "patios_planilha.pap_id",
  "patios_planilha.pap_item",
  "patios_planilha.pap_patio",
  "patios_planilha.pap_tipo_cobranca",
  "patios_planilha.pap_tipo_veiculo",
  "patios_planilha.pap_valor",
  "plataforma.pl_id",
  "plataforma.pl_nome",
  "plataforma.pl_secretkey",
  "plataforma.pl_secretkeysandbox",
  "plataforma.pl_token",
  "plataforma.pl_tokensandbox",
  "plataforma.pl_tx_boleto",
  "plataforma.pl_tx_cart_cred",
  "plataforma.pl_tx_cart_deb",
  "plataforma.pl_tx_pix",
  "plataforma_pessoa.pp_id",
  "plataforma_pessoa.pp_id_pessoa",
  "plataforma_pessoa.pp_id_pessoanaplataforma",
  "plataforma_pessoa.pp_id_plataforma",
  "plataforma_pessoa.pp_secretkey",
  "plataforma_pessoa.pp_secretkeysandbox",
  "plataforma_pessoa.pp_token",
  "plataforma_pessoa.pp_tokensandbox",
  "plataforma_valores.pv_cod_servico",
  "plataforma_valores.pv_desc_servico",
  "plataforma_valores.pv_id",
  "plataforma_valores.pv_id_plataforma",
  "plataforma_valores.pv_valor",
  "tipo_veiculo.tv_apagado",
  "tipo_veiculo.tv_descricao",
  "tipo_veiculo.tv_empresa",
  "tipo_veiculo.tv_id",
  "veiculos.ve_pagador_cpf",
  "veiculos.ve_pagador_nome",
  "veiculos.ve_valor",
  "veiculos_adicional.vea_pendencias",
  "veiculos_adicional.vea_val_pendencias",
  "veiculos_custo.vc_cod_servico",
  "veiculos_itens.vei_apagado",
  "veiculos_itens.vei_descricao",
  "veiculos_itens.vei_empresa",
  "veiculos_itens.vei_final",
  "veiculos_itens.vei_id",
  "veiculos_itens.vei_id_planilha_setor",
  "veiculos_itens.vei_id_veic",
  "veiculos_itens.vei_inicio",
  "veiculos_itens.vei_item",
  "veiculos_itens.vei_obs",
  "veiculos_itens.vei_quant",
  "veiculos_itens.vei_quant_cobrada",
  "veiculos_itens.vei_selecionado",
  "veiculos_itens.vei_tipo_cobranca",
  "veiculos_itens.vei_valtotal",
  "veiculos_itens.vei_valunit",
]);

export function assertM03Inventory(columnIds: readonly string[]): void {
  const actual = new Set(columnIds);
  if (columnIds.length !== M03_COLUMN_IDS.size || actual.size !== columnIds.length || [...actual].some((id) => !M03_COLUMN_IDS.has(id))) {
    throw new Error("legacy_m03_inventory_mismatch");
  }
}

/** A mesma coluna chegou com outro valor: a linha mudou no sistema antigo. */
export class LegacyM03RowChangedError extends Error {
  constructor() {
    super("legacy_m03_payload_conflict");
    this.name = "LegacyM03RowChangedError";
  }
}

/** União de fatias já sanitizadas; colisões divergentes nunca são sobrescritas. */
export function composePhysicalPayload(slices: readonly Readonly<Record<string, unknown>>[]): Record<string, unknown> {
  const result: Record<string, unknown> = Object.create(null);
  for (const slice of slices) {
    for (const [key, value] of Object.entries(slice)) {
      if (Object.hasOwn(result, key) && !isDeepStrictEqual(result[key], value)) {
        throw new LegacyM03RowChangedError();
      }
      Object.defineProperty(result, key, { value, enumerable: true, configurable: true, writable: true });
    }
  }
  return { ...result };
}

export const M03_KEY_COLUMNS = {
  auto_socorro_planilha: "asp_id",
  conta_corrente: "cc_id",
  contas: "ct_id",
  itens_planilha: "it_id",
  itens_planilha_setor: "its_id",
  patios_planilha: "pap_id",
  plataforma: "pl_id",
  plataforma_pessoa: "pp_id",
  plataforma_valores: "pv_id",
  tipo_veiculo: "tv_id",
  veiculos: "ve_id",
  veiculos_adicional: "vea_id",
  veiculos_custo: "vc_id",
  veiculos_itens: "vei_id",
} satisfies Record<M03SourceTable, string>;

type M03YardCarrier = { kind: "organization" } | { kind: "yard" | "vehicle"; column: string };
export const M03_YARD_CARRIERS = {
  auto_socorro_planilha: { kind: "organization" },
  conta_corrente: { kind: "organization" },
  contas: { kind: "organization" },
  itens_planilha: { kind: "organization" },
  itens_planilha_setor: { kind: "organization" },
  patios_planilha: { kind: "yard", column: "pap_patio" },
  plataforma: { kind: "organization" },
  plataforma_pessoa: { kind: "organization" },
  plataforma_valores: { kind: "organization" },
  tipo_veiculo: { kind: "organization" },
  veiculos: { kind: "yard", column: "ve_patio" },
  veiculos_adicional: { kind: "vehicle", column: "vea_id_veic" },
  veiculos_custo: { kind: "vehicle", column: "vc_id_veic" },
  veiculos_itens: { kind: "vehicle", column: "vei_id_veic" },
} as const satisfies Record<M03SourceTable, M03YardCarrier>;

const CENT_FIELDS = new Set([
  "asp_valor", "cc_saldo", "its_valor", "its_valor_novo", "pap_valor", "pv_valor",
  "ve_valor", "vea_val_pendencias", "vei_valtotal", "vei_valunit",
]);

export function compileM03ColumnPlan(
  rows: readonly LegacyColumnInventoryRow[],
): readonly LegacyColumnPlan[] {
  assertM03Inventory(rows.map(({ itemId }) => itemId));
  return rows.map((item) => {
    const [table, column] = item.itemId.split(".");
    let destination: LegacyColumnDestination;
    if (isLegacyPaymentCredential(table, column)) destination = "credential_removed";
    else if (item.usage === "sempre_vazia") destination = "structure_only";
    else if (CENT_FIELDS.has(column)) destination = "money_transport";
    else if (item.description === "correspondencia → LegacyRecordMap") destination = "record_map";
    else if (item.description === "sem_destino → (sem destino)") destination = "historical_fallback";
    else if (item.description.startsWith("trabalho → ")) destination = "work_transport";
    else if (item.description === "historico → HistoricalRecord") destination = "historical_record";
    else throw new Error("legacy_m03_invalid_destination");
    return { ...item, table, column, destination };
  });
}

export type M03Destination = "archive" | "work" | "hold" | "removed-secret";
export function classifyM03Row(row: {
  readonly periodState: LegacyHistoricalRecordInput["periodState"];
  readonly issues: readonly Pick<LegacyImportIssueDraft, "severity" | "issueCode">[];
}): M03Destination {
  if (row.issues.some((issue) => issue.severity !== "info")) return "hold";
  if (row.issues.some((issue) => issue.issueCode === "CREDENTIAL_REMOVED")) return "removed-secret";
  return row.periodState === "open" ? "work" : "archive";
}

export function hasM03YardCarrier(source: string): boolean {
  return Object.hasOwn(M03_YARD_CARRIERS, source)
    && M03_YARD_CARRIERS[source as M03SourceTable].kind !== "organization";
}

export const M03_TARIFF_DELETION_MARK = LEGACY_DELETION_MARKS.find(
  (mark) => mark.table === "itens_planilha_setor" && mark.importer === "m03",
)!;

export type M03WorkDestination =
  | Exclude<M03Destination, "work">
  | "catalog"
  | "tariff"
  | "tariff-scope"
  | "charge"
  | "ledger";

/** F11b: o acervo decide a elegibilidade. Só a origem define o trabalho candidato. */
export function classifyM03WorkRow(
  row: Parameters<typeof classifyM03Row>[0] & {
    readonly sourceTable: M03SourceTable;
    readonly payload?: LegacyHistoricalRecordInput["payload"];
  },
): M03WorkDestination {
  const destination = classifyM03Row(row);
  if (destination === "hold" || destination === "removed-secret") return destination;
  if (row.sourceTable === M03_CATALOG_DELETION_MARK.table) {
    const mark = row.payload?.[M03_CATALOG_DELETION_MARK.column];
    return M03_CATALOG_DELETION_MARK.alive.some((alive) => mark === alive) ? "catalog" : "archive";
  }
  if (row.sourceTable === M03_TARIFF_DELETION_MARK.table && row.payload) {
    const mark = row.payload[M03_TARIFF_DELETION_MARK.column];
    return row.periodState !== "closed" && row.periodState !== "historical"
      && M03_TARIFF_DELETION_MARK.alive.some((alive) => mark === alive) ? "tariff" : "archive";
  }
  if (destination !== "work") return destination;

  switch (row.sourceTable) {
    case "auto_socorro_planilha":
    case "itens_planilha_setor":
      return "tariff";
    case "patios_planilha":
      return "tariff-scope";
    case "veiculos_adicional":
      return "charge";
    case "veiculos_itens":
      return "ledger";
    default:
      return "archive";
  }
}
