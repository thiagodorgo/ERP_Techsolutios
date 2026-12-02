import type { LegacyImportBatch } from "@prisma/client";

import type { LegacyColumnPlan } from "./legacy-column-plan.js";
import type { LegacyImportBatchIdentity, LegacyImportCounters, LegacyImportRepository } from "./legacy-import.types.js";
import { transformLegacyRow, type LegacySourceRow } from "./legacy-row.transformer.js";

export type LegacyImportTableInput = {
  readonly name: string;
  readonly expectedRows: number;
  readonly keyColumns: readonly string[];
  readonly businessDateColumn?: string;
  readonly rows: readonly LegacySourceRow[];
};

export type RunLegacyImportInput = LegacyImportBatchIdentity & {
  readonly tenantId: string;
  readonly sourceSystem: string;
  readonly columns: readonly LegacyColumnPlan[];
  readonly tables: readonly LegacyImportTableInput[];
  readonly actorUserId?: string | null;
  readonly existingBatchId?: string;
  /** Versão aprovada do de-para empresa/filial → organização. */
  readonly sourceOrganizationMapVersion?: string;
};

export class LegacyImportBatchRunner {
  constructor(private readonly repository: LegacyImportRepository) {}

  async run(input: RunLegacyImportInput): Promise<LegacyImportBatch> {
    assertAuthorizedTenant(input.tenantId);
    let batch = input.existingBatchId
      ? await this.requireBatch(input.tenantId, input.existingBatchId)
      : await this.repository.createBatch(input.tenantId, input);
    const checkpoint = checkpointIndex(batch.checkpoint);
    let counters = countersFromBatch(batch);

    for (let tableIndex = checkpoint; tableIndex < input.tables.length; tableIndex += 1) {
      const table = input.tables[tableIndex]!;
      if (table.rows.length !== table.expectedRows) throw new Error(`legacy_table_count:${table.name}:${table.rows.length}:${table.expectedRows}`);
      if (hasTenantSourceColumn(table.rows) && !input.sourceOrganizationMapVersion) {
        throw new Error("legacy_import_decision_required:D-M14-05:empresa_organization_mapping");
      }
      const columns = input.columns.filter((column) => column.table === table.name);
      if (columns.length === 0) throw new Error(`legacy_table_plan_missing:${table.name}`);
      const transformed = table.rows.map((row) => transformLegacyRow({
        sourceSystem: input.sourceSystem,
        table: table.name,
        keyColumns: table.keyColumns,
        businessDateColumn: table.businessDateColumn,
        columns,
      }, row));
      counters = {
        rowsRead: counters.rowsRead + BigInt(table.rows.length),
        rowsWritten: counters.rowsWritten + BigInt(transformed.length),
        rowsHeld: counters.rowsHeld,
        rowsSkippedStructureOnly: counters.rowsSkippedStructureOnly,
      };
      const committed = await this.repository.commitTable(input.tenantId, {
        ...input,
        batchId: batch.id,
        table: table.name,
        nextTableIndex: tableIndex + 1,
        records: transformed.map((item) => item.record),
        counters,
      });
      batch = committed.batch;
    }

    await this.projectDepartmentTeams(input, batch.id);

    return this.repository.resumeBatch(input.tenantId, batch.id, {
      ...input,
      checkpoint: { nextTableIndex: input.tables.length, complete: true },
      counters,
      state: "done",
      finishedAt: new Date(),
    });
  }

  private async projectDepartmentTeams(input: RunLegacyImportInput, importBatchId: string): Promise<void> {
    if (!this.repository.projectDepartmentTeams) return;
    const departments = input.tables.find((table) => table.name.toLowerCase() === "departamentos");
    if (!departments) return;
    const users = input.tables.find((table) => table.name.toLowerCase() === "usuarios");

    await this.repository.projectDepartmentTeams(input.tenantId, {
      sourceSystem: input.sourceSystem,
      importBatchId,
      actorUserId: input.actorUserId,
      departmentRows: departments.rows,
      userRows: users?.rows ?? [],
    });
  }

  private async requireBatch(tenantId: string, batchId: string): Promise<LegacyImportBatch> {
    const batch = await this.repository.findBatch(tenantId, batchId);
    if (!batch) throw new Error("legacy_import_batch_not_found");
    return batch;
  }
}

function checkpointIndex(value: unknown): number {
  if (typeof value !== "object" || value === null || !("nextTableIndex" in value)) return 0;
  const next = (value as { nextTableIndex?: unknown }).nextTableIndex;
  return Number.isInteger(next) && Number(next) >= 0 ? Number(next) : 0;
}

function countersFromBatch(batch: LegacyImportBatch): LegacyImportCounters {
  return {
    rowsRead: batch.rows_read,
    rowsWritten: batch.rows_written,
    rowsHeld: batch.rows_held,
    rowsSkippedStructureOnly: batch.rows_skipped_structure_only,
  };
}

function assertAuthorizedTenant(tenantId: string): void {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(tenantId)) {
    throw new Error("legacy_tenant_context_required");
  }
}

function hasTenantSourceColumn(rows: readonly LegacySourceRow[]): boolean {
  return rows.some((row) => Object.keys(row).some((column) => /(?:^|_)empresa$|(?:^|_)matriz$/.test(column)));
}
