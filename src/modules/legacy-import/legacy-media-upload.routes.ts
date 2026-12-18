// B-GRV-MIGRACAO-MIDIA (B-GRV-M14-01C, F4) — 5 rotas privadas do envio da virada, sob a organização do ator.
// Ordem dos portões (Emenda 2, item 1): contexto de organização → RBAC persistente → permissão dedicada
// `legacy_import:media_upload` → papel `tenant_admin` (decisoes-dono.md:1742: rota só do administrador da organização).
// O par permissão + papel mantém fora manager, finance, auditor, support e os admins de plataforma, inclusive com
// grant individual `allow` ou papel misto (o born-block tira a chave de super_admin/platform_admin).

import { Router, type Response } from "express";

import {
  createPersistentRbacContextMiddleware,
  type PersistentAuthorizationResolver,
} from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission, requireRole } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import {
  LegacyMediaUploadController,
  type LegacyMediaUploadServiceResolver,
} from "./legacy-media-upload.controller.js";
import { LEGACY_MEDIA_UPLOAD_PERMISSION } from "./legacy-media-upload.types.js";

export { LEGACY_MEDIA_UPLOAD_PERMISSION };

export type LegacyMediaUploadRouterOptions = {
  /** Só para teste: resolvedor de autorização persistente injetado (o padrão é o do banco em modo prisma). */
  readonly resolveAuthorization?: PersistentAuthorizationResolver;
};

const BASE = "/legacy-import/media-uploads";

export function createLegacyMediaUploadRouter(
  resolveService?: LegacyMediaUploadServiceResolver,
  options: LegacyMediaUploadRouterOptions = {},
): Router {
  const router = Router();
  const controller = new LegacyMediaUploadController(resolveService);
  const gates = [
    requirePermission(LEGACY_MEDIA_UPLOAD_PERMISSION),
    requireRole("tenant_admin"),
  ];
  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware(
    options.resolveAuthorization ? { resolveAuthorization: options.resolveAuthorization } : {},
  ));
  router.post(BASE, ...gates, handleAsyncRoute(async (request, response) => send(response, await controller.reserve(request))));
  router.get(`${BASE}/:uploadId`, ...gates, handleAsyncRoute(async (request, response) => send(response, await controller.status(request))));
  router.post(
    `${BASE}/:uploadId/parts/:partNumber/presign`,
    ...gates,
    handleAsyncRoute(async (request, response) => send(response, await controller.presign(request))),
  );
  router.post(`${BASE}/:uploadId/complete`, ...gates, handleAsyncRoute(async (request, response) => send(response, await controller.complete(request))));
  router.post(`${BASE}/:uploadId/abort`, ...gates, handleAsyncRoute(async (request, response) => send(response, await controller.abort(request))));
  return router;
}

function send(response: Response, result: { readonly data: unknown }): void {
  // Resposta privada (a URL assinada só aparece no presign): nunca em cache intermediário.
  response.setHeader("Cache-Control", "no-store");
  response.status(200).json(result);
}
