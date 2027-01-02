import { createProviderRouter } from "./modules/provider-connections/provider.routes.js";
import cors from "cors";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import { createHttpLogger } from "./infra/logging/logger.js";
import { installFinalErrorHandler } from "./infra/http/final-error-handler.js";

import { env } from "./config/env.js";
import { createCutoverHttpGuard } from "./modules/legacy-import/cutover-work.js";
import { createAccountRouter } from "./modules/account/account.routes.js";
import { createCreationRequirementsRouter } from "./modules/creation-requirements/creation-requirements.routes.js";
import {
  attachAuthenticatedActor,
  createAuthRouter,
  createIdentityLinkRouter,
  createMeRouter,
  createSessionAdminRouter,
} from "./modules/auth/index.js";
import {
  coreSaasService,
  createCoreSaasRouter,
} from "./modules/core-saas/index.js";
import { MemoryCoreSaasAdapter } from "./modules/core-saas/services/memory-core-saas.adapter.js";
import type { ICoreSaasService } from "./modules/core-saas/services/core-saas-service.interface.js";
import { createUserNameResolver } from "./modules/core-saas/users/user-name-resolver.js";
import { createChecklistRouter } from "./modules/checklists/index.js";
import { createSubscriptionBillingTenantRouter } from "./modules/subscription-billing/subscription-billing.tenant.routes.js";
import { createSubscriptionBillingWebhookRouterForApp } from "./modules/subscription-billing/webhooks/webhook-runtime.js";
import { EXTERNAL_CREDENTIAL_HEADER } from "./modules/external-vehicle-status/external-status.auth.js";
import { createProviderWebhookRouter, PROVIDER_WEBHOOK_MOUNT_PATH, PROVIDER_WEBHOOK_SECRET_HEADERS } from "./modules/provider-connections/provider-webhook.routes.js";
import { BILLING_WEBHOOK_MOUNT_PATH, WEBHOOK_SECRET_HEADERS } from "./modules/subscription-billing/webhooks/subscription-billing.webhook.routes.js";
import { createCommissionRouter } from "./modules/commissions/index.js";
import { createCustomerRouter } from "./modules/customers/index.js";
import { createPartyRouter, createProcessDocumentRouter, createProcessPartyRouter } from "./modules/parties/index.js";
import { createPartyAddressRouter } from "./modules/parties/party-address.routes.js";
import { withPersonalReadLog } from "./modules/parties/party-personal-read-log.js";
import { createDefaultPartyService } from "./modules/parties/party.service.js";
import { createDashboardRouter } from "./modules/dashboard/index.js";
import { createExpenseManagementRouter } from "./modules/expense-management/index.js";
import { createFieldDispatchRouter } from "./modules/field-dispatch/index.js";
import { createTechnicianPerformanceRouter } from "./modules/technician-performance/index.js";
import { createWorkOrderTimeseriesRouter } from "./modules/work-order-timeseries/index.js";
import { createFieldLocationRouter, createVehiclePositionRouter } from "./modules/field-location/index.js";
import { createVehicleAssignmentRouter } from "./modules/vehicle-assignments/index.js";
import { createGeoRoutingRouter } from "./modules/geo-routing/index.js";
import { createFieldOpsRealtimeRouter } from "./modules/field-ops-realtime/index.js";
import { createFleetCardRouter } from "./modules/fleet-cards/fleet-card.routes.js";
import { createDefaultFuelLogService, createFuelLogRouter } from "./modules/fuel-logs/index.js";
import { createMaintenanceOrderRouter } from "./modules/maintenance-orders/index.js";
import { createFineRouter } from "./modules/fines/index.js";
import { createInsurancePolicyRouter } from "./modules/insurance-policies/index.js";
import { createDamageRouter } from "./modules/damages/index.js";
import { createCycleCountRouter, createInventoryItemRouter, createStockMovementRouter } from "./modules/inventory/index.js";
import { createMobileRouter } from "./modules/mobile/index.js";
import { createMobileYardFleetRouter } from "./modules/mobile-yard-fleet/yard-fleet.routes.js";
import { createNotificationRouter } from "./modules/notifications/index.js";
import { createNavigationRouter } from "./modules/navigation/index.js";
import { createModuleGate } from "./modules/navigation/module-gate.middleware.js";
import { createYardAreaGate } from "./modules/navigation/yard-area-gate.middleware.js";
import { createPlatformRouter } from "./modules/platform/index.js";
import { createServiceCatalogRouter } from "./modules/service-catalog/index.js";
import { createPriceTableRouter } from "./modules/price-tables/index.js";
import { createTariffRouter } from "./modules/tariffs/index.js";
import { createYardGroupRouter, createYardRouter } from "./modules/yard/index.js";
import { createDefaultYardService } from "./modules/yard/yard.service.js";
import { createPayoutRouter } from "./modules/payouts/payout.routes.js";
import { rejectPlatformIdentities } from "./modules/payouts/payout-platform-identity.js";
import { createJurisdictionRouter } from "./modules/jurisdiction/index.js";
import { createImpoundRouter } from "./modules/impound/index.js";
import { createAuthorityCredentialRouter, createAuthorityRemovalQueueRouter, createAuthorityUnitRouter } from "./modules/authority/index.js";
import { createExternalCredentialRouter } from "./modules/external-vehicle-status/index.js";
import type { AuthorityMobileAuthService } from "./modules/authority/index.js";
import { createLetterCadastrosRouter } from "./modules/letter-cadastros/index.js";
import { createChargeRouter } from "./modules/charging/index.js";
import { createReleaseRouter } from "./modules/release/index.js";
import { createImpoundPaymentRouter } from "./modules/impound-payments/index.js";
import { createAuctionRouter } from "./modules/auction/index.js";
import { createPatiosDashboardRouter } from "./modules/patios-dashboard/index.js";
import { createVehicleIdentityRouter } from "./modules/vehicle-identities/index.js";
import { createPurchaseQuoteRouter, createPublicPurchaseQuoteShareRouter } from "./modules/purchase-quotes/index.js";
import { createPurchaseOrderRouter } from "./modules/purchase-orders/index.js";
import { createServiceQuoteRouter } from "./modules/service-quotes/index.js";
import { createServiceQuoteItemRouter } from "./modules/service-quote-items/index.js";
import { createWorkOrderFinancialRouter } from "./modules/work-order-financials/index.js";
import { createWorkOrderCommentRouter } from "./modules/work-order-comments/index.js";
import { createWorkOrderAuditLogRouter } from "./modules/work-order-audit-logs/index.js";
import { receitaConfig, type ReceitaConfig } from "./modules/branches/branch-receita.js";
import { createBranchRouter } from "./modules/branches/index.js";
import { createProviderVehicleRouter } from "./modules/provider-vehicles/index.js";
import { createTowDriverRouter } from "./modules/tow-drivers/index.js";
import { createDefaultTowDriverService } from "./modules/tow-drivers/tow-driver.service.js";
import { createSupplierRouter } from "./modules/suppliers/index.js";
import { createFinancialAccountRouter } from "./modules/financial-accounts/index.js";
import { createFinancialTitleRouter } from "./modules/financial-titles/index.js";
import { createFinancialEntryRouter, createFinancialSettlementBatchRouter, createFinancialSettlementRouter } from "./modules/financial-entries/index.js";
import { createFinancialPeriodCloseRouter } from "./modules/financial-period-closes/index.js";
import { createFinancialCashSessionRouter, createYardCashSessionRouter } from "./modules/financial-cash-sessions/index.js";
import { createCashInRouter } from "./modules/financial-cash-sessions/cash-in.routes.js";
import { createCashOutRouter } from "./modules/financial-cash-sessions/cash-out.routes.js";
import { createChequeRouter } from "./modules/cheques/index.js";
import { createFinancialYardStampRouter } from "./modules/financial-yard-stamps/index.js";
import { createFinancialSummaryRouter } from "./modules/financial-summary/index.js";
import { createGroupPanelRouter } from "./modules/group-panel/index.js";
import { createFiscalRouter } from "./modules/fiscal/index.js";
import type { FiscalDocumentServiceResolver } from "./modules/fiscal/fiscal-document.controller.js";
import { createTagRouter } from "./modules/tags/index.js";
import { createGeographicCodeRouter } from "./modules/registry/geographic-codes/index.js";
import { createCepRouter } from "./modules/registry/geo/index.js";
import { createGeoRouter } from "./modules/geo/index.js";
import { createPoiRouter } from "./modules/pois/index.js";
import { createOperatorProfileRouter } from "./modules/operator-profiles/index.js";
import { createVehicleTypeRouter } from "./modules/vehicle-types/index.js";
import { createDocumentTypeRouter } from "./modules/document-types/index.js";
import { createHolidayRouter } from "./modules/holidays/index.js";
import { createFinancialClassificationRouter } from "./modules/registry/financial-classifications/index.js";
import { createProfessionalStatementRouter } from "./modules/professional-statements/index.js";
import { createTelemetryRouter, createVehicleTrackRouter } from "./modules/telemetry/index.js";
import { createAttachmentsRouter } from "./modules/attachments/index.js";
import { createTenantSettingsRouter } from "./modules/tenant-settings/index.js";
import { createTeamRouter } from "./modules/teams/index.js";
import { createFinancialInstitutionRouter } from "./modules/financial-institutions/index.js";
import { createVehicleOptionsRouter, createVehicleRouter } from "./modules/vehicles/index.js";
import { createWorkOrderRouter } from "./modules/work-orders/index.js";
import { createLegacyArchiveRouter } from "./modules/legacy-archive/index.js";
import { createFaqRouter } from "./modules/support/faq/index.js";
import { createReferenceDocumentRouter } from "./modules/support/documents/index.js";
import { createReportRouter } from "./modules/reports/index.js";
import type { PayoutServiceResolver } from "./modules/payouts/payout.controller.js";
import type { BillingReportServiceResolver } from "./modules/reports/billing/billing.controller.js";
import type { LegacyArchiveServiceResolver } from "./modules/legacy-archive/legacy-archive.controller.js";
import type { LegacyArchivePromotionServiceResolver } from "./modules/legacy-archive/legacy-archive-promotion.controller.js";
import { createApprovedLegacyArchiveInclusionContext } from "./modules/legacy-archive/legacy-archive-approved-inclusion-context.js";
import { createPrismaLegacyArchivePromotionService } from "./modules/legacy-archive/legacy-archive-promotion.service.js";
import { createRuntimeApprovalService, type ApprovalService } from "./modules/work-orders/approval.service.js";
import type { LegacyImportApprovedSource } from "./modules/legacy-import/legacy-import-approved-source.port.js";
import {
  createLegacyImportIssuesRouter,
  createLegacyImportRunOperation,
  createLegacyImportRunRouter,
  type LegacyImportRunDependencies,
} from "./modules/legacy-import/index.js";
import { createDefaultLegacyImportIssuesService, type LegacyImportIssuesServiceResolver } from "./modules/legacy-import/legacy-import-issues.controller.js";
import type { PersistentAuthorizationResolver } from "./modules/core-saas/middleware/persistent-rbac-context.middleware.js";
import { createLegacyMediaUploadRouter } from "./modules/legacy-import/index.js";
import type { LegacyMediaUploadServiceResolver } from "./modules/legacy-import/legacy-media-upload.controller.js";
import { createLegacyReconciliationRouter } from "./modules/legacy-import/reconciliation.routes.js";
import type { LegacyReconciliationServiceResolver } from "./modules/legacy-import/reconciliation.controller.js";
import { createLegacyRollbackRouter } from "./modules/legacy-import/rollback.routes.js";
import type { LegacyRollbackServiceResolver } from "./modules/legacy-import/rollback.controller.js";
import { healthRouter } from "./routes/health.routes.js";

