import { readCollectionInstruments } from "./collection-instruments.js";
import type { ChecklistApplicabilityRule } from "./applicability/checklist-applicability.types.js";
import type { Request } from "express";

import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import {
  toChecklistAcknowledgementDto,
  toChecklistAttachmentDto,
  toChecklistMarkerDto,
  toChecklistRunAnswerDto,
  toChecklistRunDetailDto,
  toChecklistRunAnswersDto,
  toChecklistRunDto,
  toChecklistTemplateComponentDto,
  toChecklistTemplateDetailDto,
  toChecklistTemplateDto,
  toMobileChecklistTemplateDto,
} from "./checklist.dto.js";
import type { ChecklistService } from "./checklist.service.js";
import { ChecklistAnswerConflictError } from "./checklist.types.js";
import {
  isMultipartChecklistAttachmentRequest,
  parseMultipartChecklistAttachmentRequest,
} from "./checklist-attachment.storage.js";
import {
  parseApplicabilityFilter,
  parseCompleteChecklistRunDto,
  parseCreateApplicabilityRuleDto,
  parsePublishApplicabilityDto,
  parseUpdateApplicabilityRuleDto,
  parseCreateChecklistAcknowledgementDto,
  parseCreateChecklistAttachmentDto,
  parseCreateCollectionJustificationDto,
  parseCreateChecklistMarkerDto,
  parseCreateChecklistRunDto,
  parseCreateChecklistTemplateDto,
  parseExpectedUpdatedAtDto,
  parseExpectedUpdatedAtQuery,
  parseRegisterDivergenceDto,
  parseReopenChecklistRunDto,
  parseUpdateChecklistRunDto,
  parseUpdateChecklistTemplateDto,
} from "./checklist.validator.js";

export type ChecklistServiceResolver = () => Promise<ChecklistService>;

export class ChecklistController {
  constructor(private readonly resolveService: ChecklistServiceResolver) {}

  async listComponents() {
    const service = await this.resolveService();

    return {
      data: service.listComponents(),
    };
  }

  async listTenantChecklists(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const templates = await service.listTemplates(actor);

    return {
      data: templates.map(toChecklistTemplateDto),
    };
  }

  async createTenantChecklist(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const template = await service.createTemplate(
      actor,
      parseCreateChecklistTemplateDto(request.body as Record<string, unknown>),
    );

    return {
      status: 201,
      body: {
        data: toChecklistTemplateDto(template),
      },
    };
  }

  async getTenantChecklist(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const template = await service.getTemplateDetail(actor, readRouteParam(request.params.checklistId));

    return {
      data: toChecklistTemplateDetailDto(template, template.activeRuns),
    };
  }

  async updateTenantChecklist(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const template = await service.updateTemplate(
      actor,
      readRouteParam(request.params.checklistId),
      parseUpdateChecklistTemplateDto(request.body as Record<string, unknown>),
    );

    return {
      data: toChecklistTemplateDetailDto(template, template.activeRuns),
    };
  }

  async deleteTenantChecklist(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);

    await service.archiveTemplate(
      actor,
      readRouteParam(request.params.checklistId),
      parseExpectedUpdatedAtQuery(request.query as Record<string, unknown>),
    );

