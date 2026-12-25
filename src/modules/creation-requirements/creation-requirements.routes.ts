// F1 (R0) — `GET /creation-requirements`: leitura do registro ÚNICO de critérios de criação.
//
// Configuração global da organização, SEM dado de tenant e SEM chave de permissão nova (`reach: *` no
// yard-areas, classe DA_ORGANIZACAO). Montada em `src/app.ts` com `attachAuthenticatedActor()`, como o
// router de conta da própria pessoa.
import { Router, type Request } from "express";

import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { listCreationRequirements } from "./creation-requirements.js";

function requireOrganizationActor(request: Request): { tenantId: string; userId: string } {
  const actor = request.actor;
  if (!actor?.userId || !actor.tenantId) {
    throw {
      statusCode: 401,
      code: "UNAUTHORIZED",
      reason: "authentication_required",
      message: "Authentication required.",
    } as never;
  }
  if (actor.tenantId === "platform") {
    throw {
      statusCode: 403,
      code: "FORBIDDEN",
      reason: "platform_actor_on_tenant_route",
      message: "A sessão de plataforma não lê o registro de cadastros da organização.",
    } as never;
  }
  return { tenantId: actor.tenantId, userId: actor.userId };
}

export function createCreationRequirementsRouter(): Router {
  const router = Router();

  router.get(
    "/creation-requirements",
    handleAsyncRoute(async (request, response) => {
      requireOrganizationActor(request);
      response.setHeader("Cache-Control", "no-store");
      response.status(200).json(listCreationRequirements());
    }),
  );

  return router;
}