// B-O6R-01 — opções de composição do app. `getIdentityLinkService` existe para a suíte sob ROLE
// REAL (§7, grupo do dba 1): o PrismaClient conectado como a role efêmera NOSUPERUSER é injetado
// no serviço de identidade e ESTE app o serve — a única configuração em que o RLS das transações
// centrais existe de verdade.
export type CreateAppOptions = {
  readonly resolveFiscalDocumentService?: FiscalDocumentServiceResolver;
  readonly receita?: ReceitaConfig;
  readonly resolvePayoutService?: PayoutServiceResolver;
  readonly resolveBillingReportService?: BillingReportServiceResolver;
  readonly getIdentityLinkService?: Parameters<typeof createIdentityLinkRouter>[0];
  readonly resolveLegacyArchiveService?: LegacyArchiveServiceResolver;
  readonly resolveLegacyArchivePromotionService?: LegacyArchivePromotionServiceResolver;
  readonly resolveLegacyImportIssuesService?: LegacyImportIssuesServiceResolver;
  readonly resolveLegacyImportIssuesAuthorization?: PersistentAuthorizationResolver;
  readonly legacyImportRun?: LegacyImportRunDependencies;
  readonly resolveLegacyImportRunAuthorization?: PersistentAuthorizationResolver;
  readonly resolveLegacyMediaUploadService?: LegacyMediaUploadServiceResolver;
  readonly resolveLegacyReconciliationService?: LegacyReconciliationServiceResolver;
  readonly resolveLegacyRollbackService?: LegacyRollbackServiceResolver;
  readonly getAuthorityMobileAuthService?: (() => Promise<AuthorityMobileAuthService>) | undefined;
};

