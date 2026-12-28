import { Router, type Request } from "express";

import { isMultipartAttachmentRequest, parseMultipartAttachmentRequest } from "../attachments/attachment.storage.js";
import { handleAsyncRoute, readRouteParam } from "../core-saas/routes/http.js";
import { sendVerifiedFile } from "../evidence/serve-verified-file.js";
import { readOwnPhone } from "./account-phone.js";
import { getAccountPhotoService, type AccountPhotoService } from "./account-photo.js";
import { getAccountSessionsService, type AccountSessionActor, type AccountSessionsService } from "./account-sessions.js";
import { AccountError } from "./account-preferences.js";
import { getAccountService, type AccountService } from "./account.service.js";
import { getPersonalDataService, type PersonalDataService } from "./personal-data.service.js";

// B-CONFIGURACOES-USUARIO (F1 e F2) — rotas da própria pessoa. Montadas sob /api/v1 com attachAuthenticatedActor() (app.ts),
// logo depois do router de `/me`. Nenhuma aceita id de pessoa ou de organização: os dois vêm do token. Sem token (ou com
// cabeçalho de desenvolvimento), 401. Não pedem permissão: cada pessoa só enxerga e muda o que é dela.

type AccountServiceResolver = () => Promise<AccountService>;

export type AccountRouterOptions = {
  readonly resolvePersonalDataService?: () => Promise<Pick<PersonalDataService, "patch">>;
  readonly resolvePhotoService?: () => Promise<AccountPhotoService>;
  readonly resolveSessionsService?: () => Promise<AccountSessionsService>;
};

function requireOwnActor(request: Request): AccountSessionActor {
  const actor = request.actor;
  if (!actor?.userId || !actor.tenantId) {
    throw new AccountError(401, "UNAUTHORIZED", "authentication_required", "Authentication required.");
  }
  return { tenantId: actor.tenantId, userId: actor.userId, roles: actor.roles, ...(actor.sessionId ? { sessionId: actor.sessionId } : {}) };
}

export function createAccountRouter(
  resolveService: AccountServiceResolver = getAccountService,
  options: AccountRouterOptions = {},
): Router {
  const router = Router();
  const resolvePhotoService = options.resolvePhotoService ?? getAccountPhotoService;
  const resolveSessionsService = options.resolveSessionsService ?? getAccountSessionsService;

  router.patch(
    "/users/me/personal-data",
    handleAsyncRoute(async (request, response) => {
      const actor = requireOwnActor(request);
      const service = await (options.resolvePersonalDataService ?? getPersonalDataService)();
      const data = await service.patch(actor, request.body);
      response.setHeader("Cache-Control", "no-store");
      response.status(200).json({ data });
    }),
  );

  router.get(
    "/me/phone",
    handleAsyncRoute(async (request, response) => {
      const actor = requireOwnActor(request);
      const data = await readOwnPhone(actor);
      response.setHeader("Cache-Control", "no-store");
      response.status(200).json({ data });
    }),
  );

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

  router.get(
    "/me/photo",
    handleAsyncRoute(async (request, response) => {
      const actor = requireOwnActor(request);
      const file = await (await resolvePhotoService()).read(actor);
      response.status(200);
      await sendVerifiedFile(response, file);
    }),
  );

  router.post(
    "/me/photo",
    handleAsyncRoute(async (request, response) => {
      const actor = requireOwnActor(request);
      if (!isMultipartAttachmentRequest(request)) {
        throw new AccountError(400, "BAD_REQUEST", "multipart_required", "Envie a foto como arquivo.");
      }
      const upload = await parseMultipartAttachmentRequest(request);
      await (await resolvePhotoService()).replace(actor, { buffer: upload.file.buffer, mimeType: upload.file.mimeType });
      response.setHeader("Cache-Control", "no-store");
      response.status(201).json({ data: { hasPhoto: true } });
    }),
  );

  router.delete(
    "/me/photo",
    handleAsyncRoute(async (request, response) => {
      const actor = requireOwnActor(request);
      await (await resolvePhotoService()).remove(actor);
      response.status(204).send();
    }),
  );

  router.get(
    "/me/security",
    handleAsyncRoute(async (request, response) => {
      const actor = requireOwnActor(request);
      const data = await (await resolveService()).getSecurity(actor, request.body);
      response.setHeader("Cache-Control", "no-store");
      response.status(200).json({ data });
    }),
  );

  router.get(
    "/me/sessions",
    handleAsyncRoute(async (request, response) => {
      const actor = requireOwnActor(request);
      const data = await (await resolveSessionsService()).list(actor);
      response.setHeader("Cache-Control", "no-store");
      response.status(200).json({ data });
    }),
  );

  router.post(
    "/me/sessions/revoke-others",
    handleAsyncRoute(async (request, response) => {
      const actor = requireOwnActor(request);
      await (await resolveSessionsService()).revokeOthers(actor);
      response.status(200).json({ data: { revoked: true } });
    }),
  );

  router.post(
    "/me/sessions/:id/revoke",
    handleAsyncRoute(async (request, response) => {
      const actor = requireOwnActor(request);
      await (await resolveSessionsService()).revokeOne(actor, readRouteParam(request.params.id));
      response.status(200).json({ data: { revoked: true } });
    }),
  );

  return router;
}
