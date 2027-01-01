import { Router, type Response } from "express";

import { env } from "../../config/env.js";
import { createDefaultNavigationService, type NavigationService } from "../mobile-navigation/navigation.service.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { requireAnyPermission, requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import type { ICoreSaasService } from "../core-saas/services/core-saas-service.interface.js";
import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import {
  createPersistentRbacContextMiddleware,
  type PersistentAuthorizationResolver,
} from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { createDefaultExpenseManagementService } from "../expense-management/expense-management.service.js";
import { ImpoundChecklistLinkController } from "../impound/impound.checklist-link.controller.js";
import { createDefaultImpoundChecklistLinkService } from "../impound/impound.checklist-link.service.js";
import { createDefaultInventoryService } from "../inventory/inventory.service.js";
import { createDefaultWorkOrderService } from "../work-orders/work-order.service.js";
import { buildMobileAccess, MOBILE_TOW_APP_PERMISSION } from "./mobile-access.js";
import { resolveMobileYardAccess, type MobileYardContextReader } from "./mobile-yard-access.js";
import { readMobileYardContext } from "./mobile-yard-access-reader.js";
import {
  resolveMobileTowAccess,
  type MobileTowDeps,
  type MobileTowResult,
} from "./mobile-tow-access.js";
import { createTowAccessReaderDeps } from "../tow-drivers/tow-driver.service.js";
import { createDefaultFieldDispatchService } from "../field-dispatch/field-dispatch.service.js";
import { syncMobileChecklistActions } from "./mobile-checklist-sync.js";
import { syncMobileDispatchActions } from "./mobile-dispatch-sync.js";
import { syncMobileEvidenceActions } from "./mobile-evidence-sync.js";
import { uploadMobileEvidenceFile } from "./mobile-evidence-upload.js";
import { MOBILE_INVENTORY_SYNC_PERMISSION, syncMobileInventoryActions } from "./mobile-inventory-sync.js";
import { syncMobileTelemetry } from "./mobile-telemetry-sync.js";
import { syncMobileWorkOrderActions } from "./mobile-work-order-sync.js";

type ExpenseCategoryDto = {
  readonly id: string;
  readonly name: string;
  readonly policy: {
    readonly receiptRequired: boolean;
    readonly defaultLimit: number | null;
  };
};

type CapabilityStatus = "implemented" | "planned" | "unavailable" | "partial";

type FeatureFlagDto = {
  readonly enabled: boolean;
  readonly status: CapabilityStatus;
  readonly reason?: string;
};

const BOOTSTRAP_CONTRACT_VERSION = "2026-06-14.b098a";
const BOOTSTRAP_SCHEMA_VERSION = 2;
const BOOTSTRAP_TTL_SECONDS = 300;
const BOOTSTRAP_STALE_WHILE_REVALIDATE_SECONDS = 900;
const MOBILE_APP_MIN_SUPPORTED_VERSION = "0.1.0";
const MOBILE_APP_RECOMMENDED_VERSION = "0.1.0";
const MOBILE_CATALOG_VERSION = "mobile-catalogs:v1";

// B-LEG-M10-03b (R3.2/A-4) — o resolvedor do RBAC persistente fica INJETÁVEL (mesmo padrão de
// `navigation.routes.ts`): produção usa o resolvedor real; o arnês de memória injeta o grant vigente de
// `mobile:tow:intake`. Nenhuma guarda `requirePermission` entra como middleware desta rota (G-1 fica no
// `processAction`, por item).
type MobileRouterOptions = {
  readonly resolveAuthorization?: PersistentAuthorizationResolver;
  readonly resolveNavigationService?: () => Promise<NavigationService>;
  readonly readYardContext?: MobileYardContextReader;
};

