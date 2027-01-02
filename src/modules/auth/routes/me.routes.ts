import { Router } from "express";

import { tenantContextMiddleware } from "../../core-saas/middleware/tenant-context.middleware.js";
import { createPersistentRbacContextMiddleware } from "../../core-saas/middleware/persistent-rbac-context.middleware.js";
import { handleAsyncRoute } from "../../core-saas/routes/http.js";
import type { ICoreSaasService } from "../../core-saas/services/core-saas-service.interface.js";
import { seesReportMoney } from "../../core-saas/permissions/legacy-finance-reports.js";
import { CoreSaasError } from "../../core-saas/types/core-saas.types.js";
import { redactVehicleMarginReportValues, restrictVehicleMarginReportToYards } from "../../impound-payments/vehicle-margin-report.service.js";

export type TowDriverMeResolver = (tenantId: string, userId: string) => Promise<{
  readonly id: string;
  readonly supplierId?: string;
  readonly fullName?: string;
  readonly usualVehicleId?: string;
} | undefined>;

export type AccessScopeMeResolver = (
  tenantId: string,
  userId: string,
) => Promise<{ readonly organizationWide: boolean }>;

type OnlyYardMeResolver = (tenantId: string, userId: string) => Promise<{ readonly id: string; readonly name: string } | null>;

export function createMeRouter(
  service: ICoreSaasService,
  resolveTowDriver?: TowDriverMeResolver,
  resolveAccessScope?: AccessScopeMeResolver,
  resolvePersonalData: (tenantId: string, userId: string) => Promise<import("../../account/personal-data.store.js").PersonalDataStatus | null> = readPersonalDataStatus,
  resolveOnlyYard?: OnlyYardMeResolver,
): Router {
  const router = Router();

  // Este router é montado no prefixo amplo /api/v1. Limitar os middlewares a
  // /me evita interceptar rotas irmãs (como /navigation/menu) antes do router dono.
  router.use(
    "/me",
    tenantContextMiddleware,
    createPersistentRbacContextMiddleware(),
  );

  router.get(
    "/me",
    handleAsyncRoute(async (request, response) => {
      const actor = request.tenantContext;

      if (!actor?.userId || actor.userId === "anonymous") {
        response.status(401).json({
          error: { code: "UNAUTHORIZED", message: "Authentication required." },
        });
        return;
      }

      if (!actor.tenantId) {
        response.status(401).json({
          error: { code: "UNAUTHORIZED", message: "Tenant context required." },
        });
        return;
      }

      try {
        const [user, tenant] = await Promise.all([
          service.getUserForTenant(actor.userId, actor.tenantId),
          service.getTenantForActor(actor.tenantId, actor.tenantId),
        ]);

        const towDriver = await resolveTowDriverActor(resolveTowDriver, actor.tenantId, actor.userId);
        const scope = await resolveAccessScopeActor(resolveAccessScope, actor.tenantId, actor.userId);
        const personalData = await resolvePersonalData(actor.tenantId, actor.userId);
        const onlyYard = await resolveOnlyYardActor(resolveOnlyYard, actor.tenantId, actor.userId);

        response.json({
          data: {
            user: {
              id: user.id,
              name: user.name,
              email: user.email,
              status: user.status,
            },
            tenant: {
              id: tenant.id,
              name: tenant.name,
              status: tenant.status,
            },
            roles: [...actor.roles],
            permissions: [...actor.permissions],
            personalData,
            towDriver: towDriver ?? null,
            ...meAccessScopeField(scope),
            ...meOnlyYardField(onlyYard),
          },
        });
      } catch (err) {
        if (err instanceof CoreSaasError && err.statusCode === 404) {
          response.status(404).json({
            error: { code: "NOT_FOUND", message: "User or tenant not found." },
          });
          return;
        }

        throw err;
      }
    }),
  );

  router.get(
    "/me/tenants",
    handleAsyncRoute(async (request, response) => {
      const actor = request.actor;

      if (!actor?.email) {
        response.status(401).json({
          error: { code: "UNAUTHORIZED", message: "Authentication required." },
        });
        return;
      }

      // B-O6R-01 (Ω6R-TEN-001) — a listagem passa a vir dos VÍNCULOS da identidade do ator
      // (JWT), nunca da correlação por e-mail. Normaliza preguiçosamente o par do token (§3.4 —
      // escrita em caminho de leitura, declarado).
      const memberships = await service.listTenantsForIdentity(actor);

      response.json({
        data: memberships.map((m) => ({
          tenant: {
            id: m.tenant.id,
            name: m.tenant.name,
            status: m.tenant.status,
          },
          user: {
            id: m.user.id,
            roles: [...m.user.roles],
            status: m.user.status,
          },
        })),
      });
    }),
  );

  router.get(
    "/me/vehicle-margins",
    handleAsyncRoute(async (request, response) => {
      const actor = request.tenantContext;
      const tenantId = actor?.tenantId;
      const userId = actor?.userId;
      if (!tenantId || tenantId === "anonymous" || !userId || userId === "anonymous") {
        response.status(401).json({ error: { code: "UNAUTHORIZED", message: "Tenant context required." } });
        return;
      }
      // CA-5 — recorte de pátio: a organização inteira só para quem enxerga todos os pátios (`organizationWide`);
      // os demais recebem só os pátios do próprio alcance efetivo.
      const scope = await resolveVehicleMarginYardScope(tenantId, userId);
      const report = await readVehicleMarginReport(tenantId);
      const scoped = scope.organizationWide
        ? report
        : restrictVehicleMarginReportToYards(report, scope.yardIds);
      // CA-5 — permissão de ver valores: quem não tem `reports:money:read` não recebe os campos de dinheiro.
      const canSeeValues = seesReportMoney(actor);
      response.status(200).json({ data: canSeeValues ? scoped : redactVehicleMarginReportValues(scoped) });
    }),
  );

  return router;
}

