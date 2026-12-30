import { Router, type NextFunction, type Request, type Response } from "express";

import { createPersistentRbacContextMiddleware, type PersistentAuthorizationResolver } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission, requireScreen, usesProcessDetailForLegacyPayoutHistory } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import type { Permission } from "../core-saas/permissions/catalog.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { sendVerifiedFile } from "../evidence/serve-verified-file.js";
import { FINANCIAL_ARCHIVE_SCREEN_PARAM } from "../navigation/screen-access.registry.js";
import { rejectPlatformIdentities } from "../payouts/payout-platform-identity.js";
import { LegacyArchiveController, type LegacyArchiveServiceResolver } from "./legacy-archive.controller.js";
import { LegacyArchivePromotionController, type LegacyArchivePromotionServiceResolver } from "./legacy-archive-promotion.controller.js";
import { LEGACY_ARCHIVE_SCREENS, type LegacyArchiveScreen } from "./legacy-archive.validators.js";
import { LegacyPayoutHistoryController, type LegacyPayoutHistoryServiceResolver } from "./legacy-payout-history.controller.js";

export const LEGACY_ARCHIVE_PERMISSIONS = {
  read: "legacy_archive:read",
  readFinancial: "legacy_archive:read_financial",
  export: "legacy_archive:export",
  promote: "legacy_archive:promote",
  yard: "legacy_archive:read_yard",
  people: "legacy_archive:read_people",
  access_log: "legacy_archive:read_access_log",
  media: "legacy_archive:read_media",
} as const satisfies Record<string, Permission>;

type ControllerResult = { readonly status?: number; readonly data?: unknown; readonly meta?: unknown; readonly error?: unknown; readonly file?: { readonly body: Buffer | NodeJS.ReadableStream; readonly fileName: string; readonly sizeBytes?: number } };

