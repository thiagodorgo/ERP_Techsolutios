export const LEGACY_COLUMN_DESTINATIONS = [
  "historical_record",
  "record_map",
  "historical_attachment",
  "money_transport",
  "work_transport",
  "credential_removed",
  "historical_fallback",
  "structure_only",
] as const;

export type LegacyColumnDestination = (typeof LEGACY_COLUMN_DESTINATIONS)[number];

export type LegacyColumnInventoryRow = {
  readonly itemId: string;
  readonly description: string;
  readonly usage: string;
};

export type LegacyColumnPlan = LegacyColumnInventoryRow & {
  readonly table: string;
  readonly column: string;
  readonly destination: LegacyColumnDestination;
};

export function compileLegacyColumnPlan(rows: readonly LegacyColumnInventoryRow[]): readonly LegacyColumnPlan[] {
  if (rows.length !== 330) throw new Error(`legacy_column_count:${rows.length}`);
  const ids = new Set<string>();
  const plan = rows.map((row) => {
    if (ids.has(row.itemId)) throw new Error(`legacy_column_duplicate:${row.itemId}`);
    ids.add(row.itemId);
    const separator = row.itemId.indexOf(".");
    if (separator <= 0 || separator === row.itemId.length - 1) throw new Error(`legacy_column_invalid:${row.itemId}`);
    return Object.freeze({
      ...row,
      table: row.itemId.slice(0, separator),
      column: row.itemId.slice(separator + 1),
      destination: destinationFor(row),
    });
  });
  if (plan.filter((item) => item.destination === "structure_only").length !== 59) {
    throw new Error("legacy_structure_only_count");
  }
  return Object.freeze(plan);
}

function destinationFor(row: LegacyColumnInventoryRow): LegacyColumnDestination {
  if (row.usage === "sempre_vazia") return "structure_only";
  if (row.itemId === "duvidas.dv_obs" || row.itemId === "mensagens.ms_mensagem") return "work_transport";
  if (row.description === "correspondencia → LegacyRecordMap") return "record_map";
  if (row.description === "trabalho → HistoricalAttachment") return "historical_attachment";
  if (row.description === "trabalho → HistoricalRecord") return "money_transport";
  if (row.description === "credencial removida (cofre segregado)") return "credential_removed";
  if (row.description === "sem_destino → (sem destino)") return "historical_fallback";
  if (row.description === "historico → HistoricalRecord") return "historical_record";
  throw new Error(`legacy_column_destination_unknown:${row.itemId}`);
}
