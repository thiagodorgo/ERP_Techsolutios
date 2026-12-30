import { lookupReceita, type ReceitaConfig } from "./branch-receita.js";
import type { Readable } from "node:stream";

import { Router, type NextFunction, type Request, type Response } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission, requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { sendVerifiedFile, sendVerifiedLogoFile } from "../evidence/serve-verified-file.js";
import { BranchController, type BranchServiceResolver } from "./branch.controller.js";
import { createDefaultBranchService, LOGO_MAX_BYTES } from "./branch.service.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
  // B-LEG-M12-11b — download do logo: stream entregue pelo egresso endurecido (Ω6R-SEC-004), sem
  // presigned URL nem storage key no payload.
  readonly file?: {
    readonly body: Buffer | Readable;
    readonly fileName: string;
    readonly mimeType: string;
    readonly sizeBytes?: number;
  };
};

export const BRANCH_PERMISSIONS = {
  read: "branches:read",
  create: "branches:create",
  update: "branches:update",
} as const;

export function createBranchRouter(
  resolveService: BranchServiceResolver = createDefaultBranchService,
  config: ReceitaConfig = {},
): Router {
  const router = Router();
  const controller = new BranchController(resolveService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.post(
    "/branches/receita-lookup",
    requirePermission(BRANCH_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const result = await lookupReceita(
        { tenantId: actor.tenantId, userId: actor.userId },
        request.body?.cnpj,
        config,
      );
      await recordRequestAuditBestEffort(request, {
        action: "branch.receita_lookup", resourceType: "branch", resourceId: request.path,
        outcome: result.status === 200 ? "success" : "failure", severity: "info", metadata: {},
      });
      sendResult(response, result);
    }),
  );


  router.get(
    "/branches",
    requirePermission(BRANCH_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );

  router.post(
    "/branches",
    requirePermission(BRANCH_PERMISSIONS.create),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.create(request));
    }),
  );

  router.get(
    "/branches/:branchId",
    requirePermission(BRANCH_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.get(request));
    }),
  );

  router.patch(
    "/branches/:branchId",
    requirePermission(BRANCH_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.update(request));
    }),
  );

  // B-LEG-M12-11b — logo da filial: upload/substituição (PNG/JPG/SVG seguro até 1 MB), prévia autenticada e
  // remoção. Escrita exige branches:update; leitura do binário, membro da organização. O binário vive no
  // storage único de anexos (entity_type 'branch'); a filial guarda só o id do anexo.
  router.post(
    "/branches/:branchId/logo",
    requirePermission(BRANCH_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.uploadLogo(request));
    }),
  );

  router.get(
    "/branches/:branchId/logo",
    requireOrganizationMember,
    handleAsyncRoute(async (request, response) => {
      // Egresso próprio do logo: o SVG seguro sai como image/svg+xml com CSP sem script (emenda item 3');
      // os demais tipos seguem o egresso endurecido de sempre.
      const { file } = await controller.downloadLogo(request);
      response.status(200);
      void sendVerifiedLogoFile(response, file, LOGO_MAX_BYTES);
    }),
  );

  router.get(
    "/branches/logo-by-yard/:yardId",
    requireOrganizationMember,
    handleAsyncRoute(async (request, response) => {
      const { file } = await controller.downloadLogoByYard(request);
      response.status(200);
      void sendVerifiedLogoFile(response, file, LOGO_MAX_BYTES);
    }),
  );

  router.delete(
    "/branches/:branchId/logo",
    requirePermission(BRANCH_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.removeLogo(request));
    }),
  );

  return router;
}

async function requireOrganizationMember(request: Request, response: Response, next: NextFunction): Promise<void> {
  const context = request.tenantContext;
  const reason = !context?.tenantId ? "tenant_required" : context.roles.length === 0 ? "role_required" : null;
  if (reason) {
    await recordRequestAuditBestEffort(request, {
      action: "permission.denied", resourceType: "http_route", resourceId: `${request.method} ${request.path}`,
      outcome: "denied", severity: "warning",
      metadata: { reason, requiredPermissions: [], roles: context?.roles ?? [], permissions: context?.permissions ?? [] },
    });
    response.status(403).json({ error: { code: "FORBIDDEN", reason, message: reason === "role_required" ? "Role is required." : "Tenant context is required." } });
    return;
  }
  next();
}

function sendResult(response: Response, result: ControllerResult): void {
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
