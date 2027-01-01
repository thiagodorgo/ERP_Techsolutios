import { sendGroupExitConflict } from "../subscription-billing/economic-groups/economic-groups.routes.js";
import { createNavigationSettingsRouter } from "../mobile-navigation/navigation-settings.routes.js";
import { Router, type NextFunction, type Request, type Response } from "express";

import { resolveRequestActor } from "../auth/middleware/authenticated-actor.middleware.js";
import { getAccountSecurityService } from "../auth/auth-runtime.js";
import { sendAccountSecurityError } from "../auth/routes/auth.routes.js";
import type { AccountSecurityService } from "../auth/services/account-security.service.js";
import { CoreSaasError } from "../core-saas/types/core-saas.types.js";
import { handleAsyncRoute, readRouteParam, sendRouteError } from "../core-saas/routes/http.js";
import type { ICoreSaasService } from "../core-saas/services/core-saas-service.interface.js";
import { requirePlatformPermission, resolvePlatformWriteContext } from "./platform-permissions.js";
import { createDefaultPlatformFleetAccessService, type PlatformFleetAccessServiceResolver } from "./platform-fleet-access.service.js";
import { parsePlatformFleetAccessDto } from "./platform-fleet-access.validator.js";
import { createCloudCostAllocationPlatformRouter } from "../cloud-cost-allocation/cloud-cost-allocation.routes.js";
import { createSubscriptionBillingPlatformRouter } from "../subscription-billing/subscription-billing.platform.routes.js";
import { createCloudCostsPlatformRouter } from "../cloud-costs/aws-cur.routes.js";
import { createCloudUsagePlatformRouter } from "../cloud-usage/cloud-usage.routes.js";
import { toPlatformOverviewDto } from "./platform-overview.dto.js";
import {
  createDefaultPlatformOverviewService,
  type PlatformOverviewServiceResolver,
} from "./platform-overview.service.js";
import { toPlatformTenantDetailDto } from "./platform-tenant-detail.dto.js";
import {
  createDefaultPlatformTenantDetailService,
  type PlatformTenantDetailServiceResolver,
} from "./platform-tenant-detail.service.js";
import {
  createDefaultPlatformOrganizationsService,
  type PlatformOrganizationsServiceResolver,
} from "./platform-organizations.service.js";
import {
  firstAccountRequired,
  parseCreatePlatformTenantDto,
  parseCreateTenantAdminDto,
  parseUpdatePlatformTenantDto,
  parseUpdatePlatformTenantModulesDto,
  parseUpdateTenantStatusDto,
} from "./platform-tenants.validator.js";

import { isPlatformAdminRole } from "../core-saas/permissions/catalog.js";
import { env } from "../../config/env.js";
import { PayoutError } from "../payouts/payout.types.js";
import { createPlatformProviderChangeConfirmerRouter } from "../provider-connections/provider-change-confirmers.platform.routes.js";
import { createPlatformPayoutSharePrismaRepository } from "./platform-payout-share-prisma.repository.js";
import {
  parsePlatformPayoutShareActivateBody,
  parsePlatformPayoutShareContractApproveBody,
  parsePlatformPayoutShareVersionCreateBody,
} from "./platform-payout-share.controller.js";
import {
  activatePlatformPayoutShareVersion,
  approvePlatformPayoutShareContract,
  createPlatformPayoutShareVersion,
  getActivePlatformPayoutShare,
  listPlatformPayoutShareVersions,
  type PlatformPayoutShareReadRepository,
  type PlatformPayoutShareVersionChangeRepository,
  type PlatformPayoutShareVersionCreateRepository,
} from "./platform-payout-share.service.js";

import type { CreatePlatformTenantDto } from "./platform.types.js";
import {
  createDefaultPlatformVehicleConnectService,
  mapVehicleConnectChangeError,
  readVehicleConnectScope,
  type PlatformVehicleConnectService,
} from "./platform-vehicle-connect.http.js";

import { createVehicleMarginReportRepository, type VehicleMarginReportReader } from "../impound-payments/vehicle-margin-report.prisma.js";

// B-LEG-M05-01 F2 (EF2-07): store da taxa de repasse versionada da fatia comercial. O padrão é
// persistence-aware: caminho Prisma só com CORE_SAAS_PERSISTENCE=prisma (singleton preguiçoso — sem
// Postgres não sobe caminho Prisma); em memória a porta falha fechada e os testes injetam o store
// pelo 6º parâmetro do createPlatformRouter (padrão da porta vizinha payout-platform-margin).
export type PlatformPayoutShareStore = PlatformPayoutShareReadRepository &
  PlatformPayoutShareVersionCreateRepository &
  PlatformPayoutShareVersionChangeRepository;

