// B-LEG-M02-15a — executor do projetor de vistorias históricas.
// Aplica o plano em UMA transação Prisma: ChecklistRun + ChecklistRunAnswer + LegacyInspectionMap.
// Falha atômica não grava metade (A4). Nunca descarta linha nem coluna vazia.

import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../../database/rls.js";
import type {
  LegacyM02InspectionCounters,
  ProjectLegacyM02InspectionsInput,
} from "../legacy-import.types.js";
import { planLegacyM02Inspections, type LegacyInspectionSourceRow } from "./m02.js";

export async function applyLegacyM02Inspections(
  client: PrismaClient,
  tenantId: string,
  input: ProjectLegacyM02InspectionsInput,
): Promise<LegacyM02InspectionCounters> {
  const rows = input.inspectionRows as readonly LegacyInspectionSourceRow[];

  // Agrupa linhas por tabela de origem (cada tabela tem seu vehicle_kind).
  const byTable = new Map<string, LegacyInspectionSourceRow[]>();
  for (const row of rows) {
    const table = String(row._source_table ?? "vistoria1").trim();
    if (!byTable.has(table)) byTable.set(table, []);
    byTable.get(table)!.push(row);
  }

  // Planeja cada tabela separadamente (vehicle_kind deduzido da tabela).
  const allPlanned: { sourceTable: string; planned: ReturnType<typeof planLegacyM02Inspections> }[] = [];
  let totalHeld = 0;
  let totalSource = 0;

  for (const [table, tableRows] of byTable) {
    const plan = planLegacyM02Inspections(table, tableRows);
    allPlanned.push({ sourceTable: table, planned: plan });
    totalSource += tableRows.length;
    totalHeld += plan.held.length;
  }

  // Grava tudo em UMA transação (A4: falha atômica → nada gravado).
  let projected = 0;

  await withTenantRls(client, tenantId, async (tx) => {
    for (const { sourceTable, planned: plan } of allPlanned) {
      for (const insp of plan.planned) {
        // 1. Cria ChecklistRun
        const run = await tx.checklistRun.create({
          data: {
            tenant_id: tenantId,
            template_id: input.yardTemplateId,
            template_version: input.yardTemplateVersion,
            role: insp.direction === "E" ? "custody_yard" : "custody_exit",
            status: "completed",
            started_at: insp.businessDate ?? new Date(),
            completed_at: insp.businessDate ?? new Date(),
            started_by: input.actorUserId ?? null,
            completed_by: input.actorUserId ?? null,
          },
        });

        // 2. Cria ChecklistRunAnswer para cada item S/N/A.
        // Usa componentMap quando disponível; senão, usa o label diretamente (testes sintéticos).
        for (const item of insp.items) {
          const componentId = input.componentMap?.[item.componentLabel] ?? item.componentLabel;
          await tx.checklistRunAnswer.create({
            data: {
              tenant_id: tenantId,
              run_id: run.id,
              component_id: componentId,
              value: { answer: item.value },
              metadata: {
                source: "legacy_import",
                source_table: sourceTable,
                source_key: insp.sourceKey,
                epoch: insp.epoch,
              },
            },
          });
        }

        // 3. Cria LegacyInspectionMap
        await tx.legacyInspectionMap.create({
          data: {
            tenant_id: tenantId,
            source_system: input.sourceSystem,
            source_table: sourceTable,
            source_key: insp.sourceKey,
            run_id: run.id,
            epoch: insp.epoch,
            vehicle_kind: insp.vehicleKind,
            direction: insp.direction,
            import_batch_id: input.importBatchId,
            created_by: input.actorUserId ?? null,
            updated_by: input.actorUserId ?? null,
          },
        });

        projected++;
      }
    }
  });

  return { total: totalSource, projected, held: totalHeld };
}
