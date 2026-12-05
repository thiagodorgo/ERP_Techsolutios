import type { LegacyImportBatch } from "@prisma/client";

import type { LegacyColumnPlan } from "./legacy-column-plan.js";
import { reconcileLegacyImportCounters } from "./legacy-import-issues.service.js";
import type { LegacyImportBatchIdentity, LegacyImportCounters, LegacyImportRepository } from "./legacy-import.types.js";
import { transformLegacyRow, type LegacySourceRow } from "./legacy-row.transformer.js";

export type LegacyImportTableInput = {
  readonly name: string;
  readonly keyColumns: readonly string[];
  readonly businessDateColumn?: string;
  readonly cleanup?: {
    readonly testStatusColumn?: string;
    readonly testStatusValues?: readonly string[];
    readonly exitDateColumn?: string;
    readonly stateColumn?: string;
    readonly openStates?: readonly string[];
    readonly closedStates?: readonly string[];
    readonly ambiguousStates?: readonly string[];
  };
  readonly rows: readonly LegacySourceRow[];
};

export type RunLegacyImportInput = LegacyImportBatchIdentity & {
  readonly tenantId: string;
  readonly sourceSystem: string;
  readonly columns: readonly LegacyColumnPlan[];
  readonly tables: readonly LegacyImportTableInput[];
  /** Manifesto aprovado do bloco 01: nome da tabela → contagem de linhas esperada. */
  readonly manifest: Readonly<Record<string, number>>;
  readonly actorUserId?: string | null;
  readonly existingBatchId?: string;
  /** Versão aprovada do de-para empresa antiga → filial (D-M02-7). */
  readonly sourceOrganizationMapVersion?: string;
  /** De-para aprovado: código da empresa antiga → id da filial dentro da organização. */
  readonly sourceOrganizationMap?: Readonly<Record<string, string>>;
  /** Linhas do projector M12-09; ficam fora do manifesto fechado do acervo M14. */
  readonly departmentProjection?: {
    readonly departmentRows: readonly LegacySourceRow[];
    readonly userRows: readonly LegacySourceRow[];
  };
  /** Linhas do projector M12-04; a carga real só roda na virada. */
  readonly branchProjection?: {
    readonly sectorRows: readonly LegacySourceRow[];
    readonly uopRows: readonly LegacySourceRow[];
  };
  /** B-LEG-M09-01 — fundação de remoção e prestadores; a carga real só roda na virada. */
  readonly m09Projection?: Omit<
    import("./legacy-import.types.js").ProjectLegacyM09FoundationInput,
    "sourceSystem" | "importBatchId" | "actorUserId" | "sourceOrganizationMap"
  >;
  /** B-LEG-M02-15a — projetor de vistorias históricas: rows das 6 tabelas de vistoria + template aprovado. */
  readonly m02Projection?: {
    readonly inspectionRows: readonly LegacySourceRow[];
    readonly yardTemplateId: string;
    readonly yardTemplateVersion: number;
  };
};

export class LegacyImportBatchRunner {
  constructor(private readonly repository: LegacyImportRepository) {}