    return {
      status: 204,
    };
  }

  async publishTenantChecklist(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const template = await service.publishTemplate(
      actor,
      readRouteParam(request.params.checklistId),
      parseExpectedUpdatedAtDto(request.body as Record<string, unknown>),
      parsePublishApplicabilityDto(request.body as Record<string, unknown>),
    );

    return {
      data: toChecklistTemplateDetailDto(template, template.activeRuns),
    };
  }

  async listApplicabilityRules(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const rules = await service.listApplicabilityRules(actor, parseApplicabilityFilter(request.query as Record<string, unknown>));

    return { data: rules.map(toApplicabilityRuleDto) };
  }

  async createApplicabilityRule(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const rule = await service.createApplicabilityRule(actor, parseCreateApplicabilityRuleDto(request.body as Record<string, unknown>));

    return { status: 201, data: toApplicabilityRuleDto(rule) };
  }

  async updateApplicabilityRule(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const rule = await service.updateApplicabilityRule(
      actor,
      readRouteParam(request.params.ruleId),
      parseUpdateApplicabilityRuleDto(request.body as Record<string, unknown>),
    );

    return { data: toApplicabilityRuleDto(rule) };
  }

  async listChecklistTemplates(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const templates = await service.listAvailableTemplates(actor);

    return {
      data: templates.map(toChecklistTemplateDto),
    };
  }

  async listAvailableMobileChecklists(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const templates = await service.listAvailableTemplates(actor);
    const items = templates.map(toMobileChecklistTemplateDto);

    return {
      body: {
        // `data` preserves the legacy envelope; `items` matches the B-101
        // contract and the Flutter B-100 parser (data ?? items ?? checklists).
        data: items,
        items,
        meta: {
          source: "backend",
          count: items.length,
          generated_at: new Date().toISOString(),
        },
      },
    };
  }

  async renderMobileChecklist(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const rendered = await service.renderChecklist(actor, readRouteParam(request.params.checklistId));

    return {
      data: {
        ...rendered,
        components: rendered.components.map(toChecklistTemplateComponentDto),
      },
    };
  }

  // D-CHK-DISPATCH-CREATE — o guincheiro (field_technician, gated checklist_runs:read) lista a(s) run(s)
  // pré-criada(s) de uma OS pelo query `workOrderId`. Tenant-scoped no serviço/repositório; cross-tenant → [].
  // Filtro opcional `?checklistId=` desambigua quando a OS trocou de checklist entre despachos (>1 run); a
  // lista vem ordenada por created_at desc. IMPORTANTE (P0b/app): 200 com lista VAZIA pode significar FALHA de
  // provisão da run (fail-open do despacho), não só ausência de checklist na OS — o app trata os dois casos.
  //
  // B-SAN3-14 (R-A1, contrato `checklist_run_role@2026-11.b-san3-14`) — `?roleAware=1` é a porta do app que entende a
  // FASE: só ele recebe a vistoria de entrega e a chave `role`. Sem o parâmetro, a resposta é a de antes deste bloco
  // (sem entrega, sem `role`), porque o app que já está nos aparelhos casa só por modelo e gravaria a coleta na
  // entrega. A permissão não muda: a rota segue com `checklist_runs:read`.
  //
  // B-WO-LEITURA — a rota pede a lista PARA LER (`listRunsForWorkOrderForRead`): o papel de campo recebe as vistorias só
  // da OS dele; para a alheia, a mesma lista vazia do inexistente. A leitura interna (a trava da conclusão) segue em
  // `listRunsForWorkOrder`.
  async listRunsForWorkOrder(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const roleAware = request.query.roleAware === "1";
    const runs = await service.listRunsForWorkOrderForRead(actor, request.query.workOrderId, request.query.checklistId, {
      roleAware,
    });

    return {
      data: runs.map((run) => toChecklistRunDto(run, { withRole: roleAware })),
    };
  }

  async createChecklistRun(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const run = await service.createRun(
      actor,
      parseCreateChecklistRunDto(request.body as Record<string, unknown>),
    );

    return {
      status: 201,
      body: {
        data: toChecklistRunDto(run),
      },
    };
  }

  // d15colsrv (F2) — grava a justificativa da vistoria de coleta/entrega numa execução já provisionada.
  async recordCollectionJustification(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const runId = readRouteParam(request.params.runId);
    const { run, recorded } = await service.recordCollectionJustification(
      actor,
      runId,
      parseCreateCollectionJustificationDto(request.body as Record<string, unknown>).reason,
    );

    return {
      status: recorded ? 201 : 200,
      body: {
        data: toChecklistRunDto(run),
      },
    };
  }

  async updateChecklistRun(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const runId = readRouteParam(request.params.runId);
    await service.assertRunMutationScope(actor, runId);
    const input = parseUpdateChecklistRunDto(request.body as Record<string, unknown>);
    try {
      const details = await service.updateRun(actor, runId, { ...input, answerChannel: "web" });
      return { data: toRunDetailsDto(details) };
    } catch (error) {
      if (!(error instanceof ChecklistAnswerConflictError)) throw error;
      return {
        status: error.statusCode,
        body: { error: {
          code: error.code, reason: error.reason, message: error.message,
          componentId: error.componentId, current: error.current,
        } },
      };
    }
  }

  async createAcknowledgementSignature(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const runId = readRouteParam(request.params.runId);
    await service.assertRunMutationScope(actor, runId);
    const attachment = await service.createUploadedAttachment(
      actor, runId, await parseMultipartChecklistAttachmentRequest(request), "acknowledgement_signature",
    );
    return { status: 201, body: { data: { ...toChecklistAttachmentDto(attachment), status: "stored" } } };
  }

  async createChecklistAttachment(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const runId = readRouteParam(request.params.runId);

    if (isMultipartChecklistAttachmentRequest(request)) {
      await service.assertRunAttachmentWrite(actor, runId);
      const attachment = await service.createUploadedAttachment(
        actor,
        runId,
        await parseMultipartChecklistAttachmentRequest(request),
      );

      return {
        status: 201,
        body: {
          data: { ...toChecklistAttachmentDto(attachment), status: "stored" },
        },
      };
    }

    await service.assertRunMutationScope(actor, runId);
    const attachment = await service.createAttachment(
      actor,
      runId,
      parseCreateChecklistAttachmentDto(request.body as Record<string, unknown>),
    );

    return {
      status: 201,
      body: {
        data: toChecklistAttachmentDto(attachment),
      },
    };
  }

  async downloadChecklistAttachment(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const file = await service.getAttachmentDownload(
      actor,
      readRouteParam(request.params.runId),
      readRouteParam(request.params.attachmentId),
    );

    return {
      file,
    };
  }

  async createChecklistMarker(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const runId = readRouteParam(request.params.runId);
    await service.assertRunMutationScope(actor, runId);
    const marker = await service.createMarker(
      actor,
      runId,
      parseCreateChecklistMarkerDto(request.body as Record<string, unknown>),
    );

    return {
      status: 201,
      body: {
        data: toChecklistMarkerDto(marker),
      },
    };
  }

  async completeChecklistRun(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const runId = readRouteParam(request.params.runId);
    await service.assertRunMutationScope(actor, runId);
    const details = await service.completeRun(
      actor,
      runId,
      parseCompleteChecklistRunDto(request.body as Record<string, unknown>),
    );

    return {
      data: toRunDetailsDto(details),
    };
  }

  // CHECKLIST P1 PR-03 — reabre a vistoria concluída criando a NOVA versão vinculada. 201 (nasceu recurso
  // novo), com o id da versão anterior no corpo para a tela oferecer o histórico.
  async reopenChecklistRun(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.reopenRun(
      actor,
      readRouteParam(request.params.runId),
      parseReopenChecklistRunDto(request.body as Record<string, unknown>),
    );

    return {
      status: 201,
      body: {
        data: {
          ...toRunDetailsDto(result.run),
          previousRunId: result.previousRunId,
        },
      },
    };
  }

  async compareChecklistRun(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const comparison = await service.getComparison(actor, readRouteParam(request.params.runId));
    const collectionInstruments = readCollectionInstruments(comparison.run, comparison.template?.components ?? [], comparison.answers);

    return {
      data: {
        ...comparison,
        ...(collectionInstruments ? { collectionInstruments } : {}),
        run: toChecklistRunDetailDto(comparison.run),
        template: comparison.template ? toChecklistTemplateDto(comparison.template) : null,
        answers: comparison.answers.map(toChecklistRunAnswerDto),
        markers: comparison.markers.map(toChecklistMarkerDto),
        attachments: comparison.attachments.map(toChecklistAttachmentDto),
      },
    };
  }

  async registerChecklistDivergence(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const runId = readRouteParam(request.params.runId);
    await service.assertRunMutationScope(actor, runId);
    const details = await service.registerDivergence(
      actor,
      runId,
      parseRegisterDivergenceDto(request.body as Record<string, unknown>),
    );

    return {
      data: toRunDetailsDto(details),
    };
  }

  async acknowledgeChecklistRun(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const runId = readRouteParam(request.params.runId);
    await service.assertRunMutationScope(actor, runId);
    const result = await service.acknowledgeRun(
      actor,
      runId,
      parseCreateChecklistAcknowledgementDto(request.body as Record<string, unknown>),
    );

    return {
      status: 201,
      body: {
        data: {
          acknowledgement: toChecklistAcknowledgementDto(result.acknowledgement),
          run: toRunDetailsDto(result.run),
        },
      },
    };
  }

  private async resolveServiceWithActor(request: Request) {
    const actor = requireTenantContext(request);
    const service = await this.resolveService();

    return [service, actor] as const;
  }
}

