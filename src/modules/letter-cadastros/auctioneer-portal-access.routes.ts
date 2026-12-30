import type { Request, Router } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requirePermission, requireRole, requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { handleAsyncRoute, readRouteParam } from "../core-saas/routes/http.js";
import { createDefaultAuctioneerPortalAccessService, type AuctioneerPortalAccessService } from "./auctioneer-portal-access.service.js";

export type AuctioneerPortalAccessResolver = () => Promise<AuctioneerPortalAccessService>;

function actorOf(request: Request) {
  const { tenantId, userId } = requireTenantContext(request);
  return { tenantId, userId };
}

/** Acesso do leiloeiro ao portal: administrador da organização com a gestão de credenciais, como na consulta externa. */
export function registerAuctioneerPortalAccessRoutes(
  router: Router,
  resolve: AuctioneerPortalAccessResolver = createDefaultAuctioneerPortalAccessService,
): void {
  router.get(
    "/letter-cadastros/auctioneers/:id/portal-access",
    requirePermission("authority_credentials:manage"),
    requireRole("tenant_admin"),
    handleAsyncRoute(async (request, response) => {
      const data = await (await resolve()).read(actorOf(request), readRouteParam(request.params.id));
      response.set("Cache-Control", "no-store").json({ data });
    }),
  );
  router.post(
    "/letter-cadastros/auctioneers/:id/portal-access",
    requirePermission("authority_credentials:manage"),
    requireRole("tenant_admin"),
    handleAsyncRoute(async (request, response) => {
      const auctioneerId = readRouteParam(request.params.id);
      const { key, accessKey, auctioneerName, replaced, validDays } =
        await (await resolve()).issue(actorOf(request), auctioneerId, request.body);
      await recordRequestAuditBestEffort(request, {
        action: "auctioneer_portal_key.issued",
        resourceType: "auctioneer_portal_key",
        resourceId: key.id,
        outcome: "success",
        severity: "warning",
        metadata: { auctioneerId, auctioneerName, validDays, replaced },
      });
      response.set("Cache-Control", "no-store").status(201)
        .json({ data: { ...key, status: "ACTIVE", replaced, accessKey } });
    }),
  );
  router.post(
    "/letter-cadastros/auctioneers/:id/portal-access/revoke",
    requirePermission("authority_credentials:manage"),
    requireRole("tenant_admin"),
    handleAsyncRoute(async (request, response) => {
      const auctioneerId = readRouteParam(request.params.id);
      const { keyId, reason } = await (await resolve()).revoke(actorOf(request), auctioneerId, request.body);
      await recordRequestAuditBestEffort(request, {
        action: "auctioneer_portal_key.revoked",
        resourceType: "auctioneer_portal_key",
        resourceId: keyId,
        outcome: "success",
        severity: "warning",
        metadata: { auctioneerId, reason },
      });
      response.json({ data: { id: keyId, status: "REVOKED" } });
    }),
  );
}
