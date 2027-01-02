import type { Writable } from "node:stream";

import cors from "cors";
import express, { type Express, type RequestHandler, type Router } from "express";
import helmet from "helmet";
import { createHttpLogger, createLogger } from "./infra/logging/logger.js";
import { installFinalErrorHandler } from "./infra/http/final-error-handler.js";
import { webhookClientIp } from "./infra/http/client-ip.js";

import { env } from "./config/env.js";
import { createAuthorityMobileRouter, createAuthorityPortalRouter } from "./modules/authority/index.js";
import { EXTERNAL_CREDENTIAL_HEADER } from "./modules/external-vehicle-status/external-status.auth.js";
import { createExternalStatusRouter } from "./modules/external-vehicle-status/external-status.routes.js";
import { createOwnerPortalRouter } from "./modules/owner-portal/index.js";
import { createDefaultAuctioneerLinkRouter } from "./modules/auction/auction-lot-public.routes.js";

// Ω5P PR-16 (D-Ω5P-PORTAL-01) — o portal PÚBLICO é um app EXPRESS DISTINTO do core (src/app.ts): helmet/CORS
// PRÓPRIOS, porta própria (PORTAL_PORT), DTOs próprios, SEM attachAuthenticatedActor, SEM nada sob /api/v1.
// Deployável como container separado (builds/BFFs isolados — D-Ω5P-11). Modelo de ameaças ESTUDO §7:
//   - NENHUM reuso de sessão/cookie/JWT do ERP: não há middleware de auth aqui; a sessão do portal é jose com
//     secret próprio (PORTAL_SESSION_SECRET), emitida DENTRO do BFF.
//   - CORS próprio com gate de produção (env.ts) que rejeita vazio/curinga; sem `credentials:true` (posse, não
//     cookie).
//   - X-Robots-Tag: noindex — a superfície pública NÃO é indexável (anti-descoberta).
//   - IP comes from the same bounded-hop reader as ERP authentication. The portal listener must have
//     a single ingress chain, enforced by the load balancer (see deployment guide).
export function createPortalApp(
  options: {
    ownerRouter?: Router;
    authorityRouter?: Router;
    auctioneerRouter?: Router;
    authorityMobileRouter?: Router;
    externalRouter?: Router;
    logDestination?: Writable;
  } = {},
): Express {
  const app = express();

  if (env.NODE_ENV === "production" && env.PORTAL_TRUSTED_PROXY_HOPS === 0) {
    createLogger().warn("Portal proxy hops are zero; keep public ingress closed until configured.");
  }
  app.use((request, _response, next) => {
    const ip = webhookClientIp(request, env.PORTAL_TRUSTED_PROXY_HOPS);
    Object.defineProperty(request, "ip", { configurable: true, value: ip });
    next();
  });

  app.use(helmet());
  const privateResponse: RequestHandler = (_request, response, next) => {
    response.setHeader("Cache-Control", "private, no-store");
    next();
  };
  app.use("/portal/v1/authority", privateResponse);
  app.use("/portal/v1/authority-mobile", privateResponse);
  // CORS do PORTAL (independente do core). Vazio (dev/test) → reflete a origem; produção → allowlist do env.ts.
  const corsOrigin = env.PORTAL_CORS_ORIGINS.length > 0 ? env.PORTAL_CORS_ORIGINS : true;
  // O portal da autoridade pode ficar em outro endereço: a sessão vai em Authorization (sem cookie, sem credentials), o envio
  // de foto e documento usa Content-Type, e o nome do arquivo baixado vem em Content-Disposition.
  app.use("/portal/v1/authority", cors({
    origin: corsOrigin,
    methods: ["GET", "POST"],
    allowedHeaders: ["Authorization", "Content-Type"],
    exposedHeaders: ["Content-Disposition"],
    maxAge: 600,
  }));
  app.use(cors({ origin: corsOrigin }));
  const noIndex: RequestHandler = (_request, response, next) => {
    response.setHeader("X-Robots-Tag", "noindex, nofollow");
    next();
  };
  const notFound: RequestHandler = (_request, response) => {
    response.status(404).json({ error: { code: "NOT_FOUND", message: "Route not found." } });
  };
  const httpLogger = createHttpLogger({
    redact: ["req.headers.authorization", "req.headers.cookie", `req.headers["${EXTERNAL_CREDENTIAL_HEADER}"]`],
    requestPathRedactor: (requestPath) => {
      if (/^\/portal\/v1\/external(?:\/|$)/i.test(requestPath)) {
        return /^\/portal\/v1\/external\/vehicle-status\/?$/i.test(requestPath)
          ? "/portal/v1/external/vehicle-status"
          : "/portal/v1/external/:path";
      }
      return requestPath.replace(/(\/portal\/v1\/auctioneer\/links\/)[^/]+/, "$1:envelope");
    },
  }, { destination: options.logDestination });

  // A consulta externa autentica e consome a cota antes de acionar seu parser local.
  app.use("/portal/v1/external", noIndex, httpLogger, options.externalRouter ?? createExternalStatusRouter(), notFound);

  // Os demais portais mantêm o parser compartilhado de corpos pequenos.
  app.use(express.json({ limit: "16kb" }));
  app.use(noIndex);
  app.use(httpLogger);

  app.use("/portal/v1/owner", options.ownerRouter ?? createOwnerPortalRouter());
  // Ω5P PR-18a — 2º BFF ISOLADO (authority-portal): login anti-brute-force da autoridade credenciada. Aditivo — o
  // ownerRouter segue intacto. MESMO app Express (helmet/CORS/noindex compartilhados), rotas próprias, sessão JWE
  // com secret PRÓPRIO (PORTAL_AUTHORITY_SESSION_SECRET). NUNCA sob /api/v1, NUNCA reusa auth do ERP.
  app.use("/portal/v1/authority", options.authorityRouter ?? createAuthorityPortalRouter());
  app.use("/portal/v1/auctioneer", options.auctioneerRouter ?? createDefaultAuctioneerLinkRouter());
  // B-APP-AUTORIDADE R2 — superfície móvel isolada do app ERP. O wiring real injeta o mesmo serviço usado pelo
  // login único; sem segredo/getter, o roteador permanece fechado.
  app.use(
    "/portal/v1/authority-mobile",
    options.authorityMobileRouter ?? createAuthorityMobileRouter(undefined),
  );

  app.use(notFound);

  installFinalErrorHandler(app, createLogger());
  return app;
}