export function createMobileRouter(
  service: ICoreSaasService,
  options: MobileRouterOptions = {},
): Router {
  const router = Router();
  const resolveNavigationService = options.resolveNavigationService ?? createDefaultNavigationService;
  let inventoryServicePromise: ReturnType<typeof createDefaultInventoryService> | undefined;
  let workOrderServicePromise: ReturnType<typeof createDefaultWorkOrderService> | undefined;
  let yardChecklistServicePromise: ReturnType<typeof createDefaultImpoundChecklistLinkService> | undefined;

  const resolveInventoryService = () => inventoryServicePromise ??= createDefaultInventoryService(service);
  const resolveWorkOrderService = () => workOrderServicePromise ??= createDefaultWorkOrderService();
  const resolveYardChecklistService = () =>
    yardChecklistServicePromise ??= createDefaultImpoundChecklistLinkService();
  // B-APP-ACEITE-DESPACHO — o serviço de despacho, lazy (memória compartilhada ou Prisma+RLS).
  const resolveFieldDispatchService = () => createDefaultFieldDispatchService(service);

  // B-LEG-M10-01p: leitores do `access.tow` resolvidos lazy (memória compartilhada ou Prisma+RLS).
  let towReaderDepsPromise: ReturnType<typeof createTowAccessReaderDeps> | undefined;
  const resolveTowReaderDeps = () => towReaderDepsPromise ??= createTowAccessReaderDeps();

  const yardChecklistController = new ImpoundChecklistLinkController(resolveYardChecklistService);

  router.use(tenantContextMiddleware);
  // B-LEG-M10-01a (L-3, item 046 da paridade) — o app passa a ler o perfil DO BANCO, como os outros 70
  // roteadores: o ajuste por organização (D-MIG-M11-PERFIS) e a negação individual (B-LEG-M04-02a) valem
  // aqui como valem na web. Com o caminho "/mobile" de propósito: este roteador é montado em /api/v1 e um
  // router.use sem caminho consultaria o banco em TODA requisição que o atravessa, inclusive as que não
  // são do app.
  router.use("/mobile", createPersistentRbacContextMiddleware({
    // EM-M1003-B-R4:resolve-authorization — injeta o resolvedor (produção: o real; arnês: grant vigente).
    resolveAuthorization: options.resolveAuthorization,
  }));

  router.get(
    "/mobile/bootstrap",
    handleAsyncRoute(async (request, response) => {
      const actor = request.tenantContext;

      if (!actor?.tenantId) {
        sendForbidden(response, "tenant_required", "Tenant context is required.");
        return;
      }

      if (!actor.userId || actor.userId === "anonymous") {
        sendForbidden(response, "user_required", "User context is required.");
        return;
      }

      if (actor.roles.length === 0) {
        sendForbidden(response, "role_required", "Role is required.");
        return;
      }

      const [tenant, user, expenseCategories] = await Promise.all([
        service.getTenantForActor(actor.tenantId, actor.tenantId),
        service.getUserForTenant(actor.userId, actor.tenantId),
        listExpenseCategoriesForBootstrap(actor),
      ]);
      // B-O6R-01 (Ω6R-TEN-001) — available_tenants vem dos VÍNCULOS da identidade do ator JWT,
      // nunca da correlação por e-mail. Requisição por header legado (dev/test) não alcança o
      // fluxo de identidade (§3.7): fail-closed para a organização corrente apenas.
      const jwtActor = request.actor;
      const memberships = jwtActor
        ? await service.listTenantsForIdentity(jwtActor)
        : [{ tenant, user }];
      const serverTime = new Date();
      const expiresAt = new Date(serverTime.getTime() + BOOTSTRAP_TTL_SECONDS * 1000);
      const featureFlags = buildFeatureFlags(tenant.modules, actor);
      // B-LEG-M10-01p: canal primeiro, depois leitura do vínculo. Sem permissão → tow null + reason
      // profile_without_tow_app; com permissão → resolve o vínculo único (ou ambiguous/not_linked).
      const towResolution = await resolveTowAccessForActor(actor, await resolveTowReaderDeps());
      const navigation = await (await resolveNavigationService()).settings.bootstrap(actor.tenantId);
      const yardAccess = await resolveMobileYardAccess(actor, tenant.modules, options.readYardContext ?? readMobileYardContext);

      response.json({
        data: {
          contract: {
            name: "mobile_bootstrap",
            version: BOOTSTRAP_CONTRACT_VERSION,
            schemaVersion: BOOTSTRAP_SCHEMA_VERSION,
            status: "expanded",
            generatedAt: serverTime.toISOString(),
          },
          mobile_app: {
            platform: "flutter",
            min_supported_version: MOBILE_APP_MIN_SUPPORTED_VERSION,
            recommended_version: MOBILE_APP_RECOMMENDED_VERSION,
            bootstrap_contract_version: BOOTSTRAP_CONTRACT_VERSION,
          },
          cache: {
            ttl_seconds: BOOTSTRAP_TTL_SECONDS,
            stale_while_revalidate_seconds: BOOTSTRAP_STALE_WHILE_REVALIDATE_SECONDS,
            generated_at: serverTime.toISOString(),
            expires_at: expiresAt.toISOString(),
            cache_key: buildBootstrapCacheKey(tenant.id, user.id),
            vary_by: ["tenant", "user", "roles", "permissions", "modules"],
          },
          tenant: {
            id: tenant.id,
            name: tenant.name,
          },
          available_tenants: memberships.map((m) => ({
            tenantId: m.tenant.id,
            displayName: m.tenant.name,
            userRole: m.user.roles[0] ?? "tenant_member",
          })),
          user: {
            id: user.id,
            name: user.name,
            email: user.email,
          },
          roles: [...actor.roles],
          permissions: [...actor.permissions],
          modules: tenant.modules.map((key) => ({
            key,
            enabled: true,
          })),
          feature_flags: featureFlags,
          navigation,
          mobile_policy: buildMobilePolicy(),
          access: buildMobileAccess(actor.permissions, towResolution, {
            roles: actor.roles,
            adminEntry: env.MOBILE_APP_ADMIN_ENTRY,
          }, yardAccess),
          catalogs: buildCatalogs(tenant.modules, actor, expenseCategories),
          expenseCategories,
          serverTime: serverTime.toISOString(),
          sync: {
            workOrdersCursor: null,
            checklistsCursor: null,
            expensesCursor: null,
            inventoryCursor: null,
            evidenceCursor: null,
          },
        },
      });
    }),
  );

  router.post(
    "/mobile/work-orders/:workOrderId/navigation-route",
    requirePermission(MOBILE_TOW_APP_PERMISSION),
    requirePermission("work_orders:update"),
    handleAsyncRoute(async (request, response) => {
      const actor = request.tenantContext!;
      const workOrderId = typeof request.params.workOrderId === "string" ? request.params.workOrderId : "";
      response.setHeader("Cache-Control", "no-store");
      response.json({ data: await (await resolveNavigationService()).route(actor, workOrderId, request.body) });
    }),
  );

  router.post(
    "/mobile/sync/work-order-actions",
    handleAsyncRoute(async (request, response) => {
      response.json({
        data: await syncMobileWorkOrderActions(request.tenantContext, request.body ?? {}, resolveWorkOrderService, { dispatches: resolveFieldDispatchService }),
      });
    }),
  );

  // ── B-LEG-M02-03a · vistoria de pátio feita no app (contrato do servidor, sem UI nesta fatia) ────────────
  // Lista ESTREITA das custódias do recorte do ator. A OS não é obrigatória: o caminhão de terceiro chega sem
  // ordem de serviço e é justamente ele que o guincheiro precisa achar aqui. Guarda `impound:read` (Emenda 1 ·
  // E2); o recorte de filial/UOP/pátio vem do ator autenticado no serviço, nunca de parâmetro do cliente.
  router.get(
    "/mobile/yard-processes",
    requirePermission("impound:read"),
    handleAsyncRoute(async (request, response) => {
      response.json((await yardChecklistController.listYardProcesses(request)).body);
    }),
  );

  // O modelo PUBLICADO que o tipo cadastrado do processo escolhe, mais o estado da vistoria daquela fase —
  // pré-requisito da criação, daí a guarda `impound:yard_checklist_create` OU `impound:read` (Emenda 1 · E2).
  // Resposta allowlisted: ids opacos, tipo, fase, modelo/versão/componentes e estado; sem binário nem base64.
  router.get(
    "/mobile/yard-checklists/:processId/available",
    requireAnyPermission(["impound:yard_checklist_create", "impound:read"]),
    handleAsyncRoute(async (request, response) => {
      response.json((await yardChecklistController.yardChecklistAvailability(request)).body);
    }),
  );

  router.post(
    "/mobile/sync/checklist-actions",
    handleAsyncRoute(async (request, response) => {
      response.json({
        data: await syncMobileChecklistActions(request.tenantContext, request.body ?? {}),
      });
    }),
  );

  // B-APP-ACEITE-DESPACHO — o técnico aceita ou recusa a OS que a central lhe enviou. Decidir é mudar o status do
  // próprio despacho, a mesma permissão de `PATCH /operations/dispatches/:id/status`; o escopo (só o despacho do ator)
  // e a organização vêm da sessão e são conferidos por item no serviço.
  router.post(
    "/mobile/sync/dispatch-actions",
    requirePermission("field_dispatch:update"),
    handleAsyncRoute(async (request, response) => {
      response.json({
        data: await syncMobileDispatchActions(request.tenantContext, request.body ?? {}, await resolveFieldDispatchService()),
      });
    }),
  );

  router.post(
    "/mobile/sync/inventory-actions",
    handleAsyncRoute(async (request, response) => {
      const actor = request.tenantContext;
      let tenantModulesPromise: Promise<readonly string[]> | undefined;
      const workOrdersModuleEnabled = async () => {
        if (!actor?.tenantId) return false;
        try {
          tenantModulesPromise ??= service
            .getTenantForActor(actor.tenantId, actor.tenantId)
            .then((tenant) => tenant.modules);
          return hasModule(await tenantModulesPromise, "work_orders");
        } catch {
          throw {
            statusCode: 503,
            code: "SERVICE_UNAVAILABLE",
            reason: "module_lookup_unavailable",
            message: "Organization modules could not be checked right now.",
          };
        }
      };
      const [inventory, workOrders] = await Promise.all([
        resolveInventoryService(),
        resolveWorkOrderService(),
      ]);
      response.json({
        data: await syncMobileInventoryActions(actor, request.body ?? {}, {
          inventory,
          workOrders,
          workOrdersModuleEnabled,
        }),
      });
    }),
  );

  router.post(
    "/mobile/sync/evidence-actions",
    handleAsyncRoute(async (request, response) => {
      response.json({
        data: await syncMobileEvidenceActions(request.tenantContext, request.body ?? {}),
      });
    }),
  );

  router.post(
    "/mobile/evidence-uploads",
    handleAsyncRoute(async (request, response) => {
      response.status(201).json({
        data: await uploadMobileEvidenceFile(request.tenantContext, request),
      });
    }),
  );

  // Ω4C PR-12 — ingestão de telemetria em lote (heartbeat GPS consent-gated + acessos + recusas). Reusa
  // field_location:send; consent-gate + idempotência (client_action_id) no serviço de telemetria.
  router.post(
    "/mobile/telemetry",
    handleAsyncRoute(async (request, response) => {
      response.json({
        data: await syncMobileTelemetry(request),
      });
    }),
  );

  return router;
}

