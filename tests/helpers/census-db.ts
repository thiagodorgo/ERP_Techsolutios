import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

export type TenantModel = {
  model: string;
  table: string;
  tenantRequired: boolean;
};

export type RlsCatalogRow = {
  table: string;
  tenant_required: boolean;
  enabled: boolean;
  forced: boolean;
};

export type RlsCensus = {
  missing: string[];
  unprotected: Array<{ table: string; enabled: boolean; forced: boolean }>;
  unknownTenantRequired: string[];
  unknownForceWithoutRequired: string[];
  unknownExceptions: string[];
};

export type DmlGrantRow = { relation: string; privilege: string; granted: boolean };
export type ForbiddenGrantRow = { table_schema: string; table_name: string; privilege_type: string; is_grantable: string };

export function createCensusPrismaClient(connectionString: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}

export function missingDmlPrivileges(rows: readonly DmlGrantRow[]): string[] {
  return rows
    .filter(({ granted }) => !granted)
    .map(({ relation, privilege }) => `${relation}/${privilege}`)
    .sort();
}

export function forbiddenRuntimeGrants(rows: readonly ForbiddenGrantRow[]): string[] {
  return rows
    .filter(({ table_schema, privilege_type, is_grantable }) =>
      table_schema !== "public" || privilege_type === "TRUNCATE" || is_grantable === "YES",
    )
    .map(({ table_schema, table_name, privilege_type, is_grantable }) =>
      `${table_schema}.${table_name}/${privilege_type}/grantable=${is_grantable}`,
    )
    .sort();
}

export function evaluateRlsCensus(
  models: readonly TenantModel[],
  rows: readonly RlsCatalogRow[],
  exceptionNames: ReadonlySet<string>,
  sqlOnlyNames: ReadonlySet<string>,
): RlsCensus {
  const required = models.filter(({ tenantRequired }) => tenantRequired);
  const requiredNames = new Set(required.map(({ table }) => table));
  const modelNames = new Set(models.map(({ table }) => table));
  const byTable = new Map(rows.map((row) => [row.table, row]));
  return {
    missing: required.filter(({ table }) => !byTable.has(table)).map(({ table }) => table).sort(),
    unprotected: required
      .filter(({ table }) => !exceptionNames.has(table))
      .filter(({ table }) => !byTable.get(table)?.enabled || !byTable.get(table)?.forced)
      .map(({ table }) => ({
        table,
        enabled: byTable.get(table)?.enabled ?? false,
        forced: byTable.get(table)?.forced ?? false,
      }))
      .sort((left, right) => left.table.localeCompare(right.table)),
    unknownTenantRequired: rows
      .filter(({ tenant_required }) => tenant_required)
      .map(({ table }) => table)
      .filter((table) => !requiredNames.has(table) && !sqlOnlyNames.has(table))
      .sort(),
    unknownForceWithoutRequired: rows
      .filter(({ forced, tenant_required }) => forced && !tenant_required)
      .map(({ table }) => table)
      .filter((table) => !sqlOnlyNames.has(table))
      .sort(),
    unknownExceptions: [...exceptionNames].filter((table) => !modelNames.has(table)).sort(),
  };
}

export function tenantModels(schemaFile: string): TenantModel[] {
  const schema = readFileSync(schemaFile, "utf8");
  const result: TenantModel[] = [];
  for (const match of schema.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    const model = match[1]!;
    const body = match[2]!;
    const tenant = body.match(/^\s*tenant_id\s+\w+(\?)?(?:\s|$)/m);
    if (!tenant) continue;
    const mapped = body.match(/@@map\("((?:[^"\\]|\\.)+)"\)/);
    result.push({ model, table: mapped ? JSON.parse(`"${mapped[1]}"`) : model, tenantRequired: !tenant[1] });
  }
  return result.sort((a, b) => a.table.localeCompare(b.table));
}

export function readRegistry(directory: string, key: "exceptions" | "tables"): any[] {
  return readdirSync(directory)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .flatMap((name) => JSON.parse(readFileSync(path.join(directory, name), "utf8"))[key] ?? []);
}
