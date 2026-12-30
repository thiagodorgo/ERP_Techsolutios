import { timingSafeEqual } from "node:crypto";
import express, { Router, type Request, type RequestHandler, type Response } from "express";

import { env } from "../../config/env.js";
import { createLogger } from "../../infra/logging/logger.js";
import { hashOpaqueValue } from "../auth/services/account-security.crypto.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { containSourceFailure, pipeFileToResponse } from "../evidence/serve-verified-file.js";
import type { CutoverAdmission } from "../legacy-import/cutover-work.js";
import { AUTHORITY_ANTI_ABUSE_DEFAULTS, OWNER_ANTI_ABUSE_DEFAULTS } from "../portal-shared/anti-abuse.js";
import { ipHash } from "../portal-shared/portal-crypto.js";
import { runPortalWrite } from "../portal-shared/portal-cutover.js";
import { decryptPortalSessionToken, encryptPortalSessionToken } from "../portal-shared/portal-session.js";
import { InMemoryTokenBucketStore, TokenBucket, type TokenBucketConfig } from "../portal-shared/token-bucket.js";
import type { AuctionLotArtifactStore } from "./auction-lot-artifact-store.js";
import { requestIpPrefix } from "./auction-lot-public.ip.js";
import { dispatchesPage, entryPage, messagePage } from "./auctioneer-portal.page.js";
import type { AuctioneerKeyProof, AuctioneerPortalRepository } from "./auctioneer-portal.repository.js";

const logger = createLogger();
const SESSION_AUDIENCE = "erp-auctioneer-portal";
const SESSION_TTL_SECONDS = 30 * 60;
const KEY_PATTERN = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DUMMY_HASH = hashOpaqueValue("auctioneer-portal:missing-key:v1");
const LOGIN_BUCKET: TokenBucketConfig =
  AUTHORITY_ANTI_ABUSE_DEFAULTS.loginBucket ?? { capacity: 10, refillTokens: 10, refillIntervalMs: 15 * 60 * 1000 };

const HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
} as const;
// Mesma frase para chave inexistente, errada, vencida, cancelada ou de leiloeiro inativo.
const KEY_REFUSED = "Chave inválida ou vencida. Confira a chave ou peça uma nova à organização.";
const SESSION_ENDED = "Seu acesso terminou. Entre de novo com a chave.";
const DISPATCH_UNAVAILABLE = "Este lote não está disponível.";
const TOO_MANY = "Muitas tentativas. Aguarde alguns minutos e tente de novo.";
const PAUSED = "Serviço em atualização. Tente de novo em alguns minutos.";

export type AuctioneerPortalOptions = {
  readonly tenantId: string;
  readonly enabled: () => boolean;
  readonly repository: AuctioneerPortalRepository;
  readonly store: AuctionLotArtifactStore;
  readonly rateClock?: () => number;
  readonly cutoverAdmission?: CutoverAdmission;
};

function html(response: Response, status: number, body: string): void {
  response.set({ ...HEADERS, "Content-Type": "text/html; charset=utf-8" }).status(status).send(body);
}

function limitByOrigin(config: TokenBucketConfig, clock: () => number): RequestHandler {
  const bucket = new TokenBucket(new InMemoryTokenBucketStore(), config);
  const retryAfter = String(Math.ceil(config.refillIntervalMs / config.refillTokens / 1000));
  return (request, response, next) => {
    const now = clock();
    const origin = originHash(request);
    if (!bucket.wouldAllow(origin, now)) {
      response.set("Retry-After", retryAfter);
      return html(response, 429, messagePage(TOO_MANY, request.baseUrl));
    }
    bucket.consume(origin, now);
    next();
  };
}

const originHash = (request: Request): string =>
  ipHash(env.PORTAL_LOG_SECRET, request.ip || request.socket.remoteAddress || "unknown");

function field(request: Request, name: string): string {
  const value = (request.body as Record<string, unknown> | undefined)?.[name];
  return typeof value === "string" ? value.trim() : "";
}

