// B-LEG-M08-08 F1 — inventário puro das 19 tabelas de pessoas do sistema antigo.
// A projeção viva pertence à F2; esta fatia fixa o censo e o destino de cada coluna.
import type { LegacyColumnInventoryRow, LegacyColumnPlan } from "../legacy-column-plan.js";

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