let payoutShareStorePromise: Promise<PlatformPayoutShareStore> | undefined;

export function createDefaultPlatformPayoutShareStore(): Promise<PlatformPayoutShareStore> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return Promise.reject(
      new PayoutError(503, "persistence_unavailable", "Platform payout share requires database persistence."),
    );
  }
  payoutShareStorePromise ??= import("../../database/prisma.js")
    .then(({ prisma }) => createPlatformPayoutSharePrismaRepository(prisma));
  return payoutShareStorePromise;
}

let vehicleMarginReportReaderPromise: Promise<VehicleMarginReportReader> | undefined;

function resolveVehicleMarginReportReader(): Promise<VehicleMarginReportReader> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return Promise.reject(
      new PayoutError(503, "persistence_unavailable", "Vehicle margin report requires database persistence."),
    );
  }
  vehicleMarginReportReaderPromise ??= import("../../database/prisma.js")
    .then(({ prisma }) => createVehicleMarginReportRepository(prisma));
  return vehicleMarginReportReaderPromise;
}

const SHARE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// EF2-02 portão 2 (plano:471, D13/EM4/Q15-A): platform_admin como único gestor da fatia.
// Middleware simples SEM a propriedade `platformPermission` de propósito — o censo plat-perm (R1)
// exige exatamente UM portão por rota. super_admin (ou qualquer outro papel) → 403
// platform_admin_required; sem ator → platform_actor_required (fail-closed).
function requirePlatformAdminOnly(request: Request, response: Response, next: NextFunction): void {
  const actor = resolveRequestActor(request);
  if (!actor) {
    response.status(403).json({
      error: { code: "FORBIDDEN", reason: "platform_actor_required", message: "Platform actor is required." },
    });
    return;
  }
  if (!actor.roles.some(isPlatformAdminRole)) {
    response.status(403).json({
      error: { code: "FORBIDDEN", reason: "platform_admin_required", message: "Only platform_admin manages the commercial slice." },
    });
    return;
  }
  next();
}

