import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute, readRouteParam } from "../core-saas/routes/http.js";
import { sendVerifiedFile } from "../evidence/serve-verified-file.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { createDefaultChecklistOverviewService, type ChecklistOverviewService } from "./checklist-overview.service.js";
import { ChecklistController, type ChecklistServiceResolver } from "./checklist.controller.js";
import { CHECKLIST_PERMISSIONS, requireAnyChecklistPermission, requireChecklistPermission } from "./checklist.permissions.js";
import { createDefaultChecklistService } from "./checklist.service.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
  readonly file?: {
    readonly body: Buffer | NodeJS.ReadableStream;
    readonly fileName: string;
    readonly mimeType: string;
    readonly sizeBytes?: number;
  };
};

export function createChecklistRouter(
  resolveService: ChecklistServiceResolver = createDefaultChecklistService,
  resolveOverviewService: () => Promise<ChecklistOverviewService> = createDefaultChecklistOverviewService,
): Router {
  const router = Router();
  const controller = new ChecklistController(resolveService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.get(
    "/tenant/checklist-components",
    requireChecklistPermission(CHECKLIST_PERMISSIONS.readTemplates),
    handleAsyncRoute(async (_request, response) => {
      sendResult(response, await controller.listComponents());
    }),
  );

  router.get(
    "/tenant/checklists",
    requireChecklistPermission(CHECKLIST_PERMISSIONS.readTemplates),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listTenantChecklists(request));
    }),
  );

  router.post(
    "/tenant/checklists",
    requireChecklistPermission(CHECKLIST_PERMISSIONS.createTemplates),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.createTenantChecklist(request));
    }),
  );

  router.get(
    "/tenant/checklists/templates",
    requireChecklistPermission(CHECKLIST_PERMISSIONS.readTemplates),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listChecklistTemplates(request));
    }),
  );

  // F21 — qual vistoria vale para qual tipo de veículo e pátio. Antes de `:checklistId`, que casaria o caminho.
  router.get(
    "/tenant/checklists/applicability",
    requireChecklistPermission(CHECKLIST_PERMISSIONS.readTemplates),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listApplicabilityRules(request));
    }),
  );

  router.post(
    "/tenant/checklists/applicability",
    requireChecklistPermission(CHECKLIST_PERMISSIONS.createTemplates),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.createApplicabilityRule(request));
    }),
  );

  router.patch(
    "/tenant/checklists/applicability/:ruleId",
    requireChecklistPermission(CHECKLIST_PERMISSIONS.updateTemplates),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.updateApplicabilityRule(request));
    }),
  );

  router.get(
    "/tenant/checklists/:checklistId",
    requireChecklistPermission(CHECKLIST_PERMISSIONS.readTemplates),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.getTenantChecklist(request));
    }),
  );

  router.patch(
    "/tenant/checklists/:checklistId",
    requireChecklistPermission(CHECKLIST_PERMISSIONS.updateTemplates),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.updateTenantChecklist(request));
    }),
  );

  router.delete(
    "/tenant/checklists/:checklistId",
    requireChecklistPermission(CHECKLIST_PERMISSIONS.updateTemplates),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.deleteTenantChecklist(request));
    }),
  );

  router.post(
    "/tenant/checklists/:checklistId/publish",
    requireChecklistPermission(CHECKLIST_PERMISSIONS.publishTemplates),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.publishTenantChecklist(request));
    }),
  );

  router.get(
    "/mobile/checklists/available",
    requireAnyChecklistPermission([CHECKLIST_PERMISSIONS.readRuns, CHECKLIST_PERMISSIONS.createRuns]),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listAvailableMobileChecklists(request));
    }),
  );

  router.get(
    "/mobile/checklists/:checklistId/render",
    requireAnyChecklistPermission([CHECKLIST_PERMISSIONS.readRuns, CHECKLIST_PERMISSIONS.createRuns]),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.renderMobileChecklist(request));
    }),
  );

  // Painel de vistorias (aba Vistorias): a mesma permissão da lista por OS; o alcance é resolvido no serviço.
  router.get(
    "/checklist-runs/overview",
    requireChecklistPermission(CHECKLIST_PERMISSIONS.readRuns),
    handleAsyncRoute(async (request, response) => {
      const service = await resolveOverviewService();
      sendResult(response, { data: await service.readOverview(requireTenantContext(request), request.query) });
    }),
  );

  router.get(
    "/checklist-runs/:runId/overview",
    requireChecklistPermission(CHECKLIST_PERMISSIONS.readRuns),
    handleAsyncRoute(async (request, response) => {
      const service = await resolveOverviewService();
      sendResult(response, { data: await service.readRunOverview(requireTenantContext(request), readRouteParam(request.params.runId)) });
    }),
  );

  // A folha impressa da vistoria de OS: mesma permissão e mesmo alcance do detalhe acima.
  router.get(
    "/checklist-runs/:runId/print",
    requireChecklistPermission(CHECKLIST_PERMISSIONS.readRuns),
    handleAsyncRoute(async (request, response) => {
      const service = await resolveOverviewService();
      sendResult(response, { data: await service.readRunPrint(requireTenantContext(request), readRouteParam(request.params.runId)) });
    }),
  );

  // D-CHK-DISPATCH-CREATE — o guincheiro baixa a(s) run(s) pré-criada(s) da OS despachada (server_run_id) para
  // então responder/concluir/assinar. Gated `checklist_runs:read` (que o field_technician passa a ter no PR-A);
  // tenant-scoped. Declarado ANTES das rotas `/mobile/checklist-runs/:runId/...` (path distinto, sem conflito).
  router.get(
    "/mobile/checklist-runs",
    requireChecklistPermission(CHECKLIST_PERMISSIONS.readRuns),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listRunsForWorkOrder(request));
    }),
  );

  router.post(
    "/mobile/checklist-runs",
    requireAnyChecklistPermission([CHECKLIST_PERMISSIONS.createRuns, CHECKLIST_PERMISSIONS.executeCollectionExceptionRuns]),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.createChecklistRun(request));
    }),
  );

  router.patch(
    "/mobile/checklist-runs/:runId",
    requireAnyChecklistPermission([CHECKLIST_PERMISSIONS.updateRuns, CHECKLIST_PERMISSIONS.executeCollectionExceptionRuns, CHECKLIST_PERMISSIONS.executeYardExit]),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.updateChecklistRun(request));
    }),
  );

  router.post(
    "/mobile/checklist-runs/:runId/attachments",
    requireAnyChecklistPermission([CHECKLIST_PERMISSIONS.updateRuns, CHECKLIST_PERMISSIONS.executeCollectionExceptionRuns, CHECKLIST_PERMISSIONS.executeYardExit]),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.createChecklistAttachment(request));
    }),
  );

  router.get(
    "/mobile/checklist-runs/:runId/attachments/:attachmentId/download",
    requireChecklistPermission(CHECKLIST_PERMISSIONS.readRuns),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.downloadChecklistAttachment(request));
    }),
  );

  router.post(
    "/mobile/checklist-runs/:runId/markers",
    requireAnyChecklistPermission([CHECKLIST_PERMISSIONS.updateRuns, CHECKLIST_PERMISSIONS.executeCollectionExceptionRuns, CHECKLIST_PERMISSIONS.executeYardExit]),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.createChecklistMarker(request));
    }),
  );

  // d15colsrv (F2) — grava a justificativa da vistoria de coleta/entrega numa execução já provisionada.
  router.post(
    "/mobile/checklist-runs/:runId/collection-justification",
    requireAnyChecklistPermission([CHECKLIST_PERMISSIONS.updateRuns, CHECKLIST_PERMISSIONS.executeCollectionExceptionRuns]),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.recordCollectionJustification(request));
    }),
  );

  router.post(
    "/mobile/checklist-runs/:runId/complete",
    requireAnyChecklistPermission([CHECKLIST_PERMISSIONS.completeRuns, CHECKLIST_PERMISSIONS.executeCollectionExceptionRuns, CHECKLIST_PERMISSIONS.executeYardExit]),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.completeChecklistRun(request));
    }),
  );

  // CHECKLIST P1 PR-03 (D-CHK-P1-RUN-LIFECYCLE + D-CHK-P1-REOPEN-RBAC) — reabrir vistoria CONCLUÍDA cria uma
  // NOVA versão vinculada (a original nunca é editada). Gate PRÓPRIO `checklist_runs:reopen`: gestão + admins.
  // Deliberadamente NÃO reusa `checklist_runs:update`, que o campo tem — o guincheiro não destrava a própria
  // assinatura. Continua no namespace /mobile/checklist-runs porque é onde vive TODA a superfície de execução
  // (o console web consome as mesmas rotas); a renomeação do namespace é dívida conhecida, não deste PR.
  router.post(
    "/mobile/checklist-runs/:runId/reopen",
    requireChecklistPermission(CHECKLIST_PERMISSIONS.reopenRuns),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.reopenChecklistRun(request));
    }),
  );

  router.get(
    "/mobile/checklist-runs/:runId/comparison",
    requireChecklistPermission(CHECKLIST_PERMISSIONS.readRuns),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.compareChecklistRun(request));
    }),
  );

  router.post(
    "/mobile/checklist-runs/:runId/divergence",
    requireAnyChecklistPermission([CHECKLIST_PERMISSIONS.updateRuns, CHECKLIST_PERMISSIONS.executeCollectionExceptionRuns]),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.registerChecklistDivergence(request));
    }),
  );

  router.post(
    "/mobile/checklist-runs/:runId/acknowledgement-signature",
    requireAnyChecklistPermission([CHECKLIST_PERMISSIONS.acknowledgeRuns, CHECKLIST_PERMISSIONS.executeCollectionExceptionRuns, CHECKLIST_PERMISSIONS.executeYardExit]),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.createAcknowledgementSignature(request));
    }),
  );

  router.post(
    "/mobile/checklist-runs/:runId/acknowledgement",
    requireAnyChecklistPermission([CHECKLIST_PERMISSIONS.acknowledgeRuns, CHECKLIST_PERMISSIONS.executeCollectionExceptionRuns, CHECKLIST_PERMISSIONS.executeYardExit]),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.acknowledgeChecklistRun(request));
    }),
  );

  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  // B-O6R-07b (Ω6R-SEC-004) — EGRESSO ENDURECIDO. Antes: `Content-Type` do que a LINHA dizia (isto é,
  // o que o cliente declarou no upload) + `Content-Disposition: inline`. Agora o tipo é re-derivado dos
  // BYTES no ato do download, e todo arquivo sai como `attachment` — ver serve-verified-file.ts.
  if (result.file) {
    response.status(result.status ?? 200);
    void sendVerifiedFile(response, result.file);
    return;
  }

  if (result.status === 204) {
    response.status(204).send();
    return;
  }

  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}
