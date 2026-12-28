import { createHash } from "node:crypto";
import type { LegacyImportBatch } from "@prisma/client";

import type { LegacyImportTableInput, RunLegacyImportInput } from "./import-batch.runner.js";
import type { LegacyImportRunInput } from "./legacy-import-run-input.js";
import type { LegacyImportBatchIdentity, LegacyImportYardSelectionCheckpoint } from "./legacy-import.types.js";
import {
  legacyImportYardRelation,
  positiveLegacyId,
  selectLegacyImportYardTables,
} from "./legacy-import-yard-selection.js";

export type LegacyImportYardSnapshot = LegacyImportBatchIdentity &
  Pick<RunLegacyImportInput, "tables" | "manifest">;

export function prepareLegacyImportYardWork(
  snapshot: RunLegacyImportInput,
  targetYardLegacyId: string,
  requestedTables: readonly string[] | undefined,
  existing: LegacyImportBatch | null,
): { readonly input: RunLegacyImportInput; readonly checkpoint: LegacyImportYardSelectionCheckpoint } {
  const organizationMap = snapshot.sourceOrganizationMap;
  const entries = Object.keys(organizationMap ?? {}).sort().map((key) => [key, organizationMap![key]]);
  const organizationMapDigest = createHash("sha256").update(JSON.stringify(entries)).digest("hex");
  const saved = existing ? readYardSelection(existing.checkpoint) : null;
  if (saved) {
    if (saved.sourceSystem !== snapshot.sourceSystem) {
      throw new Error("legacy_import_checkpoint_identity_mismatch:source_system");
    }
    if (saved.organizationMapDigest !== organizationMapDigest) {
      throw new Error("legacy_import_checkpoint_identity_mismatch:source_organization_map");
    }
    if (requestedTables !== undefined && JSON.stringify(requestedTables) !== JSON.stringify(saved.tables)) {
      throw new Error("legacy_import_checkpoint_identity_mismatch:tables");
    }
  }

  const { snapshot: approved, tables } = projectLegacyImportYardInput(snapshot, {
    targetYardLegacyId,
    dryRun: false,
    tables: saved?.tables ?? requestedTables,
  });
  const tableNames = tables.map((table) => table.name);
  const selectedNames = new Set(tableNames);
  const columns = approved.columns.filter((column) => selectedNames.has(column.table));
  const plannedNames = new Set(columns.map((column) => column.table));
  for (const name of tableNames) {
    if (!plannedNames.has(name)) throw new Error(`legacy_table_plan_missing:${name}`);
  }

  // Os canais auxiliares da carga integral não fazem parte da seleção aprovada.
  // Um projetor por pátio deve receber suas linhas desta lista de trabalho.
  return {
    input: {
      tenantId: approved.tenantId,
      sourceSystem: approved.sourceSystem,
      sourceSnapshot: approved.sourceSnapshot,
      extractorVersion: approved.extractorVersion,
      transformerVersion: approved.transformerVersion,
      dictionaryVersion: approved.dictionaryVersion,
      scope: approved.scope,
      sourceOrganizationMapVersion: approved.sourceOrganizationMapVersion,
      sourceOrganizationMap: approved.sourceOrganizationMap,
      actorUserId: approved.actorUserId,
      existingBatchId: approved.existingBatchId,
      targetYardLegacyId,
      manifest: approved.manifest,
      columns,
      tables,
    },
    checkpoint: { sourceSystem: approved.sourceSystem, organizationMapDigest, tables: tableNames },
  };
}

function readYardSelection(checkpoint: LegacyImportBatch["checkpoint"]): LegacyImportYardSelectionCheckpoint {
  const value = checkpoint && typeof checkpoint === "object" && !Array.isArray(checkpoint)
    ? checkpoint.yardSelection
    : undefined;
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      typeof value.sourceSystem !== "string" || typeof value.organizationMapDigest !== "string" ||
      !Array.isArray(value.tables) || !value.tables.every((name): name is string => typeof name === "string")) {
    throw new Error("legacy_import_checkpoint_identity_mismatch:tables");
  }
  return { sourceSystem: value.sourceSystem, organizationMapDigest: value.organizationMapDigest, tables: value.tables };
}

/** Conserva a identidade e o manifesto aprovados junto com a projeção de trabalho. */
export function projectLegacyImportYardInput<Snapshot extends LegacyImportYardSnapshot>(
  snapshot: Snapshot,
  input: LegacyImportRunInput,
): {
  readonly snapshot: Snapshot;
  readonly targetYardLegacyId: string;
  readonly dryRun: boolean;
  readonly tables: readonly LegacyImportTableInput[];
} {
  const tablesByName = indexApprovedSnapshotTables(snapshot);
  const { targetYardLegacyId, dryRun } = input;
  const matchingYards = tablesByName.get("patios")?.rows.filter((row) =>
    positiveLegacyId(row.pa_id) === targetYardLegacyId);
  if (!matchingYards?.length) throw new Error("legacy_import_yard_target_not_found");
  if (matchingYards.length > 1) throw new Error("legacy_import_yard_key_ambiguous:patios");

  const selectedTables = input.tables === undefined
    ? snapshot.tables.filter((table) => legacyImportYardRelation(table.name))
    : input.tables.map((name) => {
        const table = tablesByName.get(name);
        if (!table) throw new Error(`legacy_import_yard_table_not_found:${name}`);
        return table;
      });

  const vehicleReferenceRows = tablesByName.get("veiculos")?.rows;
  const tables = selectLegacyImportYardTables({
    targetYardLegacyId,
    tables: selectedTables,
    ...(vehicleReferenceRows === undefined ? {} : { vehicleReferenceRows }),
  });
  return { snapshot, targetYardLegacyId, dryRun, tables };
}

function indexApprovedSnapshotTables(
  { tables, manifest }: LegacyImportYardSnapshot,
): ReadonlyMap<string, LegacyImportTableInput> {
  const tablesByName = new Map<string, LegacyImportTableInput>();
  for (const table of tables) {
    if (tablesByName.has(table.name)) throw new Error(`legacy_manifest_table_duplicate:${table.name}`);
    tablesByName.set(table.name, table);
  }

  const missing = [...tablesByName.keys()].filter((name) => !Object.hasOwn(manifest, name)).sort();
  const extra = Object.keys(manifest).filter((name) => !tablesByName.has(name)).sort();
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(`legacy_manifest_counts:missing=${missing.join(",")}:extra=${extra.join(",")}`);
  }

  for (const table of tables) {
    const expected = manifest[table.name];
    if (!Number.isSafeInteger(expected) || expected < 0) {
      throw new Error(`legacy_manifest_rows_invalid:${table.name}`);
    }
    if (table.rows.length !== expected) {
      throw new Error(`legacy_table_count:${table.name}:${table.rows.length}:${expected}`);
    }
  }

  return tablesByName;
}
