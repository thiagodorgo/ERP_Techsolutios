import { env } from "../../config/env.js";
import {
  resolveEffectiveActorAccessScope,
  type EffectiveUserAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import { toYardScopeFilter } from "../impound/impound.checklist-link.repository.js";
import { toAttendedVehicleDto } from "../work-orders/work-order.attended-vehicle.js";
import type { WorkOrderService } from "../work-orders/work-order.service.js";
import { actorReadsAssignedOnly, type WorkOrderActorContext } from "../work-orders/work-order.types.js";
import { countAnswers, readPhotos, readSignature } from "./checklist-overview.answers.js";
import { readCollectionInstruments } from "./collection-instruments.js";
import { InMemoryChecklistOverviewRepository } from "./checklist-overview.repository.js";
import {
  facetsFromCube,
  overviewWindow,
  toOverviewStatus,
  visiblePlate,
  type ChecklistOverviewRepository,
  type OverviewDetailRow,
  type OverviewPageRow,
  type OverviewScope,
  type OverviewVehicle,
} from "./checklist-overview.types.js";
import { encodeOverviewCursor, parseChecklistOverviewQuery } from "./checklist-overview.validator.js";
import { CHECKLIST_PERMISSIONS } from "./checklist.permissions.js";
import type { ChecklistRepository } from "./checklist.repository.js";
import { getMemoryChecklistRepositoryForTests } from "./checklist.service.js";
import { ChecklistError } from "./checklist.types.js";

export type ChecklistOverviewDependencies = {
  readonly overview: ChecklistOverviewRepository;
  readonly checklists: Pick<ChecklistRepository, "getRun" | "getTemplateForRun">;
  readonly resolveWorkOrderService: () => Promise<Pick<WorkOrderService, "readScopeFor" | "yardReadScopeFor">>;
  readonly accessScopes: UserAccessScopeReader;
};

/** Painel de vistorias: contadores, gráfico, tipos e lista pelo mesmo recorte; e a vistoria aberta na linha. */
export class ChecklistOverviewService {
  constructor(private readonly dependencies: ChecklistOverviewDependencies) {}

  async readOverview(actor: WorkOrderActorContext, rawQuery: Record<string, unknown>, now = new Date()) {
    const query = parseChecklistOverviewQuery(rawQuery);
    const scope = await this.scopeFor(actor);
    const window = overviewWindow(now);
    const { overview } = this.dependencies;
    const [cube, rows] = await Promise.all([
      overview.readCube(actor.tenantId, scope, query, window),
      overview.readPage(actor.tenantId, scope, query, window),
    ]);
    const items = rows.slice(0, query.limit);
    const last = items.at(-1);
    return {
      ...facetsFromCube(cube, query, window),
      items: items.map(toItemDto),
      nextCursor: rows.length > query.limit && last ? encodeOverviewCursor(last) : null,
      generatedAt: now.toISOString(),
    };
  }

  async readRunOverview(actor: WorkOrderActorContext, runId: string) {
    const scope = await this.scopeFor(actor);
    const row = await this.dependencies.overview.findVisible(actor.tenantId, scope, runId);
    const details = row && (await this.dependencies.checklists.getRun(actor.tenantId, runId));
    const template = details && (await this.dependencies.checklists.getTemplateForRun(actor.tenantId, details.run.templateId));
    if (!row || !details || !template) {
      // O mesmo erro para a que não existe e a que a pessoa não alcança.
      throw new ChecklistError(404, "CHECKLIST_RUN_NOT_FOUND", "checklist_run_not_found", "Checklist run not found.");
    }
    const collectionInstruments = readCollectionInstruments(details.run, template.components, details.answers);
    return {
      runId: row.runId,
      ...(collectionInstruments ? { collectionInstruments } : {}),
      vehicle: toVehicle(row, scope),
      ...countAnswers(template.components, details),
      damages: details.markers.length,
      ...readSignature(template.components, details),
      photos: readPhotos(template.components, details),
      canOpen: details.run.role !== "custody_exit" && actor.permissions.includes(CHECKLIST_PERMISSIONS.readRuns),
      workOrderId: row.workOrderId ?? null,
      // Quem não consulta a custódia não recebe o processo dela.
      processId: scope.plateOnCustody ? row.processId ?? null : null,
    };
  }

  /** O alcance vem das funções que já recortam a lista de OS, a vistoria por OS e a custódia; nada é decidido aqui. */
  private async scopeFor(actor: WorkOrderActorContext): Promise<OverviewScope> {
    const workOrders = await this.dependencies.resolveWorkOrderService();
    const field = await workOrders.readScopeFor(actor, "vistoria");
    const yardRead = await workOrders.yardReadScopeFor(actor);
    const custody = await this.custodyReach(actor);
    return {
      actorUserId: actor.userId,
      ...(field ? { field } : {}),
      ...(yardRead ? { yardRead } : {}),
      ...(custody.organizationWide ? {} : { custody: toYardScopeFilter(custody) }),
      // O técnico confirma o fim da placa ao chegar, e a lista de OS dele a mascara: aqui ela também não sai.
      plateOnWorkOrder: actor.permissions.includes("work_orders:read") && !actorReadsAssignedOnly(actor),
      plateOnCustody: actor.permissions.includes("impound:read"),
    };
  }

  private async custodyReach(actor: WorkOrderActorContext): Promise<EffectiveUserAccessScope> {
    try {
      return await resolveEffectiveActorAccessScope(this.dependencies.accessScopes, actor);
    } catch {
      throw new ChecklistError(503, "SCOPE_READER_UNAVAILABLE", "scope_reader_unavailable", "Access scope reader is unavailable.");
    }
  }
}

function toItemDto(row: OverviewPageRow) {
  return {
    runId: row.runId,
    workOrderId: row.workOrderId ?? null,
    workOrderCode: row.workOrderCode ?? null,
    checklistName: row.checklistName,
    type: row.type,
    technicianName: row.technicianName ?? null,
    yardName: row.yardName ?? null,
    answered: row.answered,
    total: row.total,
    status: toOverviewStatus(row.status),
    startedAt: row.startedAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
  };
}

/** Modelo e cor são texto livre: passam pela mesma limpeza da lista de OS, que apaga o campo se ele trouxer a placa. */
function toVehicle(row: OverviewDetailRow, scope: OverviewScope): OverviewVehicle {
  const custody = row.custodyVehicle;
  const details = custody
    ? { plate: custody.plate, vehicle: [custody.brand, custody.model].filter(Boolean).join(" "), color: custody.color }
    : row.serviceDetails;
  const text = toAttendedVehicleDto(details);
  const plate = details?.plate;
  return {
    plate: visiblePlate(row.subject, typeof plate === "string" ? plate : undefined, scope),
    model: text?.model ?? null,
    color: text?.color ?? null,
  };
}

let defaultServicePromise: Promise<ChecklistOverviewService> | undefined;

export async function createDefaultChecklistOverviewService(): Promise<ChecklistOverviewService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return createMemoryChecklistOverviewService();
  defaultServicePromise ??= createPrismaChecklistOverviewService();
  return defaultServicePromise;
}

