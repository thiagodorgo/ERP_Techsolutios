import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requireAnyPermission, requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { createDefaultLegacyBilledPeriodCheckService } from "./legacy-billed-period-check.service.js";
import { LegacyBilledPeriodCheckController, ReleaseController, type LegacyCheckServiceResolver, type ReleaseServiceResolver } from "./release.controller.js";
import { createDefaultReleaseService } from "./release.service.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
};

// Ω5P PR-10a (D-Ω5P-REL / D-Ω5P-12) — Liberação I5.
// release:process = montar o dossiê (recipient + requirement checks) — gestão+admins (= impound:transition).
// release:approve = ATO DA AUTORIDADE — narrow (tenant_admin+manager como stand-in até o authority-portal Fase 5).
// impound:read  = ler a liberação em curso (leitura ampla, = charging:read).
// Os SALTOS da FSM (start/consume) reusam impound:transition (eixo jurídico já existente) — o release.service é
// quem resolve o gate I5 e dispara a transição via resolveTransition (guardas PURAS SOMADAS em impound.transitions).
export const RELEASE_PERMISSIONS = {
  read: "impound:read",
  process: "release:process",
  approve: "release:approve",
  revert: "release:revert",
  transition: "impound:transition",
} as const;

export function createReleaseRouter(
  resolveService: ReleaseServiceResolver = createDefaultReleaseService,
  resolveCheckService: LegacyCheckServiceResolver = createDefaultLegacyBilledPeriodCheckService,
): Router {
  const router = Router();
  const controller = new ReleaseController(resolveService);
  const legacyCheck = new LegacyBilledPeriodCheckController(resolveCheckService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  // Leitura da liberação em curso (impound:read). Paths de 3/4 segmentos — sem colisão com o router de impound
  // (/impound-processes/:id, .../events, .../verify, .../inspection, .../spot, .../notifications) nem de charging
  // (.../charges, .../charges/statement, .../charges/settle).
  router.get(
    "/impound-processes/:processId/release/legacy-billed-period",
    requirePermission(RELEASE_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.getLegacyBilledPeriod(request));
    }),
  );
  // B-LEG-M03-CONFERENCIA-PELA-LIBERACAO (entrega 1) — quem confere é quem libera e recebe: charging:settle e
  // release:process. O alcance de pátio é do serviço, relido sob a trava; o valor digitado continua fechado a quem não vê a
  // empresa inteira. A fila tem dois segmentos fixos para não cair em /impound-processes/:processId.
  router.get(
    "/impound-processes/legacy-billed-periods/queue",
    requirePermission("charging:settle"), // LEGACY_CHECK_QUEUE_SETTLE
    requirePermission(RELEASE_PERMISSIONS.process), // LEGACY_CHECK_QUEUE_RELEASE
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await legacyCheck.queue(request));
    }),
  );
  // B-LEG-M03-CONFERENCIA-PERIODO (F4) — lote. Mesma permissão do ato individual: quem confere um por um confere o lote.
  router.post(
    "/impound-processes/legacy-billed-periods/batch",
    requirePermission("charging:settle"), // LEGACY_CHECK_BATCH_SETTLE
    requirePermission(RELEASE_PERMISSIONS.process), // LEGACY_CHECK_BATCH_RELEASE
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await legacyCheck.batch(request));
    }),
  );
  router.get(
    "/impound-processes/:processId/release/legacy-billed-period/review",
    requirePermission("charging:settle"), // LEGACY_CHECK_REVIEW_SETTLE
    requirePermission(RELEASE_PERMISSIONS.process), // LEGACY_CHECK_REVIEW_RELEASE
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await legacyCheck.review(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/release/legacy-billed-period",
    requirePermission("charging:settle"), // LEGACY_CHECK_WRITE_SETTLE
    requirePermission(RELEASE_PERMISSIONS.process), // LEGACY_CHECK_WRITE_RELEASE
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await legacyCheck.register(request));
    }),
  );
  router.get(
    "/impound-processes/:processId/release",
    requirePermission(RELEASE_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.get(request));
    }),
  );
  router.get(
    "/impound-processes/:processId/release/term",
    requirePermission(RELEASE_PERMISSIONS.read), // release-term-read
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.getTerm(request));
    }),
  );
  // Salto A — abrir a liberação + freeze (impound:transition dirige a FSM; o gate é resolvido pelo release.service).
  router.post(
    "/impound-processes/:processId/release/start",
    requirePermission(RELEASE_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.start(request));
    }),
  );
  // Dossiê — quem retira + requisitos (release:process).
  router.post(
    "/impound-processes/:processId/release/recipient",
    requirePermission(RELEASE_PERMISSIONS.process),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.setRecipient(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/release/checks",
    requirePermission(RELEASE_PERMISSIONS.process),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.setRequirement(request));
    }),
  );
  // Ato da autoridade (release:approve).
  router.post(
    "/impound-processes/:processId/release/approve",
    requirePermission(RELEASE_PERMISSIONS.approve),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.approve(request));
    }),
  );
  // B-AUTORIZACAO-INTERNA-DESFAZER — a porta abre com qualquer das duas; quem pode o quê é de `mayUndoApproval`, sob a trava.
  router.post(
    "/impound-processes/:processId/release/approve/undo",
    requireAnyPermission([RELEASE_PERMISSIONS.approve, RELEASE_PERMISSIONS.revert]),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.undoApproval(request));
    }),
  );
  // B-LEG-M09-05 — REVOGAR o ato da autoridade (Q3=A: dupla porta release:revert + impound:transition).
  router.post(
    "/impound-processes/:processId/release/revert",
    requirePermission(RELEASE_PERMISSIONS.revert),
    requirePermission(RELEASE_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.revert(request));
    }),
  );
  // Salto B — consumar a liberação (impound:transition).
  router.post(
    "/impound-processes/:processId/release/consume",
    requirePermission(RELEASE_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.consume(request));
    }),
  );
  // Ω5P PR-10b — SAÍDA p/ reparo (art. 271 §2º / D-Ω5P-13). 4 segmentos (release/for-repair/start) — sem colisão com
  // release/start (3 segmentos) nem os demais literais. impound:transition dirige a FSM; o dossiê FOR_REPAIR é montado
  // aqui e a aprovação/recipiente reusam release/approve (release:approve) / release/recipient (release:process).
  router.post(
    "/impound-processes/:processId/release/for-repair/start",
    requirePermission(RELEASE_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.startForRepair(request));
    }),
  );
  // Ω5P PR-10b — RETORNO do reparo (impound:transition). A realocação de vaga usa o endpoint EXISTENTE de vaga.
  router.post(
    "/impound-processes/:processId/release/for-repair/return",
    requirePermission(RELEASE_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.returnFromRepair(request));
    }),
  );
  // B-LEG-M01-06a — transporte da liberação (transportador terceiro + campos) e consulta do
  // transportador autorizado. Ambas release:process; o escopo (pátio do ator) é assertado no
  // service — processo fora do escopo devolve 404 uniforme, sem revelar placa/validade/existência.
  router.post(
    "/impound-processes/:processId/release/transport",
    requirePermission(RELEASE_PERMISSIONS.process),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.setTransport(request));
    }),
  );
  router.get(
    "/impound-processes/:processId/release/carrier-check",
    requirePermission(RELEASE_PERMISSIONS.process),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.carrierCheck(request));
    }),
  );

  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}