  async run(input: RunLegacyImportInput): Promise<LegacyImportBatch> {
    assertAuthorizedTenant(input.tenantId);
    assertManifest(input.columns, input.tables, input.manifest);
    await this.assertBranchesBelongToTenant(input);
    let batch = input.existingBatchId
      ? await this.requireBatch(input.tenantId, input.existingBatchId)
      : await this.repository.createBatch(input.tenantId, input);
    if (input.existingBatchId && batch.source_organization_map_version !== (input.sourceOrganizationMapVersion ?? null)) {
      throw new Error("legacy_import_checkpoint_identity_mismatch:source_organization_map_version");
    }
    const checkpoint = checkpointIndex(batch.checkpoint);
    let counters = countersFromBatch(batch);

    for (let tableIndex = checkpoint; tableIndex < input.tables.length; tableIndex += 1) {
      const table = input.tables[tableIndex]!;
      requireOrganizationMap(input, table);
      const columns = input.columns.filter((column) => column.table === table.name);
      if (columns.length === 0) throw new Error(`legacy_table_plan_missing:${table.name}`);
      const map = input.sourceOrganizationMap ?? {};
      const transformed = table.rows.map((row) => {
        const item = transformLegacyRow({
          sourceSystem: input.sourceSystem,
          table: table.name,
          keyColumns: table.keyColumns,
          businessDateColumn: table.businessDateColumn,
          cleanup: table.cleanup,
          columns,
        }, row);
        return { ...item, record: { ...item.record, branchId: resolveBranchId(row, map) } };
      });
      // Partição exata (B-LEG-M14-06 aceite 6: lidas = escritas + em espera + structure_only).
      // Pendência informativa preserva a linha nos totais; review/bloqueante conta em `rows_held`.
      const held = BigInt(transformed.filter((item) => item.issues.some((issue) => issue.severity !== "info")).length);
      counters = {
        rowsRead: counters.rowsRead + BigInt(table.rows.length),
        rowsWritten: counters.rowsWritten + BigInt(transformed.length) - held,
        rowsHeld: counters.rowsHeld + held,
        rowsSkippedStructureOnly: counters.rowsSkippedStructureOnly,
      };
      const committed = await this.repository.commitTable(input.tenantId, {
        ...input,
        batchId: batch.id,
        table: table.name,
        nextTableIndex: tableIndex + 1,
        records: transformed.map((item) => item.record),
        issues: transformed.flatMap((item) => item.issues),
        counters,
      });
      batch = committed.batch;
    }

    await this.projectDepartmentTeams(input, batch.id);
    await this.projectBranches(input, batch.id);
    await this.projectM09Foundation(input, batch.id);

    await this.projectM02Inspections(input, batch.id);

    reconcileLegacyImportCounters(counters);
    if (await this.repository.countOpenBlockingIssues(input.tenantId, batch.id)) {
      throw new Error("legacy_import_blocking_issues_open");
    }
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
    if (!input.departmentProjection) return;

    await this.repository.projectDepartmentTeams(input.tenantId, {
      sourceSystem: input.sourceSystem,
      importBatchId,
      actorUserId: input.actorUserId,
      departmentRows: input.departmentProjection.departmentRows,
      userRows: input.departmentProjection.userRows,
    });
  }

  private async projectBranches(input: RunLegacyImportInput, importBatchId: string): Promise<void> {
    if (!this.repository.projectBranches) return;
    if (!input.branchProjection) return;
    await this.repository.projectBranches(input.tenantId, {
      sourceSystem: input.sourceSystem,
      importBatchId,
      actorUserId: input.actorUserId,
      sectorRows: input.branchProjection.sectorRows,
      uopRows: input.branchProjection.uopRows,
    });
  }

  private async projectM09Foundation(input: RunLegacyImportInput, importBatchId: string): Promise<void> {
    if (!this.repository.projectM09Foundation) return;
    if (!input.m09Projection) return;
    await this.repository.projectM09Foundation(input.tenantId, {
      ...input.m09Projection,
      sourceSystem: input.sourceSystem,
      importBatchId,
      actorUserId: input.actorUserId,
      sourceOrganizationMap: input.sourceOrganizationMap,
    });
  }

  private async projectM02Inspections(input: RunLegacyImportInput, importBatchId: string): Promise<void> {
    if (!this.repository.projectM02Inspections) return;
    if (!input.m02Projection) return;
    await this.repository.projectM02Inspections(input.tenantId, {
      sourceSystem: input.sourceSystem,
      importBatchId,
      actorUserId: input.actorUserId,
      inspectionRows: input.m02Projection.inspectionRows,
      yardTemplateId: input.m02Projection.yardTemplateId,
      yardTemplateVersion: input.m02Projection.yardTemplateVersion,
      sourceOrganizationMap: input.sourceOrganizationMap,
    });
  }

