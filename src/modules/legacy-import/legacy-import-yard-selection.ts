import { normalizeLegacySourceKey } from "./dictionaries/dictionary.js";
import { M03_KEY_COLUMNS, M03_YARD_CARRIERS } from "./importers/m03.js";
import type { LegacySourceRow } from "./legacy-row.transformer.js";

type LegacyYardSelectionTable = {
  readonly name: string;
  readonly rows: readonly LegacySourceRow[];
};

type YardRelation = { readonly kind: "yard" | "vehicle"; readonly column: string };

/**
 * Projeta as linhas que podem seguir para a preparação do lote, preservando
 * a ordem e os dados de origem. A identidade e o manifesto ficam com o leitor.
 */
export function selectLegacyImportYardTables<Table extends LegacyYardSelectionTable>(input: {
  readonly targetYardLegacyId: string | number | bigint;
  readonly tables: readonly Table[];
  /** Referência completa do mesmo snapshot e organização, se veiculos não estiver entre as tabelas pedidas. */
  readonly vehicleReferenceRows?: readonly LegacySourceRow[];
}): readonly (Omit<Table, "rows"> & { readonly rows: readonly LegacySourceRow[] })[] {
  const target = positiveLegacyId(input.targetYardLegacyId);
  if (target === null) throw new Error("legacy_import_yard_target_invalid");

  const names = new Set<string>();
  const plan = input.tables.map((table) => {
    const relation = legacyImportYardRelation(table.name);
    if (!relation) throw new Error(`legacy_import_yard_table_unsupported:${table.name}`);
    if (names.has(table.name)) throw new Error(`legacy_import_yard_table_duplicate:${table.name}`);
    names.add(table.name);
    return { table, relation };
  });

  const vehicles = input.tables.find((table) => table.name === "veiculos");
  const needsVehicleReference = plan.some(({ relation }) => relation.kind === "vehicle");
  const vehicleRows = vehicles?.rows ?? (needsVehicleReference ? input.vehicleReferenceRows : undefined);
  if (needsVehicleReference && vehicleRows === undefined) {
    throw new Error("legacy_import_yard_reference_required:veiculos");
  }
  const vehicleYards = indexYards(vehicleRows ?? [], "veiculos", M03_KEY_COLUMNS.veiculos, M03_YARD_CARRIERS.veiculos.column);

  return plan.map(({ table, relation }) => {
    if (table.name === "patios") indexYards(table.rows, "patios", "pa_id", "pa_id");

    const rows = table.rows.filter((row) => {
      const key = positiveLegacyId(row[relation.column]);
      if (key === null) return false;
      const yard = relation.kind === "yard" ? key : vehicleYards.get(key);
      return yard === target;
    });
    return { ...table, rows };
  });
}

export function legacyImportYardRelation(table: string): YardRelation | undefined {
  if (table === "patios") return { kind: "yard", column: "pa_id" };
  // Setor e 0 (todos) dependem da resolução de escopo de F10d.
  if (table === "usuarios") return { kind: "yard", column: "us_patio" };

  if (Object.hasOwn(M03_YARD_CARRIERS, table)) {
    const relation = M03_YARD_CARRIERS[table as keyof typeof M03_YARD_CARRIERS];
    if (relation.kind !== "organization") return relation;
  }
  return undefined;
}

function indexYards(
  rows: readonly LegacySourceRow[],
  table: string,
  keyColumn: string,
  yardColumn: string,
): ReadonlyMap<string, string | null> {
  const yards = new Map<string, string | null>();
  for (const row of rows) {
    const key = positiveLegacyId(row[keyColumn]);
    if (key === null) continue;
    if (yards.has(key)) throw new Error(`legacy_import_yard_key_ambiguous:${table}`);
    yards.set(key, positiveLegacyId(row[yardColumn]));
  }
  return yards;
}

export function positiveLegacyId(value: unknown): string | null {
  if (typeof value === "number" && !Number.isSafeInteger(value)) return null;
  if (typeof value !== "number" && typeof value !== "bigint" && typeof value !== "string") return null;
  const key = normalizeLegacySourceKey(String(value));
  return /^[1-9][0-9]*$/.test(key) ? key : null;
}
