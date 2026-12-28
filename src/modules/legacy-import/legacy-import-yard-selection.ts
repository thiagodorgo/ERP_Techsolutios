import { normalizeLegacySourceKey } from "./dictionaries/dictionary.js";
import { M03_KEY_COLUMNS, M03_YARD_CARRIERS } from "./importers/m03.js";
import type { LegacySourceRow } from "./legacy-row.transformer.js";

type LegacyYardSelectionTable = {
  readonly name: string;
  readonly rows: readonly LegacySourceRow[];
};

type YardRelation = { readonly kind: "yard" | "vehicle"; readonly column: string };

type LegacyId = string | number | bigint;

export type LegacyUserYardScopeEvidence = {
  readonly mappedYardLegacyIds: readonly LegacyId[];
  /** Chaves legadas normalizadas, com vínculos comprovados no snapshot da organização. */
  readonly yardLegacyIdsBySector: ReadonlyMap<string, readonly LegacyId[]>;
  /** Chaves legadas normalizadas, com decisões explícitas e autorizadas pela empresa. */
  readonly chosenYardLegacyIdsByUser: ReadonlyMap<string, readonly LegacyId[]>;
};

type UserYardConflict = "direct_yard_outside_mapping_conflicts_with_sector";

type UserYardResolution = {
  readonly yardLegacyIds: readonly string[];
  readonly conflict?: UserYardConflict;
};

type PendingUserYardScope = {
  readonly row: LegacySourceRow;
  readonly status: "scope_pending";
  readonly operationalScopeResolved: false;
  readonly reason?: UserYardConflict;
};

type LegacyUserYardScope = {
  readonly selected: ReadonlyMap<string, {
    readonly yardLegacyIds: readonly string[];
    readonly operationalScopeResolved: true;
  }>;
  /** Fila da organização, indexada pela origem para reaproveitar a pendência entre recortes. */
  readonly pending: ReadonlyMap<string, PendingUserYardScope>;
  /** Referências legadas fora do recorte, sem conceder alcance operacional. */
  readonly otherYard: ReadonlyMap<string, { readonly yardLegacyIds: readonly string[] }>;
};

/**
 * Projeta as linhas que podem seguir para a preparação do lote, preservando
 * a ordem e os dados de origem. A identidade e o manifesto ficam com o leitor.
 */
export function selectLegacyImportYardTables<Table extends LegacyYardSelectionTable>(input: {
  readonly targetYardLegacyId: LegacyId;
  readonly tables: readonly Table[];
  /** Referência completa do mesmo snapshot e organização, se veiculos não estiver entre as tabelas pedidas. */
  readonly vehicleReferenceRows?: readonly LegacySourceRow[];
  /** Evidência da mesma organização e snapshot das linhas de usuarios, validada pelo chamador. */
  readonly userYardScope?: LegacyUserYardScopeEvidence;
}): readonly (Omit<Table, "rows"> & {
  readonly rows: readonly LegacySourceRow[];
  readonly userYardScope?: LegacyUserYardScope;
})[] {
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
    if (table.name === "usuarios" && input.userYardScope) {
      return { ...table, ...selectUserRows(table.rows, target, input.userYardScope) };
    }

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
  if (table === "usuarios") return { kind: "yard", column: "us_patio" };

  if (Object.hasOwn(M03_YARD_CARRIERS, table)) {
    const relation = M03_YARD_CARRIERS[table as keyof typeof M03_YARD_CARRIERS];
    if (relation.kind !== "organization") return relation;
  }
  return undefined;
}

function selectUserRows(sourceRows: readonly LegacySourceRow[], target: string, evidence: LegacyUserYardScopeEvidence) {
  const mappedYards = new Set(evidence.mappedYardLegacyIds.map(positiveLegacyId));
  const rows: LegacySourceRow[] = [];
  const selected = new Map<string, { yardLegacyIds: readonly string[]; operationalScopeResolved: true }>();
  const pending = new Map<string, PendingUserYardScope>();
  const otherYard = new Map<string, { yardLegacyIds: readonly string[] }>();
  const userYardScope: LegacyUserYardScope = { selected, pending, otherYard };
  if (!mappedYards.has(target)) return { rows, userYardScope };

  const seen = new Set<string>();
  for (const row of sourceRows) {
    const sourceKey = positiveLegacyId(row.us_id);
    if (sourceKey === null) throw new Error("legacy_import_yard_key_invalid:usuarios");
    if (seen.has(sourceKey)) throw new Error("legacy_import_yard_key_ambiguous:usuarios");
    seen.add(sourceKey);

    const resolution = resolveUserYards(row, sourceKey, mappedYards, evidence);
    if (resolution === null) {
      pending.set(sourceKey, { row, status: "scope_pending", operationalScopeResolved: false });
      continue;
    }
    const { yardLegacyIds, conflict } = resolution;
    if (!yardLegacyIds.includes(target)) {
      otherYard.set(sourceKey, { yardLegacyIds });
    } else if (conflict) {
      pending.set(sourceKey, { row, status: "scope_pending", operationalScopeResolved: false, reason: conflict });
    } else {
      selected.set(sourceKey, { yardLegacyIds, operationalScopeResolved: true });
      rows.push(row);
    }
  }
  return { rows, userYardScope };
}

function resolveUserYards(
  row: LegacySourceRow,
  sourceKey: string,
  mappedYards: ReadonlySet<string | null>,
  evidence: LegacyUserYardScopeEvidence,
): UserYardResolution | null {
  const direct = userScopeReference(row.us_patio);
  const sector = userScopeReference(row.us_setor);
  const sectorYards = sector && sector !== "0"
    ? new Set((evidence.yardLegacyIdsBySector.get(sector) ?? []).map(positiveLegacyId).filter(
      (yard): yard is string => yard !== null && mappedYards.has(yard),
    ))
    : undefined;

  if (direct && direct !== "0" && !mappedYards.has(direct)) {
    return sectorYards?.size
      ? { yardLegacyIds: [...sectorYards], conflict: "direct_yard_outside_mapping_conflicts_with_sector" }
      : { yardLegacyIds: [direct] };
  }
  if (direct === null || sector === null) return null;

  if (direct && direct !== "0") {
    return sectorYards && !sectorYards.has(direct) ? null : { yardLegacyIds: [direct] };
  }
  if (direct === "0" || sector === "0") {
    const chosen = (evidence.chosenYardLegacyIdsByUser.get(sourceKey) ?? []).map(positiveLegacyId);
    const valid = chosen.filter((yard): yard is string =>
      yard !== null && mappedYards.has(yard) && (!sectorYards || sectorYards.has(yard)),
    );
    return valid.length > 0 && valid.length === chosen.length ? { yardLegacyIds: [...new Set(valid)] } : null;
  }
  return sectorYards?.size ? { yardLegacyIds: [...sectorYards] } : null;
}

function userScopeReference(value: unknown): string | null | undefined {
  if (value == null || (typeof value === "string" && !value.trim())) return undefined;
  return nonNegativeLegacyId(value);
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
  const key = nonNegativeLegacyId(value);
  return key === "0" ? null : key;
}

function nonNegativeLegacyId(value: unknown): string | null {
  if (typeof value === "number" && !Number.isSafeInteger(value)) return null;
  if (typeof value !== "number" && typeof value !== "bigint" && typeof value !== "string") return null;
  const key = normalizeLegacySourceKey(String(value));
  return /^(?:0|[1-9][0-9]*)$/.test(key) ? key : null;
}
