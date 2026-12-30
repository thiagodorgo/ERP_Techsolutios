import type { UserNameResolver } from "../core-saas/users/user-name-resolver.js";
import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { toChecklistLinkDto, toChecklistRunSummaryListDto } from "./impound.checklist-link.dto.js";
import { toChecklistRunDto, toMobileChecklistTemplateDto } from "../checklists/checklist.dto.js";
import { YARD_VEHICLE_INSPECTION_TYPES } from "../checklists/yard-checklist.types.js";
import type { YardProcessSummary } from "./impound.checklist-link.repository.js";
import { ImpoundChecklistLinkError } from "./impound.checklist-link.types.js";
import {
  yardPhase,
  type ImpoundChecklistLinkService,
  type YardChecklistAvailability,
  type YardProcessListResult,
} from "./impound.checklist-link.service.js";

// ── B-LEG-M02-03a · contrato mobile de pátio ──────────────────────────────────────────────────────────────
// Os DTOs abaixo nascem AQUI (e não em `impound.checklist-link.dto.ts`) porque o escopo literal da fatia
// 03a autoriza este arquivo e não o de DTOs; são a superfície do app de campo, não a do console.

const YARD_PROCESSES_CONTRACT = {
  name: "mobile_yard_processes",
  version: "2026-12-11.leg-m02-03c0",
  status: "implemented",
} as const;

const YARD_CHECKLIST_AVAILABILITY_CONTRACT = {
  name: "mobile_yard_checklist_availability",
  version: "2026-12-05.leg-m02-03a",
  status: "implemented",
} as const;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const YARD_PHASES = ["entry", "exit"] as const;
const YARD_LINK_SOURCES = ["AUTO", "MANUAL"] as const;
const YARD_REPLAY_STATES = ["created", "already_applied", "conflict", "rejected"] as const;

/**
 * Metadado de auditoria da vistoria de pátio por ALLOWLIST (§2.8 do plano, A-09).
 *
 * Só entram ids opacos validados como UUID e valores de conjuntos FECHADOS. Placa, nome, documento,
 * tenant externo, token, caminho, bucket, chave de armazenamento, base64 e a assinatura em si nunca passam
 * — nem quando o chamador os oferece, que é exatamente o que a M-13 injeta para provar que a allowlist
 * barra. Chave fora da allowlist SOME (sem erro), no padrão de `pickBillingAuditMetadata`.
 */
export function buildYardChecklistAuditMetadata(input: Record<string, unknown>): Record<string, string> {
  const metadata: Record<string, string> = {};
  const pickUuid = (value: unknown, key: string): void => {
    if (typeof value === "string" && UUID_PATTERN.test(value)) metadata[key] = value;
  };
  const pickEnum = (value: unknown, key: string, allowed: readonly string[]): void => {
    if (typeof value === "string" && allowed.includes(value)) metadata[key] = value;
  };

  pickUuid(input.processId ?? input.process_id, "process_id");
  pickUuid(input.runId ?? input.run_id, "checklist_run_id");
  pickEnum(input.phase, "phase", YARD_PHASES);
  pickEnum(input.linkSource ?? input.link_source, "link_source", YARD_LINK_SOURCES);
  pickEnum(input.replay, "replay", YARD_REPLAY_STATES);
  pickEnum(input.vehicleInspectionType ?? input.vehicle_inspection_type, "vehicle_inspection_type", [
    ...YARD_VEHICLE_INSPECTION_TYPES,
  ]);

  return metadata;
}

/**
 * Item da lista estreita de custódias. Sem proprietário, motorista, chassi, RENAVAM, auto de infração ou
 * documento: o app só precisa reconhecer o veículo e saber onde ele está (§2.7 — o campo não ganha leitura
 * ampla de dossiê por conveniência).
 */
export function toYardProcessDto(process: YardProcessSummary) {
  return {
    process_id: process.id,
    status: process.status,
    vehicle_plate: process.vehiclePlate ?? null,
    vehicle_inspection_type: process.vehicleInspectionType ?? null,
    branch_id: process.branchId ?? null,
    uop_id: process.uopId ?? null,
    yard_id: process.yardId ?? null,
    has_service_order: process.hasServiceOrder,
    entered_at: process.enteredAt ? process.enteredAt.toISOString() : null,
    // B-LEG-M02-03c-0 (EMENDA 03c-M) — nomes da organização do ator e situação da vistoria de entrada,
    // iguais aos que o `available` devolve; null quando não há cadastro ou run. Nada de outra organização.
    yard_name: process.yardName ?? null,
    branch_name: process.branchName ?? null,
    uop_name: process.uopName ?? null,
    entry_inspection_run_id: process.entryInspectionRunId ?? null,
    entry_inspection_status: process.entryInspectionStatus ?? null,
  };
}

export function toYardProcessListDto(result: YardProcessListResult) {
  return {
    contract: YARD_PROCESSES_CONTRACT,
    items: result.items.map(toYardProcessDto),
    pagination: {
      limit: result.limit,
      offset: result.offset,
      total: result.total,
    },
  };
}

/**
 * Disponibilidade da vistoria: processo opaco, tipo que o cadastro escolheu, fase, modelo publicado com
 * versão e itens, e o estado da vistoria daquela fase. Do DTO mobile do modelo saem SÓ identidade, versão,
 * estado e itens — `tenant_id` fica fora (§2.8), e aqui não existe campo de armazenamento, binário ou
 * assinatura: o formulário é definição, não resposta preenchida.
 */