  /**
   * D-M02-7 + isolamento: todo destino do de-para empresa antiga → filial tem de ser uma filial da PRÓPRIA
   * organização do lote. Conferido antes de criar o lote, para nada ser escrito com filial alheia; a FK
   * composta `(tenant_id, branch_id) → branches(tenant_id, id)` é a segunda trava, no banco.
   */
  private async assertBranchesBelongToTenant(input: RunLegacyImportInput): Promise<void> {
    const map = input.sourceOrganizationMap ?? {};
    const entries = Object.entries(map);
    for (const [code, branchId] of entries) {
      if (typeof branchId !== "string" || !BRANCH_ID.test(branchId)) {
        throw new Error(`legacy_import_invalid_branch_id:${code}`);
      }
    }
    const wanted = [...new Set(entries.map(([, branchId]) => branchId.toLowerCase()))].sort();
    if (wanted.length === 0) return;
    const found = new Set((await this.repository.listTenantBranchIds(input.tenantId, wanted)).map((id) => id.toLowerCase()));
    const outside = entries.filter(([, branchId]) => !found.has(branchId.toLowerCase())).map(([code]) => code).sort();
    if (outside.length > 0) {
      throw new Error(`legacy_import_branch_outside_tenant:${outside.join(",")}`);
    }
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

const LEGACY_M14_TABLE_COUNT = 27;

function assertManifest(
  columns: readonly LegacyColumnPlan[],
  tables: readonly LegacyImportTableInput[],
  manifest: Readonly<Record<string, number>>,
): void {
  const expectedTables = new Set(columns.map((column) => column.table));
  if (expectedTables.size !== LEGACY_M14_TABLE_COUNT) {
    throw new Error(`legacy_table_plan_count:${expectedTables.size}`);
  }
  const inputTables = new Set(tables.map((table) => table.name));
  const missingTables = [...expectedTables].filter((name) => !inputTables.has(name)).sort();
  const extraTables = [...inputTables].filter((name) => !expectedTables.has(name)).sort();
  if (missingTables.length > 0 || extraTables.length > 0) {
    throw new Error(`legacy_manifest_tables:missing=${missingTables.join(",")}:extra=${extraTables.join(",")}`);
  }
  const manifestTables = new Set(Object.keys(manifest));
  const missingManifest = [...expectedTables].filter((name) => !manifestTables.has(name)).sort();
  const extraManifest = [...manifestTables].filter((name) => !expectedTables.has(name)).sort();
  if (missingManifest.length > 0 || extraManifest.length > 0) {
    throw new Error(`legacy_manifest_counts:missing=${missingManifest.join(",")}:extra=${extraManifest.join(",")}`);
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
}

function assertAuthorizedTenant(tenantId: string): void {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(tenantId)) {
    throw new Error("legacy_tenant_context_required");
  }
}

function hasTenantSourceColumn(rows: readonly LegacySourceRow[]): boolean {
  return rows.some((row) => Object.keys(row).some((column) => /(?:^|_)empresa$|(?:^|_)matriz$/.test(column)));
}

function requireOrganizationMap(input: RunLegacyImportInput, table: LegacyImportTableInput): void {
  if (!hasTenantSourceColumn(table.rows)) return;
  if (!input.sourceOrganizationMapVersion || input.sourceOrganizationMapVersion.trim().length === 0) {
    throw new Error("legacy_import_decision_required:D-M14-05:empresa_organization_mapping");
  }
  if (!input.sourceOrganizationMap || typeof input.sourceOrganizationMap !== "object" || Array.isArray(input.sourceOrganizationMap)) {
    throw new Error("legacy_import_decision_required:D-M14-05:empresa_organization_mapping");
  }
}

const BRANCH_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function resolveBranchId(row: LegacySourceRow, map: Readonly<Record<string, string>>): string | null {
  const empresaColumn = Object.keys(row).find((column) => /(?:^|_)empresa$/.test(column));
  if (!empresaColumn) return null;
  const raw = row[empresaColumn];
  if (raw === null || raw === undefined || String(raw).trim().length === 0) return null;
  const code = String(raw).trim();
  const branchId = map[code];
  if (!branchId) {
    throw new Error(`legacy_import_decision_required:D-M14-05:unmapped_empresa:${empresaColumn}:${code}`);
  }
  if (!BRANCH_ID.test(branchId)) {
    throw new Error(`legacy_import_invalid_branch_id:${empresaColumn}:${code}`);
  }
  return branchId;
}