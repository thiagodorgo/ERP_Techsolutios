import { Router, type Request } from "express";

import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { AccountError } from "./account-preferences.js";
import { getAccountService, type AccountActor, type AccountService } from "./account.service.js";

// B-CONFIGURACOES-USUARIO (F1) — rotas da própria pessoa. Montadas sob /api/v1 com attachAuthenticatedActor() (app.ts),
// logo depois do router de `/me`. Nenhuma aceita id de pessoa ou de organização: os dois vêm do token. Sem token (ou com
// cabeçalho de desenvolvimento), 401. Não pedem permissão: cada pessoa só enxerga e muda o que é dela.

type AccountServiceResolver = () => Promise<AccountService>;

function requireOwnActor(request: Request): AccountActor {
  const actor = request.actor;
  if (!actor?.userId || !actor.tenantId) {
    throw new AccountError(401, "UNAUTHORIZED", "authentication_required", "Authentication required.");
  }
  return { tenantId: actor.tenantId, userId: actor.userId, roles: actor.roles };
}

export function createAccountRouter(resolveService: AccountServiceResolver = getAccountService): Router {
  const router = Router();

  router.get(
    "/me/account",
    handleAsyncRoute(async (request, response) => {
      const actor = requireOwnActor(request);
      const data = await (await resolveService()).getAccount(actor, request.body);
      response.setHeader("Cache-Control", "no-store");
      response.status(200).json({ data });
    }),
  );

  router.get(
    "/me/preferences",
    handleAsyncRoute(async (request, response) => {
      const actor = requireOwnActor(request);
      const data = await (await resolveService()).getPreferences(actor, request.body);
      response.setHeader("Cache-Control", "no-store");
      response.status(200).json({ data });
    }),
  );

  router.patch(
    "/me/preferences",
    handleAsyncRoute(async (request, response) => {
      const actor = requireOwnActor(request);
      const data = await (await resolveService()).patchPreferences(actor, request.body);
      response.setHeader("Cache-Control", "no-store");
      response.status(200).json({ data });
    }),
  );

  return router;
}
