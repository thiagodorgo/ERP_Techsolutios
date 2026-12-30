import type { ImpoundProcess } from "../impound/impound.types.js";
import type { WorkOrder } from "../work-orders/work-order.types.js";
import { countAnswers } from "./checklist-overview.answers.js";
import {
  foldPlate,
  isOverviewRunStatus,
  listedDays,
  listedStatuses,
  OVERVIEW_OPEN_STATUSES,
  overviewRowVisible,
  visiblePlate,
  type ChecklistOverviewRepository,
  type OverviewCubeCell,
  type OverviewCursor,
  type OverviewDetailRow,
  type OverviewPageRow,
  type OverviewQuery,
  type OverviewRow,
  type OverviewScope,
  type OverviewWindow,
} from "./checklist-overview.types.js";
import type { ChecklistRepository } from "./checklist.repository.js";
import type { ChecklistRun, ChecklistTemplate } from "./checklist.types.js";
import { deriveBusinessDate } from "../../config/business-time.js";

type FieldProfile = { readonly id: string; readonly userId: string; readonly fullName?: string };

export type MemoryOverviewSources = {
  readonly checklists: Pick<ChecklistRepository, "listRuns" | "getRun" | "getTemplateForRun">;
  readonly findWorkOrder: (tenantId: string, workOrderId: string) => Promise<WorkOrder | undefined>;
  readonly findProcess: (tenantId: string, processId: string) => Promise<ImpoundProcess | undefined>;
  /** Pelo id do perfil ou pelo da pessoa. */
  readonly findProfile: (tenantId: string, operatorId: string) => Promise<FieldProfile | undefined>;
};

type Loaded = { readonly row: OverviewRow; readonly run: ChecklistRun; readonly template: ChecklistTemplate; readonly workOrder?: WorkOrder; readonly process?: ImpoundProcess };

/** Só teste e desenvolvimento: lê uma a uma. As regras são as de `checklist-overview.types.ts`. */
export class InMemoryChecklistOverviewRepository implements ChecklistOverviewRepository {
  constructor(private readonly sources: MemoryOverviewSources) {}

  async readCube(tenantId: string, scope: OverviewScope, query: OverviewQuery, window: OverviewWindow): Promise<readonly OverviewCubeCell[]> {
    const cells = new Map<string, OverviewCubeCell>();
    for (const { row } of await this.filtered(tenantId, scope, query)) {
      const day = concludedDay(row);
      if (day !== null && !window.days.includes(day)) continue;
      const key = `${row.type}|${row.status}|${day}`;
      cells.set(key, { type: row.type, status: row.status, day, total: (cells.get(key)?.total ?? 0) + 1 });
    }
    return [...cells.values()];
  }

  async readPage(tenantId: string, scope: OverviewScope, query: OverviewQuery, window: OverviewWindow): Promise<readonly OverviewPageRow[]> {
    const days = listedDays(query, window);
    const statuses = listedStatuses(query);
    const listed = (await this.filtered(tenantId, scope, query))
      .filter(({ row }) => query.type === undefined || row.type === query.type)
      .filter(({ row }) => {
        const day = concludedDay(row);
        return statuses.includes(row.status) && (day === null || days.includes(day));
      })
      .map((loaded) => ({ ...loaded, position: positionOf(loaded.row) }))
      .sort((left, right) => comparePositions(right.position, left.position))
      .filter(({ position }) => query.cursor === undefined || comparePositions(position, query.cursor) < 0)
      .slice(0, query.limit + 1);

    return Promise.all(
      listed.map(async ({ row, template, position }) => {
        const details = await this.sources.checklists.getRun(tenantId, row.runId);
        const counts = details ? countAnswers(template.components, details) : { answered: 0, total: 0 };
        return { ...row, ...counts, sortMicros: position.sortMicros };
      }),
    );
  }

  async findVisible(tenantId: string, scope: OverviewScope, runId: string): Promise<OverviewDetailRow | undefined> {
    const run = (await this.sources.checklists.listRuns(tenantId)).find((item) => item.id === runId);
    const loaded = run && (await this.load(tenantId, run));
    if (!loaded || !overviewRowVisible(loaded.row, scope)) return undefined;
    const { row, workOrder, process } = loaded;
    return {
      runId: row.runId,
      subject: row.subject,
      workOrderId: row.workOrderId,
      serviceDetails: workOrder?.serviceDetails,
      ...(process
        ? {
            processId: process.id,
            custodyVehicle: { plate: process.vehiclePlate, brand: process.vehicleBrand, model: process.vehicleModel, color: process.vehicleColor },
          }
        : {}),
    };
  }

