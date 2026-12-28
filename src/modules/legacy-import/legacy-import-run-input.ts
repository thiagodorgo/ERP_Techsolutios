import { CoreSaasError } from "../core-saas/types/core-saas.types.js";
import { positiveLegacyId } from "./legacy-import-yard-selection.js";

export type LegacyImportRunInput = {
  readonly targetYardLegacyId: string;
  readonly dryRun: boolean;
  readonly tables?: readonly string[];
};

const bodyFields = new Set(["targetYardLegacyId", "dryRun", "tables"]);

export function parseLegacyImportRunInput(body: unknown): LegacyImportRunInput {
  if (typeof body !== "object" || body === null || Array.isArray(body) ||
      Object.keys(body).some((field) => !bodyFields.has(field))) {
    throw invalidInput("legacy_import_run_body_invalid");
  }

  const { targetYardLegacyId, dryRun, tables } = body as Record<string, unknown>;
  const yard = positiveLegacyId(targetYardLegacyId);
  if (yard === null) throw invalidInput("legacy_import_yard_target_invalid");
  if (typeof dryRun !== "boolean") throw invalidInput("legacy_import_dry_run_invalid");

  if (tables === undefined) return { targetYardLegacyId: yard, dryRun };
  if (!Array.isArray(tables) ||
      tables.some((name) => typeof name !== "string" || name.length === 0 || name.trim() !== name) ||
      new Set(tables).size !== tables.length) {
    throw invalidInput("legacy_import_tables_invalid");
  }
  return { targetYardLegacyId: yard, dryRun, tables: [...tables] };
}

function invalidInput(reason: string): CoreSaasError {
  return new CoreSaasError(400, "BAD_REQUEST", reason, "Entrada inválida para a carga por pátio.");
}
