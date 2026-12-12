// B-LEG-M05-05 F1 — classifica remunerações antigas sem criar regra nem movimentar dinheiro.
// Percentuais são texto decimal exato; os splits antigos são apenas histórico.

import type { LegacyColumnPlan, LegacyColumnInventoryRow } from "../legacy-column-plan.js";

export const LEGACY_M05_TABLES = ["patios", "patio_split", "itens_planilha_setor_split", "pessoas"] as const;
export type LegacyM05Table = (typeof LEGACY_M05_TABLES)[number];
export const LEGACY_M05_KEY_COLUMNS: Readonly<Record<LegacyM05Table, string>> = {
  patios: "pa_id", patio_split: "ps_id", itens_planilha_setor_split: "ips_id", pessoas: "pe_id",
};

const REDACTED = new Set([
  "patios.pa_url_cameras", "patios.pa_s2p_token", "patios.pa_s2p_secretkey",
  "patios.pa_s2p_tokensandbox", "patios.pa_s2p_secretkeysandbox",
]);
const COUNTS: Readonly<Record<LegacyM05Table, number>> = {
  patios: 40, patio_split: 9, itens_planilha_setor_split: 9, pessoas: 40,
};

export function compileLegacyM05ColumnPlan(rows: readonly LegacyColumnInventoryRow[]): readonly LegacyColumnPlan[] {
  if (rows.length !== 98) throw new Error(`legacy_m05_column_count:${rows.length}`);
  const seen = new Set<string>();
  const counts = new Map<string, number>();
  const plan = rows.map((row) => {
    const dot = row.itemId.indexOf(".");
    const table = row.itemId.slice(0, dot);
    const column = row.itemId.slice(dot + 1);
    if (dot < 1 || !LEGACY_M05_TABLES.includes(table as LegacyM05Table) || !column || seen.has(row.itemId)) {
      throw new Error(`legacy_m05_column_invalid:${row.itemId}`);
    }
    seen.add(row.itemId);
    counts.set(table, (counts.get(table) ?? 0) + 1);
    return Object.freeze({ ...row, table, column, destination: REDACTED.has(row.itemId) ? "credential_removed" as const : "historical_record" as const });
  });
  for (const table of LEGACY_M05_TABLES) {
    if (counts.get(table) !== COUNTS[table]) throw new Error(`legacy_m05_table_column_count:${table}`);
    if (!seen.has(`${table}.${LEGACY_M05_KEY_COLUMNS[table]}`)) throw new Error(`legacy_m05_key_missing:${table}`);
  }
  return Object.freeze(plan);
}

/** 0, vazio e inválido não são regra ativa nem rascunho; o 01 decide a aptidão da conta na F2. */
export function legacyM05Percent(value: unknown): { readonly kind: "empty" | "zero" | "invalid" | "valid"; readonly scaled: bigint | null } {
  if (value === null || value === undefined || String(value).trim() === "") return { kind: "empty", scaled: null };
  if (typeof value !== "string" && typeof value !== "number") return { kind: "invalid", scaled: null };
  const normalized = String(value).trim().replace(",", ".");
  const match = /^(\d{1,3})(?:\.(\d{1,6}))?$/.exec(normalized);
  if (!match) return { kind: "invalid", scaled: null };
  const scaled = BigInt(match[1]!) * 1_000_000n + BigInt((match[2] ?? "").padEnd(6, "0"));
  if (scaled > 100_000_000n) return { kind: "invalid", scaled: null };
  return { kind: scaled === 0n ? "zero" : "valid", scaled };
}