export function createLegacyArchiveRouter(resolveService?: LegacyArchiveServiceResolver, resolvePromotionService?: LegacyArchivePromotionServiceResolver, resolvePayoutHistory?: LegacyPayoutHistoryServiceResolver, resolveAuthorization?: PersistentAuthorizationResolver): Router {
  const router = Router();
  const controller = new LegacyArchiveController(resolveService);
  const promotionController = new LegacyArchivePromotionController(resolvePromotionService);
  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware(resolveAuthorization ? { resolveAuthorization } : {}));

  const requireRead = requirePermission(LEGACY_ARCHIVE_PERMISSIONS.read);
  const readGates = [requireRead, requireLegacyArchiveScreenPermission];
  const requireProjectionYard = requirePermission(LEGACY_ARCHIVE_PERMISSIONS.yard);
  const requireProjectionFinancial = requirePermission(LEGACY_ARCHIVE_PERMISSIONS.readFinancial);
  const projectionReadGates = [requireRead, (request: Request, response: Response, next: NextFunction) => {
    if (request.query.screen === FINANCIAL_ARCHIVE_SCREEN_PARAM) {
      void requireProjectionYard(request, response, () => {
        void requireProjectionFinancial(request, response, next);
      });
      return;
    }
    requireLegacyArchiveScreenPermission(request, response, next);
  }];
  router.get("/legacy-archive/records", ...projectionReadGates, handleAsyncRoute(async (request, response) => sendResult(response, await controller.list(request))));
  // B-LEG-M11-08b-0 — os números do recorte numa resposta só (mesmos portões da lista: `read` + a chave da tela).
  router.get("/legacy-archive/summary", ...projectionReadGates, handleAsyncRoute(async (request, response) => sendResult(response, await controller.summary(request))));
  // B-LEG-M02-15b-fix (PR-2) — 13ª rota: contadores por origem (query exata), sem a chave de tela.
  router.get("/legacy-archive/media-counters", requirePermission(LEGACY_ARCHIVE_PERMISSIONS.read),
    requirePermission(LEGACY_ARCHIVE_PERMISSIONS.yard), handleAsyncRoute(async (request, response) => sendResult(response, await controller.mediaCounters(request))));
  router.get("/legacy-archive/records/:recordId", ...readGates, handleAsyncRoute(async (request, response) => sendResult(response, await controller.get(request))));
  const recordMediaGates = [...readGates, requirePermission(LEGACY_ARCHIVE_PERMISSIONS.media)];
  router.get("/legacy-archive/records/:recordId/attachments", ...recordMediaGates, handleAsyncRoute(async (request, response) => sendResult(response, await controller.listAttachments(request))));
  router.get("/legacy-archive/records/:recordId/attachments/:attachmentId/file", ...recordMediaGates, handleAsyncRoute(async (request, response) => sendResult(response, await controller.downloadAttachment(request))));
  // B-LEG-M05-04a — repasse gravado pelo sistema antigo: só leitura, com as três chaves do arquivo financeiro. O dado é da
  // organização: identidade da plataforma para aqui, mesmo com as chaves.
  const payoutHistory = new LegacyPayoutHistoryController(resolvePayoutHistory);
  const payoutHistoryGates = [
    rejectPlatformIdentities,
    requirePermission(LEGACY_ARCHIVE_PERMISSIONS.read),
    requirePermission(LEGACY_ARCHIVE_PERMISSIONS.yard),
    requirePermission(LEGACY_ARCHIVE_PERMISSIONS.readFinancial),
  ];
  const requirePayoutScreen = requireScreen("screen:finance.payouts");
  const requireProcessDetailScreen = requireScreen("screen:patios.processDetail", usesProcessDetailForLegacyPayoutHistory);
  const requireProcessRead = requirePermission("impound:read");
  router.get("/legacy-archive/payouts", ...payoutHistoryGates,
    requireScreen("screen:finance.payouts", (request) => !usesProcessDetailForLegacyPayoutHistory(request)),
    requireProcessDetailScreen,
    (request, response, next) => {
      if (usesProcessDetailForLegacyPayoutHistory(request)) return requireProcessRead(request, response, next);
      next();
    },
    handleAsyncRoute(async (request, response) => sendResult(response, await payoutHistory.list(request))));
  router.get("/legacy-archive/payouts/:groupId", ...payoutHistoryGates, requirePayoutScreen,
    handleAsyncRoute(async (request, response) => sendResult(response, await payoutHistory.get(request))));
  // B-LEG-M02-15c — vistorias antigas vinculadas ao processo: as chaves do acervo + a do processo, somente
  // leitura. O alcance de organização e pátio é resolvido no serviço, antes de ler o mapa histórico.
  const m02ProcessGates = [requirePermission(LEGACY_ARCHIVE_PERMISSIONS.read), requirePermission(LEGACY_ARCHIVE_PERMISSIONS.yard), requirePermission("impound:read")];
  router.get("/legacy-archive/processes/:processId/inspections", ...m02ProcessGates,
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.listProcessInspections(request))));
  const m02MediaGates = [...m02ProcessGates, requirePermission(LEGACY_ARCHIVE_PERMISSIONS.media)];
  router.get("/legacy-archive/processes/:processId/media", ...m02MediaGates,
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.listProcessMedia(request))));
  router.get("/legacy-archive/processes/:processId/media/:attachmentId/file", ...m02MediaGates,
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.downloadProcessMedia(request))));
  router.get(
    "/legacy-archive/export",
    requirePermission(LEGACY_ARCHIVE_PERMISSIONS.read),
    requirePermission(LEGACY_ARCHIVE_PERMISSIONS.export),
    requireLegacyArchiveScreenPermission,
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.export(request))),
  );
  // B-LEILAO-ENVIO-E-RETORNO FA1 — fotos do sistema antigo no dossiê do processo. A permissão e o recorte são os das fotos
  // da vistoria de hoje; não é a tela do acervo, por isso não pede as chaves dele.
  router.get("/impound-processes/:processId/legacy-photos", requirePermission("impound:read"), handleAsyncRoute(async (request, response) => sendResult(response, await controller.listProcessPhotos(request))));
  router.get("/impound-processes/:processId/legacy-photos/:photoId/file", requirePermission("impound:read"), handleAsyncRoute(async (request, response) => sendResult(response, await controller.downloadProcessPhoto(request))));
  // O leitor permanece GET-only. O pedido é um ato do fluxo durável de aprovações, sob /approvals.
  router.post(
    "/approvals/legacy-archive-exports",
    requirePermission(LEGACY_ARCHIVE_PERMISSIONS.read),
    requirePermission(LEGACY_ARCHIVE_PERMISSIONS.export),
    requireLegacyArchiveScreenPermission,
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.requestExportApproval(request))),
  );
  // B-LEG-M14-03P — o leitor continua GET-only: a promoção é POST separado, com as chaves de leitura,
  // ação, destino (`impound:create`) e tela; a decisão mora no fluxo durável de aprovações
  // (outro administrador). A execução cria processo NOVO no domínio vivo; nunca edita o histórico.
  const promotionGates = [
    requirePermission(LEGACY_ARCHIVE_PERMISSIONS.read),
    requirePermission(LEGACY_ARCHIVE_PERMISSIONS.promote),
    requirePermission("impound:create"),
    requireLegacyArchiveScreenPermission,
  ];
  router.post(
    "/approvals/legacy-archive-promotions",
    ...promotionGates,
    handleAsyncRoute(async (request, response) => sendResult(response, await promotionController.requestApproval(request))),
  );
  router.post(
    "/legacy-archive/records/:recordId/promotions",
    ...promotionGates,
    handleAsyncRoute(async (request, response) => sendResult(response, await promotionController.execute(request))),
  );
  return router;
}

function requireLegacyArchiveScreenPermission(request: Request, response: Response, next: NextFunction): void {
  const candidate = request.method === "POST" && request.body && typeof request.body === "object"
    ? (request.body as Record<string, unknown>).screen
    : request.query.screen;
  if (typeof candidate !== "string" || !LEGACY_ARCHIVE_SCREENS.includes(candidate as LegacyArchiveScreen)) {
    response.status(400).json({ error: { code: "LEGACY_ARCHIVE_INVALID_REQUEST", reason: "screen_invalid", message: "A tela do arquivo é obrigatória." } });
    return;
  }
  const permission = LEGACY_ARCHIVE_PERMISSIONS[candidate as LegacyArchiveScreen];
  void requirePermission(permission)(request, response, next);
}

function sendResult(response: Response, result: ControllerResult): void {
  if (result.file) {
    response.status(result.status ?? 200);
    void sendVerifiedFile(response, result.file);
    return;
  }
  if (result.error) {
    response.status(result.status ?? 500).json({ error: result.error });
    return;
  }
  response.status(result.status ?? 200).json({ data: result.data, ...(result.meta === undefined ? {} : { meta: result.meta }) });
}