// `coreSaasService` (injetado em app.ts) alimenta a contagem de usuários REAL por organização no
// caminho Prisma — cada contagem passa por listUsersForTenant (withTenantRls por org). O agregado é
// persistence-aware: em memória/teste devolve lista vazia honesta; sem Postgres não sobe caminho Prisma.
export function createPlatformRouter(
  coreSaasService?: ICoreSaasService,
  resolveOverviewService: PlatformOverviewServiceResolver = () =>
    createDefaultPlatformOverviewService(coreSaasService),
  resolveOrganizationsService: PlatformOrganizationsServiceResolver = () =>
    createDefaultPlatformOrganizationsService(coreSaasService),
  resolveTenantDetailService: PlatformTenantDetailServiceResolver = () =>
    createDefaultPlatformTenantDetailService(coreSaasService),
  resolveAccountSecurityService: () => Promise<AccountSecurityService> = getAccountSecurityService,
  resolveFleetAccessService: PlatformFleetAccessServiceResolver = createDefaultPlatformFleetAccessService,
  resolvePayoutShareStore: () => Promise<PlatformPayoutShareStore> = createDefaultPlatformPayoutShareStore,
  resolveVehicleConnectService: () => Promise<PlatformVehicleConnectService> = createDefaultPlatformVehicleConnectService,
): Router {
  const router = Router();

  router.use(createNavigationSettingsRouter());

  router.use(createPlatformProviderChangeConfirmerRouter());
  router.use("/cloud-cost-allocations", createCloudCostAllocationPlatformRouter());
  router.use("/cloud-costs", createCloudCostsPlatformRouter());
  router.use("/cloud-usage", createCloudUsagePlatformRouter());
  router.use("/billing", createSubscriptionBillingPlatformRouter());

  // Visão geral REAL da plataforma (cross-tenant). Path próprio /overview — não colide com /tenants*.
  // Gate platform-only: nenhum papel de tenant alcança este agregado.
  router.get(
    "/overview",
    requirePlatformPermission("platform:tenants:read"),
    handleAsyncRoute(async (_request, response) => {
      const overviewService = await resolveOverviewService();

      response.status(200).json({
        data: toPlatformOverviewDto(await overviewService.getOverview()),
      });
    }),
  );

  // Detalhe REAL de UMA organização (cross-tenant). Path próprio /tenants/:tenantId/detail (3 segmentos)
  // — não colide com GET /tenants/:tenantId. Gate platform-only. Usuários da org vêm sob withTenantRls
  // (isolamento por construção); org inexistente → 404 (não confirma existência de recurso de terceiros).
  router.get(
    "/tenants/:tenantId/detail",
    requirePlatformPermission("platform:tenants:read"),
    handleAsyncRoute(async (request, response) => {
      const detailService = await resolveTenantDetailService();
      const detail = await detailService.getDetail(readRouteParam(request.params.tenantId));

      if (!detail) {
        response.status(404).json({
          error: {
            code: "NOT_FOUND",
            reason: "platform_tenant_not_found",
            message: "Platform tenant not found.",
          },
        });
        return;
      }

      response.status(200).json({
        data: toPlatformTenantDetailDto(detail),
      });
    }),
  );

  router.get(
    "/tenants",
    requirePlatformPermission("platform:tenants:read"),
    handleAsyncRoute(async (_request, response) => {
      const service = await resolveOrganizationsService();
      response.status(200).json({
        data: await service.listTenants(),
      });
    }),
  );

  const requireCreateAdmin = requirePlatformPermission("platform:users:create_admin");
  function validateTenantCreation(request: Request, response: Response, next: NextFunction): void {
    try {
      const input = parseCreatePlatformTenantDto(request.body as Record<string, unknown>);
      const isNewGroup = "name" in input.group;
      if (isNewGroup && !input.admin) throw firstAccountRequired();
      response.locals.tenantCreation = input;
      if (isNewGroup) return requireCreateAdmin(request, response, next);
      next();
    } catch (error) {
      sendRouteError(response, error);
    }
  }

  router.post(
    "/tenants",
    resolvePlatformWriteContext,
    requirePlatformPermission("platform:tenants:create"),
    validateTenantCreation,
    handleAsyncRoute(async (request, response) => {
      const service = await resolveOrganizationsService();
      const actor = resolveRequestActor(request)!;
      try {
        const tenant = await service.createTenant(response.locals.tenantCreation as CreatePlatformTenantDto, actor.userId!);
        response.setHeader("Cache-Control", "no-store");
        response.status(201).json({ data: tenant });
      } catch (error) {
        if (!sendGroupExitConflict(response, error)) throw error;
      }
    }),
  );

  router.get(
    "/tenants/:tenantId",
    requirePlatformPermission("platform:tenants:read"),
    handleAsyncRoute(async (request, response) => {
      const service = await resolveOrganizationsService();
      response.status(200).json({
        data: await service.getTenant(readRouteParam(request.params.tenantId)),
      });
    }),
  );

  router.patch(
    "/tenants/:tenantId",
    requirePlatformPermission("platform:tenants:update"),
    handleAsyncRoute(async (request, response) => {
      const service = await resolveOrganizationsService();
      const tenant = await service.updateTenant(
        readRouteParam(request.params.tenantId),
        parseUpdatePlatformTenantDto(request.body as Record<string, unknown>),
        resolveRequestActor(request)!.userId!,
      );

      response.status(200).json({
        data: tenant,
      });
    }),
  );

  router.patch(
    "/tenants/:tenantId/status",
    requirePlatformPermission("platform:tenants:suspend"),
    handleAsyncRoute(async (request, response) => {
      const service = await resolveOrganizationsService();
      const tenant = await service.updateTenantStatus(
        readRouteParam(request.params.tenantId),
        parseUpdateTenantStatusDto(request.body as Record<string, unknown>),
        resolveRequestActor(request)!.userId!,
      );

      response.status(200).json({
        data: tenant,
      });
    }),
  );

  router.get(
    "/tenants/:tenantId/modules",
    requirePlatformPermission("platform:tenants:read"),
    handleAsyncRoute(async (request, response) => {
      const service = await resolveOrganizationsService();
      response.status(200).json({
        data: await service.listTenantModules(readRouteParam(request.params.tenantId)),
      });
    }),
  );

  router.patch(
    "/tenants/:tenantId/modules",
    requirePlatformPermission("platform:modules:manage"),
    handleAsyncRoute(async (request, response) => {
      const service = await resolveOrganizationsService();
      // B-PLANOS-MODULOS — grava de verdade para organização sem assinatura; o ator de plataforma vai para a trilha.
      const modules = await service.updateTenantModules(
        readRouteParam(request.params.tenantId),
        parseUpdatePlatformTenantModulesDto(request.body as Record<string, unknown>),
        resolveRequestActor(request)!.userId!,
      );

      response.status(200).json({
        data: modules,
      });
    }),
  );

  router.get(
    "/tenants/:tenantId/fleet-access",
    resolvePlatformWriteContext,
    requirePlatformPermission("platform:tenants:read"),
    handleAsyncRoute(async (request, response) => {
      const service = await resolveFleetAccessService();
      const people = await service.list(readRouteParam(request.params.tenantId));
      response.setHeader("Cache-Control", "no-store");
      response.status(200).json({ data: people });
    }),
  );

  function changeFleetAccess(operation: "grant" | "revoke") {
    return handleAsyncRoute(async (request, response) => {
      if (!request.actor) {
        throw new CoreSaasError(403, "FORBIDDEN", "fleet_access_session_required", "Authenticated platform actor is required.");
      }
      const input = parsePlatformFleetAccessDto(request.body);
      const service = await resolveFleetAccessService();
      await service[operation](
        readRouteParam(request.params.tenantId),
        readRouteParam(request.params.userId),
        request.actor.userId,
        input,
      );
      response.status(204).end();
    });
  }

  router.put(
    "/tenants/:tenantId/fleet-access/:userId",
    resolvePlatformWriteContext,
    requirePlatformPermission("platform:modules:manage"), // FLEET_ACCESS_GRANT
    changeFleetAccess("grant"),
  );

  router.delete(
    "/tenants/:tenantId/fleet-access/:userId",
    resolvePlatformWriteContext,
    requirePlatformPermission("platform:modules:manage"),
    changeFleetAccess("revoke"),
  );

  router.post(
    "/tenants/:tenantId/admin-user",
    requirePlatformPermission("platform:users:create_admin"),
    handleAsyncRoute(async (request, response) => {
      const service = await resolveOrganizationsService();
      const tenant = await service.createTenantAdminUser(
        readRouteParam(request.params.tenantId),
        parseCreateTenantAdminDto(request.body as Record<string, unknown>),
        resolveRequestActor(request)!.userId!,
      );

      response.setHeader("Cache-Control", "no-store");
      response.status(201).json({
        data: tenant,
      });
    }),
  );

  router.post(
    "/tenants/:tenantId/admin-user/:userId/invite",
    (_request, response, next) => {
      response.setHeader("Cache-Control", "no-store");
      next();
    },
    requirePlatformPermission("platform:users:create_admin"),
    handleAsyncRoute(async (request, response) => {
      const tenantId = readRouteParam(request.params.tenantId);
      const userId = readRouteParam(request.params.userId);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
        response.status(400).json({ error: { code: "BAD_REQUEST", reason: "invalid_request", message: "userId must be a valid UUID." } });
        return;
      }
      if (!coreSaasService) {
        sendAccountSecurityError(response, new Error("core_saas_unavailable"));
        return;
      }
      try {
        const target = await coreSaasService.getUserForTenant(userId, tenantId);
        if (!target.roles.includes("tenant_admin")) {
          response.status(404).json({ error: { code: "NOT_FOUND", reason: "user_not_found", message: "User was not found for this organization." } });
          return;
        }
      } catch (error) {
        if (!(error instanceof CoreSaasError && error.statusCode === 404)) throw error;
        response.status(404).json({ error: { code: "NOT_FOUND", reason: "user_not_found", message: "User was not found for this organization." } });
        return;
      }
      try {
        await (await resolveAccountSecurityService()).resendInvitation(tenantId, userId, resolveRequestActor(request)!.userId!);
        response.status(202).json({ data: { accepted: true } });
      } catch (error) {
        sendAccountSecurityError(response, error);
      }
    }),
  );

  // B-LEG-M05-01 F2 (EF2-07/CA-F2-07): porta da fatia comercial — taxa de repasse da plataforma por
  // organização, versionada (DRAFT → aprovação contratual → ACTIVE), gerida SOMENTE por platform_admin.
  const payoutShareRate = "/tenants/:tenantId/payout-share-rate";
  const requireShareManage = requirePlatformPermission("platform:payout-share:manage");

  const readShareTenantId = (request: Request): string => {
    const tenantId = readRouteParam(request.params.tenantId);
    if (!SHARE_UUID_RE.test(tenantId)) {
      throw new PayoutError(400, "invalid_tenant_id", "tenantId must be a valid UUID.");
    }
    return tenantId;
  };
  // rateId fora do formato UUID ≈ inexistente: 404 rate_not_found OPACO (EF2-07: "inexistente ou de
  // outra organização — opaco"); nunca um erro de driver vazado pela consulta.
  const readShareRateId = (request: Request): string => {
    const rateId = readRouteParam(request.params.rateId);
    if (!SHARE_UUID_RE.test(rateId)) {
      throw new PayoutError(404, "rate_not_found", "Platform payout share version was not found.");
    }
    return rateId;
  };
  const shareContext = (request: Request) => {
    const actor = resolveRequestActor(request);
    if (!actor?.userId) {
      throw new PayoutError(403, "platform_actor_required", "Platform actor is required.");
    }
    return { tenantId: readShareTenantId(request), actorUserId: actor.userId };
  };

  router.get(
    payoutShareRate,
    requireShareManage,
    requirePlatformAdminOnly,
    handleAsyncRoute(async (request, response) => {
      const store = await resolvePayoutShareStore();
      response.status(200).json({ data: await getActivePlatformPayoutShare(store, readShareTenantId(request)) });
    }),
  );

  router.get(
    `${payoutShareRate}/versions`,
    requireShareManage,
    requirePlatformAdminOnly,
    handleAsyncRoute(async (request, response) => {
      const store = await resolvePayoutShareStore();
      response.status(200).json({ data: await listPlatformPayoutShareVersions(store, readShareTenantId(request)) });
    }),
  );

  router.post(
    `${payoutShareRate}/versions`,
    requireShareManage,
    requirePlatformAdminOnly,
    handleAsyncRoute(async (request, response) => {
      const store = await resolvePayoutShareStore();
      const body = parsePlatformPayoutShareVersionCreateBody(request.body as unknown);
      const result = await createPlatformPayoutShareVersion(store, shareContext(request), body);
      response.status(result.status).json({ data: result.data });
    }),
  );

  router.post(
    `${payoutShareRate}/versions/:rateId/contract-approval`,
    requireShareManage,
    requirePlatformAdminOnly,
    handleAsyncRoute(async (request, response) => {
      const store = await resolvePayoutShareStore();
      const body = parsePlatformPayoutShareContractApproveBody(request.body as unknown);
      const result = await approvePlatformPayoutShareContract(store, shareContext(request), readShareRateId(request), body);
      response.status(result.status).json({ data: result.data });
    }),
  );

  router.post(
    `${payoutShareRate}/versions/:rateId/activate`,
    requireShareManage,
    requirePlatformAdminOnly,
    handleAsyncRoute(async (request, response) => {
      const store = await resolvePayoutShareStore();
      const body = parsePlatformPayoutShareActivateBody(request.body as unknown);
      const result = await activatePlatformPayoutShareVersion(store, shareContext(request), readShareRateId(request), body);
      response.status(result.status).json({ data: result.data });
    }),
  );

  const connectConfig = "/tenants/:tenantId/vehicle-connect/:environment";

  router.get(
    connectConfig,
    requireShareManage,
    requirePlatformAdminOnly,
    handleAsyncRoute(async (request, response) => {
      const scope = readVehicleConnectScope(request, readShareTenantId(request));
      const [rates, connect] = await Promise.all([resolvePayoutShareStore(), resolveVehicleConnectService()]);
      response.json({ data: await connect.read(rates, scope) });
    }),
  );

  router.post(
    `${connectConfig}/test-connection`,
    requireShareManage,
    requirePlatformAdminOnly,
    handleAsyncRoute(async (request, response) => {
      const { tenantId, actorUserId } = shareContext(request);
      const scope = readVehicleConnectScope(request, tenantId);
      const connect = await resolveVehicleConnectService();
      response.json({ data: await mapVehicleConnectChangeError(connect.testConnection(scope, actorUserId)) });
    }),
  );

  router.get(
    "/vehicle-margins",
    requirePlatformPermission("platform:billing:read"),
    handleAsyncRoute(async (request, response) => {
      const tenantId = typeof request.query.tenantId === "string" ? request.query.tenantId : "";
      if (!SHARE_UUID_RE.test(tenantId)) {
        throw new PayoutError(400, "invalid_tenant_id", "tenantId must be a valid UUID.");
      }
      const reader = await resolveVehicleMarginReportReader();
      const report = await reader.read(tenantId);
      response.status(200).json({ data: report });
    }),
  );

  return router;
}