function rejectMalformedJson(error: unknown, _request: Request, response: Response, next: NextFunction): void {
  if (error && typeof error === "object" && (error as { type?: unknown }).type === "entity.parse.failed") {
    response.status(400).json({ error: { code: "BAD_REQUEST", reason: "invalid_json", message: "The request body is not valid JSON." } });
    return;
  }
  next(error);
}

// Caminho de credencial nunca chega a logger/auditoria de erro, inclusive com barras/letras codificadas.
// Preserva request.url para o roteamento; originalUrl é usado apenas como contexto de diagnóstico.
// As rotas do Express ignoram caixa e barra final; a regra acompanha.
const TRUSTED_BROWSER_PATH = /^\/api\/v1\/auth\/(?:login|mfa\/verify|active-tenant)\/?$/i;

function redactPurchaseQuoteSharePath(request: Request, _response: Response, next: NextFunction): void {
  const original = request.originalUrl ?? request.url;
  const path = original.split("?")[0] ?? "";
  const decoded = path.replace(/%([0-9a-f]{2})/gi, (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))).replace(/\/+/g, "/");
  if (/^\/api\/v1\/purchase-quotes\/shared(?:\/|$)/i.test(decoded)) {
    request.originalUrl = "/api/v1/purchase-quotes/shared/[redacted]";
  }
  next();
}

function composeApprovedArchiveInclusion(
  source: LegacyImportApprovedSource,
  run: LegacyImportRunDependencies & { readCutoverDate: () => string | undefined },
  override?: LegacyArchivePromotionServiceResolver,
) {
  const context = createApprovedLegacyArchiveInclusionContext(source, async (tenantId, batchId) => {
    const { repository } = await run.resolveTarget();
    return repository.findBatch(tenantId, batchId);
  }, run.readCutoverDate);
  let approvalService: Promise<ApprovalService> | undefined;
  let promotionService: ReturnType<LegacyArchivePromotionServiceResolver> | undefined;
  const resolvePromotionService: LegacyArchivePromotionServiceResolver = override ??
    (() => promotionService ??= createPrismaLegacyArchivePromotionService(context, resolveApprovalService));
  const resolveApprovalService = (): Promise<ApprovalService> => approvalService ??= createRuntimeApprovalService(async (actor, approval) =>
    (await resolvePromotionService()).canSelfApproveInclusion(actor, approval));
  return { resolvePromotionService, resolveApprovalService };
}