/** Portal do leiloeiro com chave própria: vê, baixa e confirma só os lotes enviados a ele. Sem cookie e sem script. */
export function createAuctioneerPortalRouter(options: AuctioneerPortalOptions): Router {
  const { tenantId, repository, store, cutoverAdmission } = options;
  const clock = options.rateClock ?? Date.now;
  const secret = env.PORTAL_AUCTIONEER_LINK_SECRET;
  const router = Router();
  const limitLogin = limitByOrigin(LOGIN_BUCKET, clock);
  const limitUse = limitByOrigin(OWNER_ANTI_ABUSE_DEFAULTS.ipBucket, clock);

  router.use((_request, response, next) => {
    if (options.enabled() && tenantId) return next();
    // Desligado responde como rota que não existe.
    response.status(404).json({ error: { code: "NOT_FOUND", message: "Route not found." } });
  });
  const form = express.urlencoded({ extended: false, limit: "8kb", parameterLimit: 5 });

  const write = <T>(work: () => Promise<T>): Promise<T | null> =>
    runPortalWrite<T | null>(tenantId, work, () => null, () => true, cutoverAdmission);

  async function liveKey(request: Request): Promise<AuctioneerKeyProof | null> {
    const claims = await decryptPortalSessionToken(field(request, "sessao"), { secret, audience: SESSION_AUDIENCE }).catch(() => null);
    if (!claims || claims.tenantId !== tenantId || typeof claims.keyId !== "string") return null;
    // A chave é relida a cada uso: cancelar ou vencer encerra na hora a sessão aberta.
    const key = await repository.findKey(tenantId, claims.keyId);
    return key?.live ? key : null;
  }

  async function showDispatches(response: Response, base: string, key: AuctioneerKeyProof, session: string, notice?: string) {
    const dispatches = await repository.listDispatches(tenantId, key.id);
    html(response, 200, dispatchesPage({ base, session, auctioneerName: key.auctioneerName, dispatches, notice }));
  }

  router.get("/", (request, response) => html(response, 200, entryPage(request.baseUrl)));

  router.post("/", limitLogin, form, handleAsyncRoute(async (request, response) => {
    const match = KEY_PATTERN.exec(field(request, "chave"));
    const key = match ? await repository.findKey(tenantId, match[1]!.toLowerCase()) : undefined;
    const proven = timingSafeEqual(
      Buffer.from(hashOpaqueValue(match?.[2] ?? ""), "hex"), Buffer.from(key?.secretHash ?? DUMMY_HASH, "hex"));
    const allowed = Boolean(key?.live && proven);
    const use = { keyId: key?.id ?? "", ipHash: originHash(request) };
    const recorded = await write(async () => {
      if (key) await repository.recordEntry(tenantId, use, allowed ? "ALLOWED" : "DENIED");
      return true;
    });
    if (recorded === null) return html(response, 503, messagePage(PAUSED, request.baseUrl));
    if (!key || !allowed) return html(response, 401, entryPage(request.baseUrl, KEY_REFUSED));
    const session = await encryptPortalSessionToken(
      { tenantId, keyId: key.id }, { secret, audience: SESSION_AUDIENCE, ttlSeconds: SESSION_TTL_SECONDS });
    await showDispatches(response, request.baseUrl, key, session);
  }));

  router.post("/pacote", limitUse, form, handleAsyncRoute(async (request, response) => {
    const key = await liveKey(request);
    if (!key) return html(response, 401, entryPage(request.baseUrl, SESSION_ENDED));
    const dispatchId = field(request, "envio");
    const found = UUID.test(dispatchId) ? await repository.findPackage(tenantId, key.id, dispatchId) : undefined;
    if (!found) return html(response, 404, messagePage(DISPATCH_UNAVAILABLE, request.baseUrl));
    let source: Awaited<ReturnType<AuctionLotArtifactStore["open"]>>;
    try {
      source = await store.open({ tenantId, ref: found.artifactRef });
    } catch (error) {
      logger.error({ err: error, dispatchId }, "auctioneer portal artifact unavailable");
      return html(response, 503, messagePage("O arquivo não está disponível agora. Tente de novo mais tarde.", request.baseUrl));
    }
    const stream = containSourceFailure(source);
    let recorded: boolean | null;
    try {
      recorded = await write(() => repository.recordDownload(tenantId, { keyId: key.id, ipHash: originHash(request) }, dispatchId));
    } catch (error) {
      stream.destroy();
      throw error;
    }
    if (!recorded) {
      stream.destroy();
      return recorded === null
        ? html(response, 503, messagePage(PAUSED, request.baseUrl))
        : html(response, 404, messagePage(DISPATCH_UNAVAILABLE, request.baseUrl));
    }
    response.set({
      ...HEADERS, "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="lote-${found.eventId}-v${found.version}.zip"`,
    });
    await pipeFileToResponse(response, stream);
  }));

  router.post("/confirmar", limitUse, form, handleAsyncRoute(async (request, response) => {
    const key = await liveKey(request);
    if (!key) return html(response, 401, entryPage(request.baseUrl, SESSION_ENDED));
    const dispatchId = field(request, "envio");
    const confirmed = UUID.test(dispatchId)
      ? await write(() => repository.confirm(
        tenantId, { keyId: key.id, ipHash: originHash(request) }, dispatchId, requestIpPrefix(request)))
      : false;
    if (confirmed === null) return html(response, 503, messagePage(PAUSED, request.baseUrl));
    if (!confirmed) return html(response, 404, messagePage(DISPATCH_UNAVAILABLE, request.baseUrl));
    await showDispatches(response, request.baseUrl, key, field(request, "sessao"), "Recebimento confirmado.");
  }));

  return router;
}