function buildFeatureFlags(
  modules: readonly string[],
  actor: AuthenticatedActor,
): Record<string, FeatureFlagDto> {
  return {
    mobile_bootstrap_expanded: {
      enabled: true,
      status: "implemented",
    },
    expense_management: {
      enabled: hasModule(modules, "expense_management") && canReadExpenseBootstrapCatalog(actor),
      status: hasModule(modules, "expense_management") ? "implemented" : "unavailable",
      ...(hasModule(modules, "expense_management") ? {} : { reason: "module_disabled" }),
    },
    work_orders: {
      enabled: hasModule(modules, "work_orders") && hasPermission(actor, "work_orders:read"),
      status: hasModule(modules, "work_orders") ? "implemented" : "unavailable",
      ...(hasModule(modules, "work_orders") ? {} : { reason: "module_disabled" }),
    },
    checklists: {
      enabled: hasModule(modules, "tenant_checklist") && hasPermission(actor, "checklist_runs:read"),
      status: hasModule(modules, "tenant_checklist") ? "implemented" : "unavailable",
      ...(hasModule(modules, "tenant_checklist") ? {} : { reason: "module_disabled" }),
    },
    notifications: {
      enabled: hasModule(modules, "notifications") && hasPermission(actor, "notifications:read"),
      status: hasModule(modules, "notifications") ? "implemented" : "unavailable",
      ...(hasModule(modules, "notifications") ? {} : { reason: "module_disabled" }),
    },
    field_location: {
      enabled: hasModule(modules, "field_operations") && (
        hasPermission(actor, "field_location:send") ||
        hasPermission(actor, "field_location:read") ||
        hasPermission(actor, "field_location:history")
      ),
      status: hasModule(modules, "field_operations") ? "implemented" : "unavailable",
      ...(hasModule(modules, "field_operations") ? {} : { reason: "module_disabled" }),
    },
    expense_sync: {
      enabled: hasModule(modules, "expense_management") && canReadExpenseBootstrapCatalog(actor),
      status: "implemented",
    },
    work_order_sync: {
      enabled: hasModule(modules, "work_orders") && (
        hasPermission(actor, "work_orders:status") ||
        hasPermission(actor, "work_orders:assign")
      ),
      status: hasModule(modules, "work_orders") ? "implemented" : "unavailable",
      ...(hasModule(modules, "work_orders") ? {} : { reason: "module_disabled" }),
    },
    checklist_sync: {
      enabled: hasModule(modules, "tenant_checklist") && (
        hasPermission(actor, "checklist_runs:update") ||
        hasPermission(actor, "checklist_runs:complete")
      ),
      status: hasModule(modules, "tenant_checklist") ? "partial" : "unavailable",
      reason: hasModule(modules, "tenant_checklist") ? "minimal_replay_contract" : "module_disabled",
    },
    inventory_mobile: {
      enabled: hasModule(modules, "inventory") && hasPermission(actor, "inventory.read"),
      status: hasModule(modules, "inventory") ? "implemented" : "unavailable",
      ...(hasModule(modules, "inventory") ? {} : { reason: "module_disabled" }),
    },
    inventory_sync: {
      enabled: hasModule(modules, "inventory") && hasPermission(actor, MOBILE_INVENTORY_SYNC_PERMISSION),
      status: hasModule(modules, "inventory") ? "implemented" : "unavailable",
      ...(hasModule(modules, "inventory") ? {} : { reason: "module_disabled" }),
    },
    generic_evidence_upload: {
      enabled: (
        hasModule(modules, "work_orders") && hasPermission(actor, "work_orders:update")
      ) || (
        hasModule(modules, "field_operations") && hasPermission(actor, "field_location:send")
      ),
      status: hasModule(modules, "work_orders") || hasModule(modules, "field_operations") ? "partial" : "unavailable",
      reason: hasModule(modules, "work_orders") || hasModule(modules, "field_operations")
        ? "metadata_and_binary_upload_partial"
        : "module_disabled",
    },
  };
}

