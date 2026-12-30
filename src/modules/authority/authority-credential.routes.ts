import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission, requireGrantedScreen } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { AuthorityCredentialController, type AuthorityCredentialServiceResolver } from "./authority-credential.controller.js";
import { createDefaultAuthorityCredentialService } from "./authority-credential.service.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
};

// Ω5P PR-18a — o PROVISIONAMENTO da credencial da autoridade vive sob a permissão NOVA `authority_credentials:manage`
// (D-Ω5P-AUTH-03). Distribuição: tenant_admin + super_admin/platform_admin (auto pelo filtro não-`platform:` do
// catálogo); NÃO manager/operator/finance/etc — SoD: quem OPERA o pátio não PROVISIONA a autoridade.
const AUTHORITY_CREDENTIAL_SCREEN = "screen:registry.authorityCredentials";

export const AUTHORITY_CREDENTIAL_PERMISSIONS = {
  manage: "authority_credentials:manage",
} as const;

export function createAuthorityCredentialRouter(
  resolveService: AuthorityCredentialServiceResolver = createDefaultAuthorityCredentialService,
): Router {
  const router = Router();
  const controller = new AuthorityCredentialController(resolveService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.get(
    "/authority-credentials",
    requirePermission(AUTHORITY_CREDENTIAL_PERMISSIONS.manage),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );
  router.post(
    "/authority-credentials",
    requirePermission(AUTHORITY_CREDENTIAL_PERMISSIONS.manage),
    requireGrantedScreen(AUTHORITY_CREDENTIAL_SCREEN),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.create(request));
    }),
  );
  router.post(
    "/authority-credentials/:credentialId/access-link",
    requirePermission(AUTHORITY_CREDENTIAL_PERMISSIONS.manage),
    requireGrantedScreen(AUTHORITY_CREDENTIAL_SCREEN),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.sendAccessLink(request));
    }),
  );
  // Verbos dedicados (3 segmentos — não colidem com /authority-credentials nem entre si).
  router.post(
    "/authority-credentials/:credentialId/rotate-password",
    requirePermission(AUTHORITY_CREDENTIAL_PERMISSIONS.manage),
    requireGrantedScreen(AUTHORITY_CREDENTIAL_SCREEN),
    handleAsyncRoute(async (request) => {
      await controller.rotatePassword(request);
    }),
  );
  router.post(
    "/authority-credentials/:credentialId/suspend",
    requirePermission(AUTHORITY_CREDENTIAL_PERMISSIONS.manage),
    requireGrantedScreen(AUTHORITY_CREDENTIAL_SCREEN),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.suspend(request));
    }),
  );
  // B-LEG-M09-02 (A-3) — reativar (SÓ SUSPENDED→ACTIVE; REVOKED é terminal → 409 no serviço).
  router.post(
    "/authority-credentials/:credentialId/reactivate",
    requirePermission(AUTHORITY_CREDENTIAL_PERMISSIONS.manage),
    requireGrantedScreen(AUTHORITY_CREDENTIAL_SCREEN),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.reactivate(request));
    }),
  );
  router.post(
    "/authority-credentials/:credentialId/revoke",
    requirePermission(AUTHORITY_CREDENTIAL_PERMISSIONS.manage),
    requireGrantedScreen(AUTHORITY_CREDENTIAL_SCREEN),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.revoke(request));
    }),
  );
  // B-LEG-M10-01p (D-DONO-1512-Q01-FOTO, rota A) — alterna a permissão de lançar foto. MESMA permissão da criação
  // (authority_credentials:manage), escopo do organização do ator autenticado; id nunca vem de body/query.
  router.post(
    "/authority-credentials/:credentialId/photo-upload",
    requirePermission(AUTHORITY_CREDENTIAL_PERMISSIONS.manage),
    requireGrantedScreen(AUTHORITY_CREDENTIAL_SCREEN),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.photoUpload(request));
    }),
  );

  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}
