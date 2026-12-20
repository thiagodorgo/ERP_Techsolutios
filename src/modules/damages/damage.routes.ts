import { Router, type Response } from "express";

import type { Permission } from "../core-saas/permissions/catalog.js";
import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requireAnyPermission, requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { sendVerifiedFile } from "../evidence/serve-verified-file.js";
import type { ICoreSaasService } from "../core-saas/services/core-saas-service.interface.js";
import { DamageController, type DamageServiceResolver } from "./damage.controller.js";
import { createDefaultDamageService } from "./damage.service.js";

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

export const DAMAGE_PERMISSIONS = {
  read: "damages:read",
  create: "damages:create",
  update: "damages:update",
  // B-FROTA-DANO-APROVACAO (D-DONO-1812-PERMISSOES-LEGADO) — decisão do desconto, só do administrador da
  // organização (por papel `tenant_admin`) ou concessão nominal; bloqueada para plataforma/super/manager.
  decideDiscount: "damages:approve_discount",
} as const satisfies Record<string, Permission>;
const DAMAGE_SCREEN_PERMISSION = "screen:fleet.damages" as const;

export function createDamageRouter(
  coreService: ICoreSaasService,
  resolveService: DamageServiceResolver = () => createDefaultDamageService(coreService),
): Router {
  const router = Router();
  const controller = new DamageController(resolveService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.get(
    "/damages",
    requirePermission(DAMAGE_PERMISSIONS.read),
    requirePermission(DAMAGE_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );

  router.post(
    "/damages",
    requirePermission(DAMAGE_PERMISSIONS.create),
    requirePermission(DAMAGE_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.create(request));
    }),
  );

  router.get(
    "/damages/:damageId",
    requirePermission(DAMAGE_PERMISSIONS.read),
    requirePermission(DAMAGE_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.get(request));
    }),
  );

  router.patch(
    "/damages/:damageId",
    requirePermission(DAMAGE_PERMISSIONS.update),
    requirePermission(DAMAGE_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.update(request));
    }),
  );

  // B-FROTA-DANO-APROVACAO (§4.3) — decisão do desconto: aprova/recusa o valor proposto e, no "cobrar",
  // lança o débito no extrato na MESMA transação. Permissão própria + a tela nominal da Frota.
  router.post(
    "/damages/:damageId/discount-decision",
    requirePermission(DAMAGE_PERMISSIONS.decideDiscount),
    requirePermission(DAMAGE_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.decideDiscount(request));
    }),
  );

  router.get(
    "/damages/:damageId/attachments",
    requirePermission(DAMAGE_PERMISSIONS.read),
    requirePermission(DAMAGE_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listAttachments(request));
    }),
  );

  // Uploading a photo requires the ability to register OR treat a damage.
  router.post(
    "/damages/:damageId/attachments",
    requireAnyPermission([DAMAGE_PERMISSIONS.create, DAMAGE_PERMISSIONS.update]),
    requirePermission(DAMAGE_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.createAttachment(request));
    }),
  );

  router.get(
    "/damages/:damageId/attachments/:attachmentId/download",
    requirePermission(DAMAGE_PERMISSIONS.read),
    requirePermission(DAMAGE_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.downloadAttachment(request));
    }),
  );

  router.delete(
    "/damages/:damageId/attachments/:attachmentId",
    requirePermission(DAMAGE_PERMISSIONS.update),
    requirePermission(DAMAGE_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.deleteAttachment(request));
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