export function createApp(service: ICoreSaasService, options: CreateAppOptions = {}): Express {
  const app = express();
  const importRun = options.legacyImportRun && {
    ...options.legacyImportRun,
    readCutoverDate: options.legacyImportRun.readCutoverDate ?? (() => env.LEGACY_M14_CUTOVER_DATE),
  };
  const archiveInclusion = importRun?.approvedSource
    ? composeApprovedArchiveInclusion(importRun.approvedSource, importRun, options.resolveLegacyArchivePromotionService)
    : undefined;
  app.use(redactPurchaseQuoteSharePath);
  // B-O6R-01 (§3.8) — sonda BEST-EFFORT do login sem organização: assíncrona, não aguardada,
  // captura total; jamais no caminho do arranque (src/server.ts fica INTOCADO — main().catch
  // derruba o processo, e esta sonda nunca chega lá).
  void import("./modules/auth/services/login-readiness.js")
    .then(({ triggerLoginReadinessProbe }) => triggerLoginReadinessProbe())
    .catch(() => {
      // Falha ao carregar/disparar a sonda nunca afeta o boot; a luz fica no default fail-closed.
    });
  // Ω3F-5b (veto §11.2 da cognicao) — resolver de NOME do usuário, composto AQUI (onde o core service já
  // está injetado) e passado aos routers que exibem autoria. Assim o DTO emite authorName/uploadedByName e
  // a UI mostra o NOME, nunca o UUID. Tenant-scoped; falha → null (rótulo neutro no front).
  const resolveUserName = createUserNameResolver(service);

  app.use(helmet());
  // P-SAN-CORS (Ω-INFRA-3): allowlist por ambiente. Vazio (dev/test) → `origin: true` reflete a
  // origem da requisição; em produção o gate do env.ts garante array não-vazio e sem curinga.
  // A autenticação é 100% Bearer. `credentials` só nas três rotas que criam ou leem o cookie "Confiar neste navegador por
  // 30 dias" (B-MFA-CONFIAR-30); em todas as outras o navegador não manda nem guarda cookie.
  app.use(cors((request, callback) => callback(null, {
    origin: env.CORS_ORIGINS.length > 0 ? env.CORS_ORIGINS : true,
    exposedHeaders: ["Content-Disposition", "Date"],
    credentials: TRUSTED_BROWSER_PATH.test((request as Request).path),
  })));
  // B-ASS-08b — webhook de cobrança, em `/api/v1/webhooks/billing/:provider`. Router PRÓPRIO, montado ANTES de
  // `express.json`, do `pinoHttp` e de QUALQUER `attachAuthenticatedActor` (o provedor não tem token nosso). A decisão
  // (canal desligado / provedor desconhecido / `enabled=false` / cofre indisponível) vem ANTES de qualquer parser e, quando
  // negativa, o router chama `next()` sem ler o corpo: quem responde é o 404 padrão de `/api/v1` lá embaixo — idêntico ao de
  // rota inexistente POR CONSTRUÇÃO (0.43), para qualquer corpo. Com o canal ligado o parser é LOCAL (`express.raw`, 256 KB)
  // porque a assinatura exige o corpo cru, e o pedido termina aqui (nunca chega ao log). Composição lazy em
  // webhooks/webhook-runtime.ts. git add src/app.ts, senão CI route_not_found.
  app.use(PROVIDER_WEBHOOK_MOUNT_PATH, createProviderWebhookRouter());
  app.use(BILLING_WEBHOOK_MOUNT_PATH, createSubscriptionBillingWebhookRouterForApp());
  // Link público contém segredo no path: termina antes de qualquer logger ou middleware de identidade.
  app.use("/api/v1/purchase-quotes/shared", createPublicPurchaseQuoteShareRouter());
  const strictJson = express.json({ limit: "2mb" });
  const groupManagerJson = express.json({ limit: "2mb", strict: false });
  function parseRequestJson(request: Request, response: Response, next: NextFunction) {
    if (/^\/api\/v1\/auth\/login\/?$/i.test(request.path)) response.setHeader("Cache-Control", "private, no-store");
    const isGroupManagerPost = request.method === "POST"
      && /^\/api\/v1\/platform\/billing\/economic-groups\/[^/]+\/managers\/?$/i.test(request.path);
    return (isGroupManagerPost ? groupManagerJson : strictJson)(request, response, next);
  }
  app.use(parseRequestJson);
  // B-ASS-05 (S10/F3) — JSON malformado NÃO ecoa o corpo. O tratador padrão do Express imprime o trecho do corpo no
  // stderr em desenvolvimento, e o corpo de `PUT …/credentials` é o segredo do provedor. Responde 400 no envelope da
  // casa, sem `err.body`, em qualquer NODE_ENV. git add src/app.ts.
  app.use(rejectMalformedJson);

  const logger = createHttpLogger({
    // B-ASS-08b — o router do webhook tira os cabeçalhos de segredo antes de passar o pedido adiante (R-WH-7); a redação
    // aqui é a segunda linha de defesa, para qualquer caminho que chegue ao log com esses nomes.
    redact: [
      "req.headers.authorization",
      // Segunda defesa: o serializador já não grava cabeçalho nenhum.
      "req.headers.cookie",
      'res.headers["set-cookie"]',
      `req.headers["${EXTERNAL_CREDENTIAL_HEADER}"]`,
      ...[...new Set([...WEBHOOK_SECRET_HEADERS, ...PROVIDER_WEBHOOK_SECRET_HEADERS])].map((name) => `req.headers["${name}"]`),
    ],
  });

  app.use(logger);
  app.use("/api/v1", healthRouter);
  // B-O6R-01 — vínculos de identidade (/auth/identity-links). Router PRÓPRIO, montado ANTES do
  // auth router. O alcance REAL desta montagem (R-ciclo1, B-8): paths não colidem e o middleware
  // JWT fica restrito a /identity-links — a montagem não intercepta /login, /refresh e /logout.
  // O que essas rotas mudaram neste bloco (claim identity_id, gravações do primeiro login
  // pós-migração) mudou nelas, em auth.routes.ts. git add src/app.ts, senão CI route_not_found.
  app.use("/api/v1/auth", createIdentityLinkRouter(options.getIdentityLinkService));
  // B-DEPLOY-ACESSOS-INICIAIS (F6) — a trava por área nas rotas de usuário sob /auth (redefinir senha e 2º fator), que
  // passam antes da trava de módulo. ANTES do auth router; o convite, que já separa por pátio, segue. git add src/app.ts.
  app.use("/api/v1/auth/users", attachAuthenticatedActor(), createYardAreaGate());
  app.use("/api/v1/auth", createAuthRouter({ getCoreSaasService: () => Promise.resolve(service), getAuthorityMobileAuthService: options.getAuthorityMobileAuthService }));
  // B-SAN3-18 (item 16) — o gate de módulo: recusa (403) toda chamada com JWT a uma área que a organização do ator não
  // contratou, e toda rota sem classe. Montado UMA vez, depois de /auth e antes da primeira montagem de organização.
  // A classe de cada rota está em src/modules/navigation/route-modules.ts. git add src/app.ts.
  // A identidade de plataforma é recusada por esta superfície antes do gate de módulo.
  app.use("/api/v1/payouts/yards/:yardId", attachAuthenticatedActor(), rejectPlatformIdentities);
  // Exact read-only surface: its router checks patios, both permissions and persisted yard reach.
  // Mounted here because the navigation inventory belongs to a separate delivery.
  app.use("/api/v1/mobile/yard-fleet", attachAuthenticatedActor(), createMobileYardFleetRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createModuleGate(service));
  app.use("/api/v1", createCutoverHttpGuard());
  // B-DEPLOY-ACESSOS-INICIAIS (F6) — quem não vê a empresa inteira não entra em área que ainda não separa por pátio. A
  // classe de cada rota está em src/modules/navigation/yard-areas.ts. O ator já foi posto na linha de cima.
  app.use("/api/v1", createYardAreaGate());
  // Ω-GATE: a rota de plataforma vem ANTES do me-router. O me-router monta no prefixo largo
  // "/api/v1" e aplica tenantContextMiddleware no topo; em produção isso interceptaria
  // /api/v1/platform/* com o motivo genérico "legacy_headers_disabled" antes do guard de
  // plataforma emitir "platform_legacy_headers_disabled". Plataforma primeiro preserva o motivo.
  app.use("/api/v1/platform", attachAuthenticatedActor(), createPlatformRouter(service));
  app.use("/api/v1", attachAuthenticatedActor(), createMeRouter(service, async (tenantId, userId) => {
    const tdService = await createDefaultTowDriverService();
    return tdService.getMeInfo(tenantId, userId);
  }, async (tenantId, userId) => {
    // Alcance EFETIVO, a mesma conta da trava por área: a tela só oferece o que o servidor deixa fazer.
    const { resolveActorReach } = await import("./modules/core-saas/access-scope/user-target-reach.js");
    const scope = await resolveActorReach({ tenantId, actorUserId: userId });
    return { organizationWide: scope.organizationWide };
  }, undefined, async (tenantId, userId) => {
    // B-SIDEBAR-NOME-PATIO — o alcance é o da lista de pátios; a pessoa e a organização vêm só do token.
    const yards = await createDefaultYardService();
    return yards.onlyReachableYard({ tenantId, userId, roles: [], permissions: [] });
  }));
  // B-CONFIGURACOES-USUARIO (F1) — a conta da própria pessoa: /me/account e /me/preferences. Logo depois do router de
  // `/me`, atrás do mesmo portão de sessão; pessoa e organização vêm só do token. git add src/app.ts, senão CI route_not_found.
  app.use("/api/v1", attachAuthenticatedActor(), createAccountRouter());
  // B-CADASTROS-COMPLETOS F1 — registro ÚNICO de critérios de criação, lido pela tela (marcar obrigatórios)
  // e pela cópia da virada; configuração da organização sem segredo nem recorte por pátio. git add src/app.ts.
  app.use("/api/v1", attachAuthenticatedActor(), createCreationRequirementsRouter());
  // Ω4C PR-11 — Sessões administrativas (listar ativas / revogar / histórico de acessos). Router NOVO
  // sob /api/v1 (git add src/app.ts, senão CI route_not_found). O serviço resolve o Prisma lazy.
  app.use("/api/v1", attachAuthenticatedActor(), createSessionAdminRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createMobileRouter(service));
  app.use("/api/v1/navigation", attachAuthenticatedActor(), createNavigationRouter(service));
  app.use("/api/v1", attachAuthenticatedActor(), createNotificationRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createChecklistRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createFieldOpsRealtimeRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createFieldLocationRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createVehiclePositionRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createVehicleAssignmentRouter(service));
  app.use("/api/v1", attachAuthenticatedActor(), createGeoRoutingRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createVehicleOptionsRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createWorkOrderRouter(undefined, resolveUserName, archiveInclusion?.resolveApprovalService));
  // B-LEG-M14-03 — leitor tenant-scoped do arquivo do sistema antigo. O prefixo é NÚCLEO, mas
  // módulo+tela continuam obrigatórios no router; identidades de plataforma são recusadas no serviço.
  app.use("/api/v1", attachAuthenticatedActor(), createLegacyArchiveRouter(
    options.resolveLegacyArchiveService,
    archiveInclusion?.resolvePromotionService ?? options.resolveLegacyArchivePromotionService,
  ));
  app.use("/api/v1", attachAuthenticatedActor(), createReportRouter(undefined, undefined, undefined, options.resolveBillingReportService, undefined, { resolveCoreSaasService: async () => service }));
  app.use("/api/v1", attachAuthenticatedActor(), createLegacyImportIssuesRouter(
    options.resolveLegacyImportIssuesService ?? (() => createDefaultLegacyImportIssuesService(importRun)),
    options.resolveLegacyImportIssuesAuthorization,
  ));
  app.use("/api/v1", attachAuthenticatedActor(), createLegacyImportRunRouter(
    createLegacyImportRunOperation(importRun),
    { resolveAuthorization: options.resolveLegacyImportRunAuthorization },
  ));
  // B-GRV-MIGRACAO-MIDIA — envio da virada por link temporário multipart; só tenant_admin (decisoes-dono.md:1742).
  app.use("/api/v1", attachAuthenticatedActor(), createLegacyMediaUploadRouter(options.resolveLegacyMediaUploadService));
  app.use("/api/v1", attachAuthenticatedActor(), createLegacyReconciliationRouter(options.resolveLegacyReconciliationService));
  app.use("/api/v1", attachAuthenticatedActor(), createLegacyRollbackRouter(options.resolveLegacyRollbackService));
  app.use("/api/v1", attachAuthenticatedActor(), createDashboardRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createCustomerRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createPartyRouter(withPersonalReadLog(createDefaultPartyService)));
  // B-LEG-M08-03 — pessoas do processo (papéis com retrato imutável) no dossiê de custódia.
  app.use("/api/v1", attachAuthenticatedActor(), createProcessPartyRouter());
  // B-LEG-M08-06 — documentos de saída do veículo (Autorização de Transporte, Termo do Condutor, Termo
  // da Oficina) gerados das pessoas do processo, com guarda por estado no servidor e registro
  // append-only de cada impressão. Router NOVO sob /api/v1.
  // Emitir exige release:process (existente); listar as impressões exige só impound:read. Montado junto
  // do router de pessoas do processo: o segmento exit-documents não colide com parties/release/charges.
  app.use("/api/v1", attachAuthenticatedActor(), createProcessDocumentRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createPartyAddressRouter());
  // B-ASS-04 · F9 — a organização vê a própria assinatura (núcleo, sem módulo; sem nenhum valor em dinheiro).
  app.use("/api/v1", attachAuthenticatedActor(), createSubscriptionBillingTenantRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createVehicleRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createFuelLogRouter(() => createDefaultFuelLogService(service)));
  app.use("/api/v1", attachAuthenticatedActor(), createMaintenanceOrderRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createFineRouter(service));
  app.use("/api/v1", attachAuthenticatedActor(), createInsurancePolicyRouter(service));
  app.use("/api/v1", attachAuthenticatedActor(), createDamageRouter(service));
  app.use("/api/v1", attachAuthenticatedActor(), createInventoryItemRouter(service));
  app.use("/api/v1", attachAuthenticatedActor(), createStockMovementRouter(service));
  app.use("/api/v1", attachAuthenticatedActor(), createCycleCountRouter(service));
  app.use("/api/v1", attachAuthenticatedActor(), createServiceCatalogRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createPriceTableRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createTariffRouter());
  // Ω5P PR-01 — Pátios de recolhimento (pátio físico + áreas hierárquicas + vagas + ocupação I1). Router NOVO
  // sob /api/v1 (git add src/app.ts, senão CI route_not_found). CRUD sob yard:read/create/update; a ocupação
  // (allocate/vacate/move) é serviço interno em PR-01 (superfície HTTP dirigida pela autoridade = PR-06).
  app.use("/api/v1", attachAuthenticatedActor(), createYardRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createPayoutRouter(options.resolvePayoutService));
  // B-CADASTROS-COMPLETOS (F3) — grupo de pátios (sem rota de apagar), mesma família yard de permissões.
  app.use("/api/v1", attachAuthenticatedActor(), createYardGroupRouter());
  // Ω5P PR-02 — Perfis normativos (parametrização nacional: prazos legais, diária, teto, checklist de liberação).
  // Router NOVO sob /api/v1 (git add src/app.ts, senão CI route_not_found). CRUD sob jurisdiction:read/create/
  // update + GET /jurisdiction-defaults (foundation dos defaults federais que charging PR-07/auction PR-09 leem).
  app.use("/api/v1", attachAuthenticatedActor(), createJurisdictionRouter());
  // Ω5P PR-05 — Custódia (NÚCLEO): ImpoundProcess + CustodyEvent hash-chain (I2) + máquina de estados (I1-I3).
  // Router NOVO sob /api/v1 (git add src/app.ts, senão CI route_not_found). CRUD do processo sob impound:read/
  // create/update; a FSM sob impound:transition; GET .../verify recomputa a cadeia. assignSpot/recepção/vistoria
  // = superfície HTTP de PR-06.
  app.use("/api/v1", attachAuthenticatedActor(), createImpoundRouter(undefined, undefined, undefined, undefined, undefined, undefined, undefined, resolveUserName));
  // Ω5P PR-07 — Motor de diárias (I4) + ledger de encargos. Router NOVO sob /api/v1 (git add src/app.ts, senão CI
  // route_not_found). GET .../charges (ledger) + .../charges/statement (memória de cálculo) sob charging:read;
  // POST .../charges (REMOVAL/ADDITIONAL/ADJUSTMENT manual) sob charging:create. A DIÁRIA é acumulada pelo job
  // (SISTEMA). Montado APÓS o impound router (paths .../charges não colidem com os do impound).
  app.use("/api/v1", attachAuthenticatedActor(), createChargeRouter(undefined, resolveUserName));
  // Ω5P PR-10a — Liberação do veículo (I5). Router NOVO sob /api/v1 (git add src/app.ts, senão CI route_not_found).
  // GET .../release (impound:read) · POST .../release/start|consume (impound:transition, os saltos da FSM) ·
  // .../release/recipient|checks (release:process) · .../release/approve (release:approve). QUITAÇÃO fica no
  // charging (.../charges/settle, charging:settle). Montado APÓS impound/charging (paths .../release não colidem).
  app.use("/api/v1", attachAuthenticatedActor(), createReleaseRouter());
  // B-PATIO-REC-01 — cobrança on-line da taxa de pátio (domínio, sem rede). Router NOVO sob /api/v1 (git add src/app.ts,
  // senão CI route_not_found). GET .../online-payment|online-payments (impound:read) · POST .../online-payment
  // (charging:online_payment). Sem o REC-04/REC-02a as portas recusam por padrão: 422 channel_disabled / payment_mode_unset.
  app.use("/api/v1", attachAuthenticatedActor(), createImpoundPaymentRouter());
  // Ω5P PR-12 — Elegibilidade ao leilão + regra dos 2-strikes (I8). Router NOVO sob /api/v1 (git add src/app.ts, senão
  // CI route_not_found). GET .../auction (impound:read) · POST .../auction/eligibility|/attempts (impound:transition,
  // os saltos da FSM de leilão). ZERO permissão nova. Montado APÓS impound/charging/release (paths .../auction não
  // colidem com nenhum literal existente).
  app.use("/api/v1", attachAuthenticatedActor(), createAuctionRouter());
  // Ω5P PR-20 — painel gerencial dos Pátios (dashboard consolidado). Router NOVO sob /api/v1 (git add src/app.ts,
  // senão CI route_not_found). GET /patios/dashboard/summary sob impound:read (REUSADA — sem permissão nova).
  // Só leitura/agregação sobre as fontes já existentes (occupancy/notificações/liquidação); ZERO tabela nova
  // para o painel em si. Montado APÓS impound/charging/release/auction (paths /patios/dashboard não colidem).
  app.use("/api/v1", attachAuthenticatedActor(), createPatiosDashboardRouter());
  // Ω-VID PR-02 — Identidade de veículo de TERCEIRO (ThirdPartyVehicleIdentity), DISTINTA da frota própria
  // (Vehicle). Router NOVO sob /api/v1 (git add src/app.ts, senão CI route_not_found). CRUD básico (create/get/
  // list/patch) sob impound:read/impound:update REUSADAS — SEM merge/unmerge (PR-04) e SEM backfill (PR-03).
  app.use("/api/v1", attachAuthenticatedActor(), createVehicleIdentityRouter());
  // Ω5P PR-18a — PROVISIONAMENTO da credencial da autoridade (authority-portal). Router NOVO sob /api/v1 (git add
  // src/app.ts, senão CI route_not_found). CRUD sob a permissão NOVA authority_credentials:manage (tenant_admin +
  // admins; SoD: NÃO manager/operator). A credencial é PRÓPRIA (≠ User do ERP); a AUTENTICAÇÃO da autoridade é o
  // BFF isolado (portal-app, /portal/v1/authority), NUNCA aqui. Paths /authority-credentials não colidem.
  app.use("/api/v1", attachAuthenticatedActor(), createAuthorityCredentialRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createExternalCredentialRouter());
  // B-LEG-M09-02 — unidades da autoridade (órgão/delegacia/UOP/setor): router PRÓPRIO, montado aqui e não dentro do router de
  // credenciais, para que os censos de pilha o percorram no nível 2. Permissões authority_units:* (já existentes).
  app.use("/api/v1", attachAuthenticatedActor(), createAuthorityUnitRouter());
  // Pedidos de remoção enviados pelos órgãos: a fila, a triagem, o aceite e a junção (permissões authority_removals:*).
  app.use("/api/v1", attachAuthenticatedActor(), createAuthorityRemovalQueueRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createLetterCadastrosRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createServiceQuoteRouter());
  // Ω3F-4a — Itens do Orçamento (/service-quotes/:id/items) em router próprio: o path não colide
  // com nenhuma rota do service-quotes router (que segue intocado neste bloco).
  app.use("/api/v1", attachAuthenticatedActor(), createServiceQuoteItemRouter());
  // Ω3F-3a — Financeiro da OS (/work-orders/:id/financial-items) em router próprio: o path não
  // colide com nenhuma rota do work-orders router (que segue intocado neste bloco).
  app.use("/api/v1", attachAuthenticatedActor(), createWorkOrderFinancialRouter());
  // Ω3F-5 — Comentários da OS (/work-orders/:id/comments) em router próprio: o path não colide com o
  // work-orders router (a antiga POST /comments foi removida de lá).
  app.use("/api/v1", attachAuthenticatedActor(), createWorkOrderCommentRouter(undefined, resolveUserName));
  // Ω3F-8a — Logs da OS (/work-orders/:id/audit-logs) em router próprio: leitura da auditoria filtrada
  // pela OS. Path não colide com o work-orders router; módulo separado evita o ciclo audit↔work-orders.
  app.use("/api/v1", attachAuthenticatedActor(), createWorkOrderAuditLogRouter(undefined, resolveUserName));
  app.use("/api/v1", attachAuthenticatedActor(), createBranchRouter(undefined, { ...receitaConfig(), ...options.receita }));
  app.use("/api/v1", attachAuthenticatedActor(), createSupplierRouter());
  // B-FROTA-COMPRAS fatia (b) — cotação de compra (chaves bloqueadas; 403 a quem não as tem).
  app.use("/api/v1", attachAuthenticatedActor(), createPurchaseQuoteRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createPurchaseOrderRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createProviderVehicleRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createTowDriverRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createFinancialAccountRouter());
  // B-FROTA-INTERLIGADA F3 — cartões da frota e as faturas deles.
  app.use("/api/v1", attachAuthenticatedActor(), createFleetCardRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createFinancialTitleRouter());
  // Ω4-4 — Caixa/Extrato + liquidação. Rotas próprias /financial-titles/:id/pay e
  // /financial-accounts/:id/balance não colidem com os routers de título/conta (3 segmentos). Vem DEPOIS.
  app.use("/api/v1", attachAuthenticatedActor(), createFinancialEntryRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createFinancialSettlementBatchRouter());
  // B-SEG-FINANCEIRO-CARIMBO (F1) — carimbo do pátio do dinheiro legado. Rotas só da organização inteira.
  app.use("/api/v1", attachAuthenticatedActor(), createFinancialYardStampRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createFinancialCashSessionRouter());
  // B-FECHA-BALCAO-CAIXA C1a — caixa do balcão (/yard-cash-sessions/*): abrir/fechar delegam ao B-J4 (E4).
  app.use("/api/v1", attachAuthenticatedActor(), createCashOutRouter());
  app.use("/api/v1", createCashInRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createYardCashSessionRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createFinancialSettlementRouter());
  // Ω4-6 — Fechamento de período (/financial-periods/*). Rotas próprias (não colidem com título/lançamento);
  // trava retroativa: fechar/reabrir a competência + snapshot congelado. Vem DEPOIS do financeiro.
  app.use("/api/v1", attachAuthenticatedActor(), createFinancialPeriodCloseRouter());
  // Ω4-7 — Cheque (instrumento de pagamento com ciclo próprio). Rotas /cheques/* e verbos dedicados
  // (/deposit,/clear,/bounce,/cancel). Compensar/devolver postam caixa via o serviço de lançamentos
  // (chokepoint de competência). Vem DEPOIS do financeiro (compõe com ele).
  app.use("/api/v1", attachAuthenticatedActor(), createChequeRouter());
  // Ω4-8 — Agregado financeiro (dashboard). GET /financial-summary: somas/contagens de título/lançamento/conta/
  // cheque computadas NO BACKEND (o front nunca soma; resolve P-Ω4-2B-KPI-AGREGADO). Read-only, vem DEPOIS.
  app.use("/api/v1", attachAuthenticatedActor(), createFinancialSummaryRouter());
  // B-GRUPO-GESTOR (1a) — Painel do grupo, só leitura. GET /group-panel/scope e /group-panel/summary: a porta é a marca de
  // gestor do grupo (passo 0, no serviço); cada pátio é lido no contexto dele, com a permissão do usuário local dali.
  // Nenhuma entrada do cliente escolhe organização. git add src/app.ts, senão CI route_not_found.
  app.use("/api/v1", attachAuthenticatedActor(), createGroupPanelRouter(service));
  app.use("/api/v1", attachAuthenticatedActor(), createFiscalRouter(undefined, options.resolveFiscalDocumentService));
  app.use("/api/v1", attachAuthenticatedActor(), createTagRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createGeographicCodeRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createCepRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createGeoRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createPoiRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createVehicleTypeRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createDocumentTypeRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createHolidayRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createFinancialClassificationRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createOperatorProfileRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createProfessionalStatementRouter());
  // Ω4C PR-12 — console de Telemetria (Quilometragem/Rastreamento/Recusas/Acessos/Dispositivos). Router NOVO
  // sob /api/v1 (git add src/app.ts, senão CI route_not_found). telemetry:read; km/rastreamento on-read via
  // haversine (sem materialização). A INGESTÃO entra pela rota do mobile (/mobile/telemetry).
  app.use("/api/v1", attachAuthenticatedActor(), createTelemetryRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createVehicleTrackRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createAttachmentsRouter(undefined, resolveUserName));
  app.use("/api/v1", attachAuthenticatedActor(), createTenantSettingsRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createTeamRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createFaqRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createReferenceDocumentRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createProviderRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createFinancialInstitutionRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createFieldDispatchRouter(service));
  // J-MAPAS-7 — Índice de conclusão de OS por técnico. GET /operations/technician-performance: agregado
  // READ-ONLY (concluídas÷atribuídas por operador) sobre work_orders, computado NO BACKEND, tenant-scoped
  // (RLS). Alimenta o ranking de alocação do Mapa Operacional. Path não colide com /operations/dispatches.
  app.use("/api/v1", attachAuthenticatedActor(), createTechnicianPerformanceRouter());
  // Série temporal de OS. GET /operations/work-orders-timeseries: agregado READ-ONLY sobre work_orders,
  // por DIA (bucket em America/Sao_Paulo, mesmo fuso de negócio da competência) com ZERO-FILL server-side —
  // criadas/concluídas/canceladas ao longo da janela (default 30 dias). Alimenta os gráficos temporais reais
  // do Dashboard. Tenant-scoped (RLS). Path não colide com /operations/technician-performance nem /dispatches.
  app.use("/api/v1", attachAuthenticatedActor(), createWorkOrderTimeseriesRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createCommissionRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createExpenseManagementRouter());
  app.use("/api/v1", attachAuthenticatedActor(), createCoreSaasRouter(service));
  app.use("/api/v1", (_request, response) => {
    response.status(404).json({
      error: {
        code: "NOT_FOUND",
        reason: "route_not_found",
        message: "Route not found.",
      },
    });
  });

  installFinalErrorHandler(app, logger.logger);
  return app;
}

// Preserved for test compatibility: uses the same coreSaasService singleton
// that tests reference via coreSaasService.reset(), so resets affect this app.
export const app = createApp(new MemoryCoreSaasAdapter(coreSaasService));