async function resolveWorkOrderService(): Promise<WorkOrderService> {
  const { createDefaultWorkOrderService } = await import("../work-orders/work-order.service.js");
  return createDefaultWorkOrderService();
}

async function createPrismaChecklistOverviewService(): Promise<ChecklistOverviewService> {
  const [{ prisma }, { RlsPrismaChecklistOverviewRepository }, { RlsPrismaChecklistRepository }, { RlsUserAccessScopeRepository }] =
    await Promise.all([
      import("../../database/prisma.js"),
      import("./checklist-overview-prisma.repository.js"),
      import("./checklist-prisma.repository.js"),
      import("../core-saas/repositories/user-access-scope.repository.js"),
    ]);
  return new ChecklistOverviewService({
    overview: new RlsPrismaChecklistOverviewRepository(prisma),
    checklists: new RlsPrismaChecklistRepository(prisma),
    resolveWorkOrderService,
    accessScopes: new RlsUserAccessScopeRepository(prisma),
  });
}

/** Sem banco (teste e desenvolvimento) não há alcance gravado: vale a organização inteira, como nas outras rotas de vistoria. */
async function createMemoryChecklistOverviewService(): Promise<ChecklistOverviewService> {
  const [{ getMemoryWorkOrderRepositoryForTests }, { getMemoryImpoundRepositoryForTests }, { getMemoryOperatorProfileRepositoryForTests }] = await Promise.all([
    import("../work-orders/work-order.service.js"),
    import("../impound/impound.service.js"),
    import("../operator-profiles/operator-profile.service.js"),
  ]);
  const checklists = getMemoryChecklistRepositoryForTests();
  const profiles = getMemoryOperatorProfileRepositoryForTests();
  return new ChecklistOverviewService({
    overview: new InMemoryChecklistOverviewRepository({
      checklists,
      findWorkOrder: (tenantId, workOrderId) => getMemoryWorkOrderRepositoryForTests().findById(tenantId, workOrderId),
      findProcess: (tenantId, processId) => getMemoryImpoundRepositoryForTests().findProcessById(tenantId, processId),
      findProfile: async (tenantId, operatorId) =>
        (await profiles.findById(tenantId, operatorId)) ?? (await profiles.findByUserId(tenantId, operatorId)),
    }),
    checklists,
    resolveWorkOrderService,
    accessScopes: { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] },
  });
}