async function resolveTowDriverActor(
  resolver: TowDriverMeResolver | undefined,
  tenantId: string,
  userId: string,
): Promise<{
  id: string;
  supplierId: string | null;
  fullName: string | null;
  usualVehicleId: string | null;
} | undefined> {
  if (!resolver) return undefined;
  try {
    const info = await resolver(tenantId, userId);
    if (!info) return undefined;
    return {
      id: info.id,
      supplierId: info.supplierId ?? null,
      fullName: info.fullName ?? null,
      usualVehicleId: info.usualVehicleId ?? null,
    };
  } catch {
    return undefined;
  }
}

export async function resolveAccessScopeActor(
  resolver: AccessScopeMeResolver | undefined,
  tenantId: string,
  userId: string,
): Promise<{ readonly organizationWide: boolean } | undefined> {
  try {
    return await resolver?.(tenantId, userId);
  } catch {
    return undefined;
  }
}

export function meAccessScopeField(
  scope: { readonly organizationWide: boolean } | undefined,
): { readonly accessScope: { readonly organizationWide: boolean } | null } {
  return { accessScope: scope ?? null };
}

// B-SIDEBAR-NOME-PATIO — `onlyYard` é o nome do pátio de quem só alcança um (`null` = nenhum ou vários). Falhou a
// leitura: o campo não sai, e a tela não afirma nome nenhum.
export async function resolveOnlyYardActor(
  resolver: OnlyYardMeResolver | undefined,
  tenantId: string,
  userId: string,
): Promise<{ readonly id: string; readonly name: string } | null | undefined> {
  try {
    return await resolver?.(tenantId, userId);
  } catch {
    return undefined;
  }
}

export function meOnlyYardField(
  onlyYard: { readonly id: string; readonly name: string } | null | undefined,
): { readonly onlyYard?: { readonly id: string; readonly name: string } | null } {
  return onlyYard === undefined ? {} : { onlyYard };
}

async function readPersonalDataStatus(tenantId: string, userId: string) {
  const { env } = await import("../../../config/env.js");
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return null;
  const [{ prisma }, { withTenantRls }, { personalDataStatusInTransaction }] = await Promise.all([
    import("../../../database/prisma.js"), import("../../../database/rls.js"), import("../../account/personal-data.store.js"),
  ]);
  return withTenantRls(prisma, tenantId, tx => personalDataStatusInTransaction(tx, { tenantId, userId }, new Date(), false));
}

async function readVehicleMarginReport(tenantId: string) {
  const { env } = await import("../../../config/env.js");
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    throw new CoreSaasError(503, "persistence_unavailable", "Vehicle margin report requires database persistence.", "Vehicle margin report requires database persistence.");
  }
  const [{ prisma }, { createVehicleMarginReportRepository }] = await Promise.all([
    import("../../../database/prisma.js"), import("../../impound-payments/vehicle-margin-report.prisma.js"),
  ]);
  return createVehicleMarginReportRepository(prisma).read(tenantId);
}

// CA-5 — alcance EFETIVO do usuário na organização (o mesmo leitor canônico do relatório de Faturamento): administrador
// sem alcance gravado vale empresa inteira; quem tem pátio/filial/equipe/autoridade gravados segue restrito. Sem banco,
// falha fechada (503).
async function resolveVehicleMarginYardScope(tenantId: string, userId: string) {
  const { env } = await import("../../../config/env.js");
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    throw new CoreSaasError(503, "persistence_unavailable", "Vehicle margin report requires database persistence.", "Vehicle margin report requires database persistence.");
  }
  const [{ prisma }, { RlsUserAccessScopeRepository }, { resolveEffectiveActorAccessScope }] = await Promise.all([
    import("../../../database/prisma.js"),
    import("../../core-saas/repositories/user-access-scope.repository.js"),
    import("../../core-saas/access-scope/user-access-scope.js"),
  ]);
  return resolveEffectiveActorAccessScope(new RlsUserAccessScopeRepository(prisma), { userId, tenantId });
}