function toRunDetailsDto(details: {
  readonly run: Parameters<typeof toChecklistRunDto>[0];
  readonly answers: readonly Parameters<typeof toChecklistRunAnswerDto>[0][];
  readonly attachments: readonly Parameters<typeof toChecklistAttachmentDto>[0][];
  readonly markers: readonly Parameters<typeof toChecklistMarkerDto>[0][];
  readonly acknowledgements: readonly Parameters<typeof toChecklistAcknowledgementDto>[0][];
}) {
  return {
    run: toChecklistRunDto(details.run),
    answers: toChecklistRunAnswersDto(details.run, details.answers),
    attachments: details.attachments.map(toChecklistAttachmentDto),
    markers: details.markers.map(toChecklistMarkerDto),
    acknowledgements: details.acknowledgements.map(toChecklistAcknowledgementDto),
  };
}

// Allowlist da resposta: a organização nunca sai no corpo.
function toApplicabilityRuleDto(rule: ChecklistApplicabilityRule) {
  return {
    id: rule.id,
    templateId: rule.templateId,
    role: rule.role,
    vehicleInspectionType: rule.vehicleInspectionType ?? null,
    yardId: rule.yardId ?? null,
    serviceType: rule.serviceType ?? null,
    serviceCatalogId: rule.serviceCatalogId ?? null,
    customerId: rule.customerId ?? null,
    isActive: rule.isActive,
  };
}
