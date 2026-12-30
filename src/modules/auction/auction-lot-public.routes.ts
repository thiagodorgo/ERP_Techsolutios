import { timingSafeEqual } from "node:crypto";
import { Router, type RequestHandler } from "express";
import type { PrismaClient } from "@prisma/client";

import { env } from "../../config/env.js";
import { OWNER_ANTI_ABUSE_DEFAULTS } from "../portal-shared/anti-abuse.js";
import { ipHash } from "../portal-shared/portal-crypto.js";
import { InMemoryTokenBucketStore, TokenBucket } from "../portal-shared/token-bucket.js";
import { withTenantRls } from "../../database/rls.js";
import type { CutoverAdmission } from "../legacy-import/cutover-work.js";
import { PORTAL_PAUSED, runPortalWrite } from "../portal-shared/portal-cutover.js";
import { createLogger } from "../../infra/logging/logger.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { containSourceFailure, pipeFileToResponse } from "../evidence/serve-verified-file.js";
import { createDefaultAuctionLotArtifactStore, type AuctionLotArtifactStore } from "./auction-lot-artifact-store.js";
import { openLotLink } from "./auction-lot-link.js";
import { requestIpPrefix } from "./auction-lot-public.ip.js";
import { createAuctioneerPortalRouter } from "./auctioneer-portal-public.routes.js";
import { PrismaAuctioneerPortalRepository } from "./auctioneer-portal.repository.js";

const logger = createLogger();

export const LINK_UNAVAILABLE_STATUS = 404;
const SAFE_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
} as const;

type TokenRow = {
  token_id: string; token_hash: string; kind: "DOWNLOAD" | "CONFIRM"; expires_at: Date;
  revoked_at: Date | null; used_at: Date | null; dispatch_id: string; artifact_ref: string | null;
  event_id: string; version: number;
};

export interface AuctionLotPublicRepository {
  findToken(tenantId: string, tokenId: string): Promise<TokenRow | undefined>;
  countDownload(tenantId: string, tokenId: string): Promise<boolean>;
  confirm(tenantId: string, tokenId: string, ipPrefix: string): Promise<boolean>;
}

