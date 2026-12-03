import { env } from "../../config/env.js";
import { createDefaultChecklistService, type ChecklistService } from "../checklists/checklist.service.js";
import type { ChecklistRun } from "../checklists/checklist.types.js";
import type { YardChecklistRole } from "../checklists/yard-checklist.types.js";
import type { ImpoundActorContext } from "./impound.types.js";
import { InMemoryImpoundChecklistLinkRepository, type ImpoundChecklistLinkRepository } from "./impound.checklist-link.repository.js";
import type { ChecklistRunSummary, ImpoundProcessChecklistLink } from "./impound.checklist-link.types.js";
import { ImpoundChecklistLinkError } from "./impound.checklist-link.types.js";
import { parseRequiredUuid } from "./impound.validators.js";

type RawRecord = Record<string, unknown>;

export class ImpoundChecklistLinkService {
  constructor(
    private readonly repository: ImpoundChecklistLinkRepository,
    private readonly resolveChecklistService: () => Promise<ChecklistService> = createDefaultChecklistService,
  ) {}

  async createYardChecklistRun(
    actor: ImpoundActorContext,
    processId: string,
    body: RawRecord,
  ): Promise<ChecklistRun> {
    const validProcessId = parseRequiredUuid(processId, "processId");
    const phase = typeof body.phase === "string" ? body.phase.trim() : "";
    const role: YardChecklistRole =
      phase === "entry"
        ? "custody_yard"
        : phase === "exit"
          ? "custody_exit"
          : (() => {
              throw new ImpoundChecklistLinkError(
                422,
                "YARD_CHECKLIST_PHASE_INVALID",
                "yard_checklist_phase_invalid",
                "Informe a etapa da vistoria como entrada ou saída.",
              );
            })();

    if (!(await this.repository.processExists(actor.tenantId, validProcessId))) {
      throw new ImpoundChecklistLinkError(404, "IMPOUND_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }

    const context = await this.repository.getYardChecklistProcessContext(actor.tenantId, validProcessId);
    if (!context) {
      throw new ImpoundChecklistLinkError(
        422,
        "YARD_CHECKLIST_VEHICLE_TYPE_REQUIRED",
        "yard_checklist_vehicle_type_required",
        "O processo precisa de um tipo de veículo compatível antes da vistoria.",
      );
    }

    const checklistId = await this.repository.findYardChecklistTemplate(
      actor.tenantId,
      context.vehicleInspectionType,
      role,
    );
    if (!checklistId) {
      throw new ImpoundChecklistLinkError(
        422,
        "YARD_CHECKLIST_TEMPLATE_NOT_CONFIGURED",
        "yard_checklist_template_not_configured",
        "Não há modelo publicado configurado para este tipo de veículo e etapa.",
      );
    }

    const linked = await this.repository.listChecklistRunsForProcess(actor.tenantId, validProcessId);
    const root = linked.find((run) => run.role === role && run.templateId === checklistId);
    const currentId = root?.currentRunId ?? root?.id;
    const checklists = await this.resolveChecklistService();
    const current = currentId ? (await checklists.getRun(actor, currentId)).run : undefined;

    let run: ChecklistRun;
    if (current) {
      if (current.status === "in_progress") {
        throw new ImpoundChecklistLinkError(
          409,
          "YARD_CHECKLIST_ALREADY_ACTIVE",
          "yard_checklist_already_active",
          "Já existe uma vistoria em andamento para esta custódia, tipo e etapa.",
        );
      }
      const reopened = await checklists.reopenRun(actor, current.id, {
        reason: "Reenvio da vistoria de pátio.",
      });
      run = reopened.run.run;
    } else {
      run = await checklists.createRun(actor, {
        checklistId,
        relatedEntityType: "impound_process",
        relatedEntityId: validProcessId,
        clientRunKey: `yard:${validProcessId}:${role}`,
        answers: [],
        role,
      });
      await this.repository.createLink({
        tenantId: actor.tenantId,
        processId: validProcessId,
        checklistRunId: run.id,
        linkSource: "AUTO",
        createdBy: actor.userId,
      });
    }

    this.repository.rememberChecklistRun?.({
      id: run.id,
      tenantId: run.tenantId,
      templateId: run.templateId,
      templateVersion: run.templateVersion,
      role: run.role,
      status: run.status,
      relatedEntityType: run.relatedEntityType,
      relatedEntityId: run.relatedEntityId,
      reopenedFromRunId: run.reopenedFromRunId,
      startedAt: run.startedAt,
      completedAt: run.completedAt,
    });
    return run;
  }

  // Ω-VID PR-04 (§Parte D) — vínculo MANUAL. impound:update REUSADA (gate na rota) — a junta de arquitetura
  // decidiu não criar permissão nova aqui: ação reversível/aditiva (elo de navegação), diferente do merge de
  // identidade (irreversível na prática, vehicle_identity:merge dedicada).
  async linkChecklistRun(actor: ImpoundActorContext, processId: string, body: RawRecord): Promise<ImpoundProcessChecklistLink> {
    const validProcessId = parseRequiredUuid(processId, "processId");
    const checklistRunId = parseRequiredUuid(body.checklistRunId, "checklistRunId");

    const processExists = await this.repository.processExists(actor.tenantId, validProcessId);
    if (!processExists) {
      throw new ImpoundChecklistLinkError(404, "IMPOUND_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }

    // A ChecklistRun referenciada precisa pertencer ao MESMO tenant (404 se não — nunca vaza existência
    // cross-tenant).
    const run = await this.repository.findChecklistRun(actor.tenantId, checklistRunId);
    if (!run) {
      throw new ImpoundChecklistLinkError(404, "IMPOUND_CHECKLIST_RUN_NOT_FOUND", "checklist_run_not_found", "Checklist run was not found for this tenant.");
    }

    return this.repository.createLink({
      tenantId: actor.tenantId,
      processId: validProcessId,
      checklistRunId,
      linkSource: "MANUAL",
      createdBy: actor.userId,
    });
  }

  // Ω-VID PR-04 (§Parte D) — leitura sob guarda DUPLA impound:read + checklist_runs:read (gate na rota, achado
  // da junta: field_technician tem a 1ª sem a 2ª — reusar só impound:read vazaria dado hoje escondido dele).
  async listChecklistRuns(actor: ImpoundActorContext, processId: string): Promise<readonly ChecklistRunSummary[]> {
    const validProcessId = parseRequiredUuid(processId, "processId");
    const processExists = await this.repository.processExists(actor.tenantId, validProcessId);
    if (!processExists) {
      throw new ImpoundChecklistLinkError(404, "IMPOUND_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    return this.repository.listChecklistRunsForProcess(actor.tenantId, validProcessId);
  }
}

const memoryRepository = new InMemoryImpoundChecklistLinkRepository();
let defaultServicePromise: Promise<ImpoundChecklistLinkService> | undefined;

export function createMemoryImpoundChecklistLinkService(): ImpoundChecklistLinkService {
  return new ImpoundChecklistLinkService(memoryRepository);
}

export function getMemoryImpoundChecklistLinkRepositoryForTests(): InMemoryImpoundChecklistLinkRepository {
  return memoryRepository;
}

export async function createDefaultImpoundChecklistLinkService(): Promise<ImpoundChecklistLinkService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryImpoundChecklistLinkService();
  }
  defaultServicePromise ??= createPrismaImpoundChecklistLinkService();
  return defaultServicePromise;
}

export function resetImpoundChecklistLinkRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaImpoundChecklistLinkService(): Promise<ImpoundChecklistLinkService> {
  const { createPrismaImpoundChecklistLinkRepository } = await import("./impound.checklist-link-prisma.repository.js");
  return new ImpoundChecklistLinkService(await createPrismaImpoundChecklistLinkRepository());
}
