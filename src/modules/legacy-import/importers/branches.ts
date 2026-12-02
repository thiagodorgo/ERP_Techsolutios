import type { BranchKind } from "../../branches/branch.types.js";

export type LegacySectorRow = Readonly<Record<string, unknown>> & {
  readonly st_id?: unknown;
  readonly st_descricao?: unknown;
  readonly st_empresa?: unknown;
  readonly st_apagado?: unknown;
};

export type LegacyUopRow = Readonly<Record<string, unknown>> & {
  readonly uop_id?: unknown;
  readonly uop_nome?: unknown;
  readonly uop_setor?: unknown;
  readonly uop_patio?: unknown;
  readonly uop_delegacia?: unknown;
  readonly uop_apagado?: unknown;
};

export type PlannedLegacyBranch = {
  readonly sourceTable: "setores" | "uop";
  readonly sourceKey: string;
  readonly name: string;
  readonly code: string;
  readonly kind: BranchKind;
  readonly status: "active" | "inactive";
  readonly parentSourceTable: "empresas" | "setores";
  readonly parentSourceKey: string;
  readonly yardSourceKey?: string;
  readonly authoritySourceKey?: string;
};

export type HeldLegacyBranch = {
  readonly sourceTable: "setores" | "uop";
  readonly sourceKey: string;
  readonly reason:
    | "missing_name"
    | "missing_company"
    | "missing_sector"
    | "missing_yard";
};

export type LegacyBranchPlan = {
  readonly branches: readonly PlannedLegacyBranch[];
  readonly held: readonly HeldLegacyBranch[];
};

export function planLegacyBranches(
  sectors: readonly LegacySectorRow[],
  uops: readonly LegacyUopRow[],
): LegacyBranchPlan {
  const branches: PlannedLegacyBranch[] = [];
  const held: HeldLegacyBranch[] = [];

  for (const row of sectors) {
    const sourceKey = requiredKey(row.st_id, "legacy_sector_source_key_missing");
    const name = text(row.st_descricao);
    const company = key(row.st_empresa);
    if (!name) {
      held.push({ sourceTable: "setores", sourceKey, reason: "missing_name" });
      continue;
    }
    if (!company || company === "0") {
      held.push({ sourceTable: "setores", sourceKey, reason: "missing_company" });
      continue;
    }
    branches.push({
      sourceTable: "setores",
      sourceKey,
      name,
      code: `SET-${sourceKey}`,
      kind: "SETOR",
      status: isDeleted(row.st_apagado) ? "inactive" : "active",
      parentSourceTable: "empresas",
      parentSourceKey: company,
    });
  }

  for (const row of uops) {
    const sourceKey = requiredKey(row.uop_id, "legacy_uop_source_key_missing");
    const name = text(row.uop_nome);
    const sector = key(row.uop_setor);
    const yard = key(row.uop_patio);
    if (!name) {
      held.push({ sourceTable: "uop", sourceKey, reason: "missing_name" });
      continue;
    }
    if (!sector || sector === "0") {
      held.push({ sourceTable: "uop", sourceKey, reason: "missing_sector" });
      continue;
    }
    if (!yard || yard === "0") {
      held.push({ sourceTable: "uop", sourceKey, reason: "missing_yard" });
      continue;
    }
    branches.push({
      sourceTable: "uop",
      sourceKey,
      name,
      code: `UOP-${sourceKey}`,
      kind: "UOP",
      status: isDeleted(row.uop_apagado) ? "inactive" : "active",
      parentSourceTable: "setores",
      parentSourceKey: sector,
      yardSourceKey: yard,
      authoritySourceKey: key(row.uop_delegacia),
    });
  }

  return { branches, held };
}

function requiredKey(value: unknown, reason: string): string {
  const normalized = key(value);
  if (!normalized) throw new Error(reason);
  return normalized;
}

function key(value: unknown): string | undefined {
  const normalized = value === null || value === undefined ? "" : String(value).trim();
  return normalized || undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

function isDeleted(value: unknown): boolean {
  return typeof value === "string" && value.trim().toUpperCase() === "S";
}