function buildMobilePolicy() {
  return {
    auth: {
      bearer_required: true,
      legacy_headers: "development_test_only",
      tenant_source: "authenticated_actor",
    },
    cache: {
      bootstrap_ttl_seconds: BOOTSTRAP_TTL_SECONDS,
      stale_while_revalidate_seconds: BOOTSTRAP_STALE_WHILE_REVALIDATE_SECONDS,
    },
    sync: {
      actions_enabled: true,
      read_only_bootstrap: false,
      client_action_id_required: true,
      max_batch_size: 50,
      retry_backoff_seconds: [10, 30, 120],
      implemented_domains: ["expenses", "work_orders", "inventory"],
      partial_domains: ["checklists", "evidence"],
      planned_domains: [],
    },
    evidence: {
      checklist_attachments: "implemented",
      work_order_evidence: "partial",
      generic_upload: "partial",
      max_upload_mb: 10,
      allowed_mime_types: ["image/jpeg", "image/png"],
    },
    diagnostics: {
      safe_logs_only: true,
      include_tokens: false,
      include_private_file_paths: false,
    },
  };
}

function buildCatalogs(
  modules: readonly string[],
  actor: AuthenticatedActor,
  expenseCategories: readonly ExpenseCategoryDto[],
) {
  const canReadExpenseCatalog = canReadExpenseBootstrapCatalog(actor);

  return {
    version: MOBILE_CATALOG_VERSION,
    modules: {
      status: "implemented",
      version: buildVersion("modules", modules),
      items: modules.map((key) => ({
        key,
        enabled: true,
      })),
    },
    permissions: {
      status: "implemented",
      version: buildVersion("permissions", actor.permissions),
      items: [...actor.permissions],
    },
    expense_categories: {
      status: canReadExpenseCatalog ? "implemented" : "unavailable",
      version: "expense-categories:v1",
      reason: canReadExpenseCatalog ? null : "permission_required",
      items: expenseCategories,
    },
    endpoints: {
      status: "partial",
      version: "mobile-endpoints:v1",
      items: [
        endpointCatalogItem("auth_login", "POST /api/v1/auth/login", "implemented"),
        endpointCatalogItem("auth_refresh", "POST /api/v1/auth/refresh", "implemented"),
        endpointCatalogItem("mobile_bootstrap", "GET /api/v1/mobile/bootstrap", "implemented"),
        endpointCatalogItem("work_orders", "GET /api/v1/work-orders", "implemented"),
        endpointCatalogItem("mobile_checklists", "GET /api/v1/mobile/checklists/available", "implemented"),
        endpointCatalogItem("expense_sync", "POST /api/v1/mobile/sync/expense-actions", "implemented"),
        endpointCatalogItem("notifications", "GET /api/v1/notifications", "implemented"),
        endpointCatalogItem("field_location_send", "POST /api/v1/mobile/field-locations", "implemented"),
        endpointCatalogItem("work_order_sync", "POST /api/v1/mobile/sync/work-order-actions", "implemented"),
        endpointCatalogItem("checklist_sync", "POST /api/v1/mobile/sync/checklist-actions", "partial"),
        endpointCatalogItem("technician_stock", "GET /api/v1/mobile/technician/stock", "implemented"),
        endpointCatalogItem("inventory_sync", "POST /api/v1/mobile/sync/inventory-actions", "implemented"),
        endpointCatalogItem("evidence_sync", "POST /api/v1/mobile/sync/evidence-actions", "partial"),
        endpointCatalogItem("evidence_upload", "POST /api/v1/mobile/evidence-uploads", "partial"),
      ],
    },
  };
}

