import express, { type ErrorRequestHandler, type Request, type Response } from "express";
import { WEBHOOK_NOT_FOUND_BODY, WEBHOOK_SECRET_HEADERS } from "../subscription-billing/webhooks/subscription-billing.webhook.routes.js";
import { createProviderWebhookRepository } from "./provider-webhook-prisma.repository.js";

export const PROVIDER_WEBHOOK_MOUNT_PATH = "/api/v1/webhooks/providers";
export const PROVIDER_WEBHOOK_SECRET_HEADERS = [...WEBHOOK_SECRET_HEADERS, "stripe-signature"];

function stripProviderWebhookSecretHeaders(request: Request): void {
  for (const name of PROVIDER_WEBHOOK_SECRET_HEADERS) {
    delete request.headers[name];
    delete request.headersDistinct[name];
  }
  for (let index = request.rawHeaders.length - 2; index >= 0; index -= 2) {
    if (PROVIDER_WEBHOOK_SECRET_HEADERS.includes(request.rawHeaders[index]!.toLowerCase())) {
      request.rawHeaders.splice(index, 2);
    }
  }
}

function respondToProviderWebhookError(response: Response, error: unknown): void {
  const status = typeof error === "object" && error !== null && "status" in error ? error.status : undefined;
  if (status === 413) response.status(413).json({ error: "invalid_webhook_body" });
  else response.status(503).json({ error: "temporarily_unavailable" });
}

type Repository = ReturnType<typeof createProviderWebhookRepository>;

async function loadRepository(): Promise<Repository | undefined> {
  const { env } = await import("../../config/env.js");
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return undefined;
  const { prisma } = await import("../../database/prisma.js");
  // 06f — o carregador injeta o CONSUMIDOR FINANCEIRO: o recibo global do evento aceito nasce dentro
  // da transação do envelope e a reconciliação (reconsulta → baixa única → distribuição) segue na fila.
  const { createProviderWebhookFinancialConsumer } = await import("./provider-webhook.financial.js");
  return createProviderWebhookRepository(prisma, undefined, createProviderWebhookFinancialConsumer());
}

export function createProviderWebhookRouter(repository = loadRepository) {
  const router = express.Router();
  const rawBody = express.raw({ type: () => true, limit: "256kb", inflate: false });

  router.use((req, res) => {
    const rawSignature = req.headers["stripe-signature"];
    const signature = typeof rawSignature === "string" ? rawSignature : undefined;
    stripProviderWebhookSecretHeaders(req);
    const routeKey = /^\/([0-9a-f]{64})\/?$/.exec(req.path)?.[1];
    if (req.method !== "POST" || !routeKey) {
      res.status(404).json(WEBHOOK_NOT_FOUND_BODY);
      return;
    }
    void (async () => {
      try {
        const store = await repository();
        const route = await store?.findRoute(routeKey);
        if (!store || !route) {
          res.status(404).json(WEBHOOK_NOT_FOUND_BODY);
          return;
        }
        await new Promise<void>((resolve, reject) => {
          rawBody(req, res, (error?: unknown) => error ? reject(error) : resolve());
        });
        const status = await store.record(route, routeKey, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), signature);
        if (status === 404) res.status(404).json(WEBHOOK_NOT_FOUND_BODY);
        else if (status === 503) res.status(503).json({ error: "temporarily_unavailable" });
        else if (status === 401) res.status(401).end();
        else res.status(200).json({});
      } catch (error) {
        respondToProviderWebhookError(res, error);
      }
    })();
  });

  const providerWebhookErrorBoundary: ErrorRequestHandler = (error, _req, res, _next) => {
    respondToProviderWebhookError(res, error);
  };
  router.use(providerWebhookErrorBoundary);

  return router;
}