  private async filtered(tenantId: string, scope: OverviewScope, query: OverviewQuery): Promise<readonly Loaded[]> {
    const runs = await this.sources.checklists.listRuns(tenantId);
    const replaced = new Set(runs.filter((run) => run.status !== "cancelled").map((run) => run.reopenedFromRunId));
    const loaded = await Promise.all(runs.filter((run) => !replaced.has(run.id)).map((run) => this.load(tenantId, run)));
    return loaded.filter(
      (item): item is Loaded => item !== undefined && overviewRowVisible(item.row, scope) && matchesFilters(item.row, scope, query),
    );
  }

  private async load(tenantId: string, run: ChecklistRun): Promise<Loaded | undefined> {
    if (!isOverviewRunStatus(run.status)) return undefined;
    const template = await this.sources.checklists.getTemplateForRun(tenantId, run.templateId);
    if (!template) return undefined;
    const subject = run.relatedEntityType === "work_order" ? "work_order" : run.relatedEntityType === "impound_process" ? "custody" : "standalone";
    const entityId = run.relatedEntityId ?? "";
    const workOrder = subject === "work_order" ? await this.sources.findWorkOrder(tenantId, entityId) : undefined;
    const process = subject === "custody" ? await this.sources.findProcess(tenantId, entityId) : undefined;
    const technicianId = workOrder?.assignedOperatorId ?? run.completedBy ?? (subject === "work_order" ? undefined : run.startedBy);
    const profile = technicianId ? await this.sources.findProfile(tenantId, technicianId) : undefined;
    const plate = workOrder?.serviceDetails?.plate;
    const row: OverviewRow = {
      runId: run.id,
      templateId: run.templateId,
      checklistName: template.name,
      type: template.type,
      status: run.status,
      startedAt: run.startedAt,
      completedAt: run.completedAt,
      startedBy: run.startedBy,
      completedBy: run.completedBy,
      subject,
      workOrderId: workOrder?.id,
      workOrderCode: workOrder?.code,
      assignedOperatorId: workOrder?.assignedOperatorId,
      custodyLocation: process,
      yardId: workOrder?.yardId ?? process?.yardId,
      yardName: workOrder?.yardName ?? undefined,
      technicianIds: [technicianId, profile?.id, profile?.userId].filter((id): id is string => id !== undefined),
      technicianName: profile?.fullName,
      plate: typeof plate === "string" ? plate : process?.vehiclePlate,
    };
    return { row, run, template, workOrder, process };
  }
}

function matchesFilters(row: OverviewRow, scope: OverviewScope, query: OverviewQuery): boolean {
  if (query.yardId !== undefined && row.yardId !== query.yardId) return false;
  if (query.technicianId !== undefined && !row.technicianIds.includes(query.technicianId)) return false;
  if (query.search === undefined) return true;
  const needle = query.search.toLowerCase();
  if ([row.workOrderCode, row.checklistName].some((text) => text?.toLowerCase().includes(needle))) return true;
  const plate = visiblePlate(row.subject, row.plate, scope);
  const typed = foldPlate(query.search);
  return plate !== null && typed !== "" && foldPlate(plate).includes(typed);
}

function concludedDay(row: OverviewRow): string | null {
  if (OVERVIEW_OPEN_STATUSES.includes(row.status)) return null;
  return row.completedAt ? deriveBusinessDate(row.completedAt) : ""; // sem data de conclusão não cai em dia nenhum, como no banco
}

function positionOf(row: OverviewRow): OverviewCursor {
  return { sortMicros: String((row.completedAt ?? row.startedAt).getTime() * 1000), runId: row.runId };
}

function comparePositions(left: OverviewCursor, right: OverviewCursor): number {
  const byTime = BigInt(left.sortMicros) - BigInt(right.sortMicros);
  if (byTime !== 0n) return byTime > 0n ? 1 : -1;
  return left.runId === right.runId ? 0 : left.runId > right.runId ? 1 : -1;
}
