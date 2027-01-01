import { Router, type NextFunction, type Request, type Response } from "express";

import { env } from "../../config/env.js";
import { purchaseQuoteShareIpHash } from "../auth/services/anonymous-login.service.js";
import { InMemoryTokenBucketStore, TokenBucket } from "../portal-shared/token-bucket.js";
import { apiClientIp } from "../../infra/http/client-ip.js";
import { rateLimitAddress } from "../../infra/http/rate-limit-address.js";

import {
  createPersistentRbacContextMiddleware,
  type PersistentAuthorizationResolver,
} from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission, requireGrantedScreen } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute, readRouteParam } from "../core-saas/routes/http.js";
import { CutoverInProgress } from "../legacy-import/cutover-work.js";
import { PurchaseQuoteController, type PurchaseQuoteServiceResolver } from "./purchase-quote.controller.js";
import { createDefaultPurchaseQuoteService } from "./purchase-quote.service.js";
import { PURCHASE_QUOTE_PERMISSIONS } from "./purchase-quote.types.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
};

export type PurchaseQuoteRouterOptions = {
  readonly resolveService?: PurchaseQuoteServiceResolver;
  readonly resolveAuthorization?: PersistentAuthorizationResolver;
};

// B-FROTA-COMPRAS fatia (b): as três chaves nascem BLOQUEADAS (fora de todo papel); sem a chave, 403 antes do serviço.
export function createPurchaseQuoteRouter(options: PurchaseQuoteRouterOptions = {}): Router {
  const router = Router();
  const controller = new PurchaseQuoteController(options.resolveService ?? createDefaultPurchaseQuoteService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware(options.resolveAuthorization ? { resolveAuthorization: options.resolveAuthorization } : {}));
  // Cotações tem tela própria; a negação individual fecha suas operações.
  router.use("/purchase-quotes", requireGrantedScreen("screen:fleet.purchase-quotes"));

  router.get(
    "/purchase-quotes",
    requirePermission(PURCHASE_QUOTE_PERMISSIONS.read),
    requirePermission("screen:fleet.purchase-quotes"),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );

  router.post(
    "/purchase-quotes",
    requirePermission(PURCHASE_QUOTE_PERMISSIONS.create),
    requirePermission("screen:fleet.purchase-quotes"),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.create(request));
    }),
  );

  router.get(
    "/purchase-quotes/:quoteId",
    requirePermission(PURCHASE_QUOTE_PERMISSIONS.read),
    requirePermission("screen:fleet.purchase-quotes"),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.get(request));
    }),
  );

  router.patch(
    "/purchase-quotes/:quoteId",
    requirePermission(PURCHASE_QUOTE_PERMISSIONS.create),
    requirePermission("screen:fleet.purchase-quotes"),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.update(request));
    }),
  );

  router.post(
    "/purchase-quotes/:quoteId/approve",
    requirePermission(PURCHASE_QUOTE_PERMISSIONS.approve),
    requirePermission("screen:fleet.purchase-quotes"),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.approve(request));
    }),
  );

  router.post(
    "/purchase-quotes/:quoteId/reject",
    requirePermission(PURCHASE_QUOTE_PERMISSIONS.approve),
    requirePermission("screen:fleet.purchase-quotes"),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.reject(request));
    }),
  );

  router.post(
    "/purchase-quotes/:quoteId/share",
    requirePermission(PURCHASE_QUOTE_PERMISSIONS.share),
    requirePermission("screen:fleet.purchase-quotes"),
    handleAsyncRoute(async (request, response) => {
      response.set("Cache-Control", "no-store");
      sendResult(response, await controller.share(request));
    }),
  );

  router.post(
    "/purchase-quotes/:quoteId/share/revoke",
    requirePermission(PURCHASE_QUOTE_PERMISSIONS.share),
    requirePermission("screen:fleet.purchase-quotes"),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.revokeShare(request));
    }),
  );

  return router;
}

const SHARE_NOT_FOUND = { error: { code: "PURCHASE_QUOTE_SHARE_NOT_FOUND", reason: "not_found", message: "Link de cotação não encontrado." } };

// Montado ANTES do logger, autenticadores e gate de módulos: o token no path nunca chega a eles.
// Também captura erros locais (inclusive URI malformada), sem repassar o path ou erro ao logger global.
export function createPublicPurchaseQuoteShareRouter(
  resolveService: PurchaseQuoteServiceResolver = createDefaultPurchaseQuoteService,
  trustedProxyHops = env.BILLING_WEBHOOK_TRUSTED_PROXY_HOPS,
): Router {
  const router = Router();
  const bucket = new TokenBucket(new InMemoryTokenBucketStore(), { capacity: 30, refillTokens: 30, refillIntervalMs: 5 * 60 * 1000 });
  router.use((request, response, next) => {
    response.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    const ip = rateLimitAddress(apiClientIp(request, trustedProxyHops, env.EDGE_ORIGIN_SECRET));
    const remoteHash = purchaseQuoteShareIpHash(ip);
    response.locals.shareRemoteHash = remoteHash;
    const now = Date.now();
    if (!bucket.wouldAllow(remoteHash, now)) {
      response.status(429).json({ error: { code: "RATE_LIMITED", message: "Muitas tentativas. Tente novamente mais tarde." } });
      return;
    }
    bucket.consume(remoteHash, now);
    // HEAD é sondagem, não deve consumir o link.
    if (request.method === "HEAD") { response.status(404).end(); return; }
    next();
  });
  router.get("/:token", async (request, response) => {
    try {
      const token = readRouteParam(request.params.token);
      const snapshot = await (await resolveService()).consumeShare(token, response.locals.shareRemoteHash as string);
      if (!snapshot) { response.status(404).json(SHARE_NOT_FOUND); return; }
      // A abertura já foi consumida. Express send/json pode trocar o 200 por 304 e suprimir o corpo.
      response.status(200).type("json").end(JSON.stringify({ data: snapshot }));
    } catch (error) {
      if (error instanceof CutoverInProgress) {
        response.status(409).json({ error: { code: "CONFLICT", reason: error.reason, message: "Virada em andamento." } });
        return;
      }
      response.status(500).json({ error: { code: "INTERNAL_SERVER_ERROR", reason: "unknown_error", message: "Unexpected error." } });
    }
  });
  router.use((_request, response) => { response.status(404).json(SHARE_NOT_FOUND); });
  router.use((_error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    response.status(404).json(SHARE_NOT_FOUND);
  });
  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}