export class PrismaAuctionLotPublicRepository implements AuctionLotPublicRepository {
  constructor(private readonly client: PrismaClient) {}
  async findToken(tenantId: string, tokenId: string): Promise<TokenRow | undefined> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<TokenRow[]>`
        SELECT t.id::text AS token_id,t.token_hash,t.kind,t.expires_at,t.revoked_at,t.used_at,
               d.id::text AS dispatch_id,d.artifact_ref,d.event_id::text,d.version
          FROM auction_lot_dispatch_tokens t
          JOIN auction_lot_dispatches d ON d.tenant_id=t.tenant_id AND d.id=t.dispatch_id
         WHERE t.tenant_id=${tenantId}::uuid AND t.id=${tokenId}::uuid
      `;
      return rows[0];
    });
  }
  async countDownload(tenantId: string, tokenId: string): Promise<boolean> {
    const count = await withTenantRls(this.client, tenantId, (tx) => tx.$executeRaw`
      UPDATE auction_lot_dispatch_tokens
         SET download_count=download_count+1, downloaded_at=clock_timestamp()
       WHERE tenant_id=${tenantId}::uuid AND id=${tokenId}::uuid AND kind='DOWNLOAD'
         AND revoked_at IS NULL AND expires_at > now()
    `);
    return count === 1;
  }
  async confirm(tenantId: string, tokenId: string, ipPrefix: string): Promise<boolean> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      // Confirmação, troca e reenvio travam o despacho antes de tocar nos links.
      const [dispatch] = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT d.id::text
          FROM auction_lot_dispatches d
          JOIN auction_lot_dispatch_tokens t ON t.tenant_id=d.tenant_id AND t.dispatch_id=d.id
         WHERE d.tenant_id=${tenantId}::uuid AND t.id=${tokenId}::uuid AND d.status <> 'SUPERSEDED'
         FOR UPDATE OF d
      `;
      if (!dispatch) return false;
      const [token] = await tx.$queryRaw<Array<{ used_at: Date | null }>>`
        SELECT used_at FROM auction_lot_dispatch_tokens
         WHERE tenant_id=${tenantId}::uuid AND id=${tokenId}::uuid AND kind='CONFIRM'
           AND revoked_at IS NULL AND expires_at > now()
         FOR UPDATE
      `;
      if (!token) return false;
      if (token.used_at) return true;
      await tx.$executeRaw`
        UPDATE auction_lot_dispatch_tokens SET used_at=now()
         WHERE tenant_id=${tenantId}::uuid AND id=${tokenId}::uuid
      `;
      await tx.$executeRaw`
        UPDATE auction_lot_dispatches SET status='CONFIRMED',confirmed_at=coalesce(confirmed_at,now()),
               confirmed_ip_prefix=coalesce(confirmed_ip_prefix,${ipPrefix}),updated_at=now()
         WHERE tenant_id=${tenantId}::uuid AND id=${dispatch.id}::uuid
      `;
      return true;
    });
  }
}

function unavailable(response: import("express").Response): void {
  response.set(SAFE_HEADERS).status(LINK_UNAVAILABLE_STATUS).json({ error: { reason: "link_unavailable" } });
}

function paused(response: import("express").Response): void {
  response.set(SAFE_HEADERS).status(PORTAL_PAUSED.status).json(PORTAL_PAUSED.body);
}

function equalHash(left: string, right: string): boolean {
  const a = Buffer.from(left, "hex");
  const b = Buffer.from(right, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

async function resolveToken(repository: AuctionLotPublicRepository, envelope: string): Promise<{ tenantId: string; row: TokenRow } | null> {
  const opened = await openLotLink(envelope, new Date());
  if (!opened) return null;
  const row = await repository.findToken(opened.tenantId, opened.tokenId);
  if (!row || row.kind !== opened.kind || row.revoked_at || row.expires_at.getTime() <= Date.now()) return null;
  return equalHash(row.token_hash, opened.nonceHash) ? { tenantId: opened.tenantId, row } : null;
}

export function createAuctioneerLinkRouter(
  repository: AuctionLotPublicRepository,
  store: AuctionLotArtifactStore,
  rateClock: () => number = Date.now,
  cutoverAdmission?: CutoverAdmission,
): Router {
  const router = Router();
  const config = OWNER_ANTI_ABUSE_DEFAULTS.ipBucket;
  const rateLimit = new TokenBucket(new InMemoryTokenBucketStore(), config);
  const retryAfter = String(Math.ceil(config.refillIntervalMs / config.refillTokens / 1000));
  const limitByOrigin: RequestHandler = (request, response, next) => {
    const now = rateClock();
    const ip = request.ip || request.socket.remoteAddress || "unknown";
    const key = ipHash(env.PORTAL_LOG_SECRET, ip);
    if (!rateLimit.wouldAllow(key, now)) {
      response.set(SAFE_HEADERS).set("Retry-After", retryAfter).status(429)
        .json({ error: { reason: "rate_limited" } });
      return;
    }
    rateLimit.consume(key, now);
    next();
  };
  router.get("/links/:envelope", limitByOrigin, handleAsyncRoute(async (request, response) => {
    const resolved = await resolveToken(repository, request.params.envelope as string);
    if (!resolved) return unavailable(response);
    // Relativo ao próprio link (`…/links/<envelope>`): o action leva o mesmo envelope que já está na URL e resolve para
    // `…/links/<envelope>/download|confirm`. Um action só com "download" caía em `…/links/download` (404).
    const action = `${encodeURIComponent(request.params.envelope as string)}/${resolved.row.kind === "DOWNLOAD" ? "download" : "confirm"}`;
    const label = resolved.row.kind === "DOWNLOAD" ? "Baixar ZIP" : "Confirmar recebimento";
    response.set({ ...SAFE_HEADERS, "Content-Type": "text/html; charset=utf-8" }).send(
      "<!doctype html><html lang=pt-BR><meta name=viewport content='width=device-width'><title>Lote</title>" +
      `<h1>Lote disponível</h1><form method=post action="${action}"><button>${label}</button></form></html>`,
    );
  }));
  router.post("/links/:envelope/download", limitByOrigin, handleAsyncRoute(async (request, response) => {
    const resolved = await resolveToken(repository, request.params.envelope as string);
    if (!resolved || resolved.row.kind !== "DOWNLOAD" || !resolved.row.artifact_ref) return unavailable(response);
    let source: Awaited<ReturnType<AuctionLotArtifactStore["open"]>>;
    try {
      source = await store.open({ tenantId: resolved.tenantId, ref: resolved.row.artifact_ref });
    } catch (error) {
      // Link público: o motivo (caminho, armazenamento) fica só no registro interno; a baixa não é contada.
      logger.error({ err: error, dispatchId: resolved.row.dispatch_id }, "auction lot artifact unavailable");
      response.set(SAFE_HEADERS).status(503).json({ error: { reason: "artifact_unavailable" } });
      return;
    }
    const stream = containSourceFailure(source);
    try {
      const counted = await runPortalWrite<boolean | null>(resolved.tenantId,
        () => repository.countDownload(resolved.tenantId, resolved.row.token_id), () => null, () => true, cutoverAdmission);
      if (!counted) {
        stream.destroy();
        return counted === null ? paused(response) : unavailable(response);
      }
    } catch (error) {
      stream.destroy();
      throw error;
    }
    response.set({ ...SAFE_HEADERS, "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="lote-${resolved.row.event_id}-v${resolved.row.version}.zip"` });
    await pipeFileToResponse(response, stream);
  }));
  router.post("/links/:envelope/confirm", limitByOrigin, handleAsyncRoute(async (request, response) => {
    const resolved = await resolveToken(repository, request.params.envelope as string);
    if (!resolved || resolved.row.kind !== "CONFIRM") return unavailable(response);
    const confirmed = await runPortalWrite<boolean | null>(resolved.tenantId,
      () => repository.confirm(resolved.tenantId, resolved.row.token_id, requestIpPrefix(request)), () => null, () => true, cutoverAdmission);
    if (confirmed === null) return paused(response);
    if (!confirmed) return unavailable(response);
    response.set(SAFE_HEADERS).status(200).json({ status: "confirmed" });
  }));
  return router;
}

export function createDefaultAuctioneerLinkRouter(): Router {
  const proxy = Router();
  let target: Promise<Router> | undefined;
  proxy.use((request, response, next) => {
    target ??= import("../../database/prisma.js").then(({ prisma }) => {
      const repository = new PrismaAuctionLotPublicRepository(prisma);
      const store = createDefaultAuctionLotArtifactStore();
      const router = createAuctioneerLinkRouter(repository, store);
      router.use("/acesso", createAuctioneerPortalRouter({
        tenantId: env.PORTAL_TENANT_ID,
        enabled: () => env.AUCTIONEER_PORTAL_ENABLED,
        repository: new PrismaAuctioneerPortalRepository(prisma),
        store,
      }));
      return router;
    });
    void target.then((router) => router(request, response, next)).catch(next);
  });
  return proxy;
}