export function toYardChecklistAvailabilityDto(availability: YardChecklistAvailability) {
  const template = toMobileChecklistTemplateDto(availability.template);

  return {
    contract: YARD_CHECKLIST_AVAILABILITY_CONTRACT,
    process_id: availability.processId,
    phase: availability.phase,
    vehicle_inspection_type: availability.vehicleInspectionType,
    photo_requirements: availability.photoRequirements.map((requirement) => ({
      position: requirement.position,
      label: requirement.label,
      stage: requirement.stage,
      how_to: requirement.howTo,
      required: requirement.required,
      recommended: requirement.recommended,
    })),
    template: {
      id: template.id,
      name: template.name,
      description: template.description,
      version: template.version,
      status: template.status,
      updated_at: template.updated_at,
      items: template.items,
    },
    state: {
      run_id: availability.currentRun?.id ?? null,
      status: availability.currentRun?.status ?? "not_started",
      role: availability.role,
    },
  };
}

export type ImpoundChecklistLinkServiceResolver = () => Promise<ImpoundChecklistLinkService>;

export class ImpoundChecklistLinkController {
  constructor(private readonly resolveService: ImpoundChecklistLinkServiceResolver, private readonly resolveUserName?: UserNameResolver) {}

  async link(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    const link = await service.linkChecklistRun(actor, readRouteParam(request.params.processId), body);
    await recordRequestAuditBestEffort(request, {
      action: "impound.checklist_run.linked",
      resourceType: "impound_process_checklist_link",
      resourceId: link.id,
      outcome: "success",
      severity: "info",
      metadata: { processId: link.processId, linkSource: link.linkSource },
    });
    return { status: 201, data: toChecklistLinkDto(link) };
  }

  async startYardExitChecklist(request: Request) {
    return this.createRunForPhase(request, true);
  }

  /** Porta geral da vistoria de pátio. A saída tem porta, permissão e pré-requisitos próprios. */
  async createYardChecklistRun(request: Request) {
    if (yardPhase((request.body as { phase?: unknown } | undefined)?.phase) === "exit") {
      throw new ImpoundChecklistLinkError(
        422, "YARD_EXIT_ROUTE_REQUIRED", "yard_exit_route_required",
        "Inicie a vistoria de saída pela ação de saída do processo.",
      );
    }
    return this.createRunForPhase(request, false);
  }

  private async createRunForPhase(request: Request, startExitOnly: boolean) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const run = await service.createYardChecklistRun(
      actor,
      readRouteParam(request.params.processId),
      startExitOnly ? { phase: "exit" } : (request.body ?? {}) as Record<string, unknown>,
      { startExitOnly },
    );
    await recordRequestAuditBestEffort(request, {
      action: "impound.yard_checklist_run.created",
      resourceType: "checklist_run",
      resourceId: run.id,
      outcome: "success",
      severity: "info",
      metadata: buildYardChecklistAuditMetadata({
        processId: run.relatedEntityId,
        phase: run.role === "custody_yard" ? "entry" : "exit",
        linkSource: "AUTO",
        replay: "created",
      }),
    });
    return {
      status: 201,
      data: {
        ...toChecklistRunDto(run),
        phase: run.role === "custody_yard" ? "entry" : "exit",
      },
    };
  }

  // ── B-LEG-M02-03a · leitura estreita do app de campo ────────────────────────────────────────────────────

  async listYardProcesses(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const query = (request.query ?? {}) as Record<string, unknown>;
    return { body: { data: toYardProcessListDto(await service.listYardProcesses(actor, query)) } };
  }

  async yardChecklistAvailability(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const query = (request.query ?? {}) as Record<string, unknown>;
    const availability = await service.getYardChecklistAvailability(
      actor,
      readRouteParam(request.params.processId),
      typeof query.phase === "string" ? query.phase : "",
    );
    return { body: { data: toYardChecklistAvailabilityDto(availability) } };
  }

  async listChecklistRuns(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const runs = await service.listChecklistRuns(actor, readRouteParam(request.params.processId));
    return { body: toChecklistRunSummaryListDto(runs) };
  }

  async entryInspectionSuggestion(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.getEntryInspectionSuggestion(actor, readRouteParam(request.params.processId));
    const name = result?.completedBy && this.resolveUserName
      ? await this.resolveUserName(actor.tenantId, result.completedBy)
      : null;
    return { body: { data: { suggestion: result ? {
      ...result.fields,
      origin: { completedAt: result.completedAt, responsibleName: name },
    } : null } } };
  }

  async yardChecklistComparison(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.getYardChecklistComparison(
      actor,
      readRouteParam(request.params.processId),
    );
    // B-LEG-M02-04 (04c) — nome de quem deu a ciência, resolvido como no entryInspectionSuggestion; o id em si
    // fica no `acknowledgedBy`. Resolução falha (sem resolver) não derruba a resposta.
    const acknowledgedByName = result.acknowledgement?.acknowledgedBy && this.resolveUserName
      ? await this.resolveUserName(actor.tenantId, result.acknowledgement.acknowledgedBy).catch(() => null)
      : null;
    return {
      body: {
        data: result.acknowledgement
          ? { ...result, acknowledgement: { ...result.acknowledgement, acknowledgedByName: acknowledgedByName ?? null } }
          : result,
      },
    };
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}