function endpointCatalogItem(
  key: string,
  endpoint: string,
  status: CapabilityStatus,
) {
  return {
    key,
    endpoint,
    status,
  };
}

async function listExpenseCategoriesForBootstrap(
  actor: AuthenticatedActor,
): Promise<ExpenseCategoryDto[]> {
  if (!canReadExpenseBootstrapCatalog(actor)) {
    return [];
  }

  const service = await createDefaultExpenseManagementService();

  return service.listCategories().items.map((category) => ({
    id: category.key,
    name: category.label,
    policy: {
      receiptRequired: category.receiptRequired,
      defaultLimit: category.defaultLimit ?? null,
    },
  }));
}

function buildBootstrapCacheKey(tenantId: string, userId: string): string {
  return `mobile-bootstrap:${BOOTSTRAP_CONTRACT_VERSION}:tenant:${tenantId}:user:${userId}`;
}

function buildVersion(prefix: string, values: readonly string[]): string {
  return `${prefix}:${values.length}:${values.join("|")}`;
}

function hasModule(modules: readonly string[], moduleKey: string): boolean {
  return modules.includes(moduleKey);
}

function hasPermission(
  actor: AuthenticatedActor,
  permission: AuthenticatedActor["permissions"][number],
): boolean {
  return actor.permissions.includes(permission);
}

function canReadExpenseBootstrapCatalog(actor: AuthenticatedActor): boolean {
  return actor.permissions.some((permission) =>
    permission === "expense_policy:read" ||
    permission === "expense_report:read" ||
    permission === "expense_report:read_own" ||
    permission === "expense_report:create"
  );
}

// B-LEG-M10-01p: cabo-de-leitura do `access.tow`. PREDICADO DE CANAL PRIMEIRO ([EM2-A2]): sem
// `mobile:tow:access` nada é lido — retorna null imediatamente. Com a permissão, delega ao resolvedor puro.
// A guarda `if (!permissions.includes(...)) return null` é a âncora da mutação MTA-1: removê-la faria a
// leitura acontecer sem o canal do app do guincho.
export async function resolveTowAccessForActor(
  actor: Pick<AuthenticatedActor, "permissions" | "tenantId" | "userId">,
  deps: MobileTowDeps,
): Promise<MobileTowResult | null> {
  if (!actor.permissions.includes(MOBILE_TOW_APP_PERMISSION)) {
    return null;
  }
  return resolveMobileTowAccess({ tenantId: actor.tenantId, userId: actor.userId }, deps);
}

function sendForbidden(
  response: Response,
  reason: string,
  message: string,
): void {
  response.status(403).json({
    error: {
      code: "FORBIDDEN",
      reason,
      message,
    },
  });
}
