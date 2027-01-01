import { env } from "../../config/env.js";
import { resolveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import {
  disabledMobileYardAccess,
  resolveMobileYardAccess,
  type MobileYardAccess,
  type MobileYardContextReader,
} from "./mobile-yard-access.js";

// Sem concessões persistidas em memória: fechado. O arnês injeta o leitor explicitamente.
export const readMobileYardContext: MobileYardContextReader = async (actor) => {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return { scope: resolveUserAccessScope([]), yards: [] };
  }
  const [{ prisma }, { withTenantRls }, { readEffectiveReachInTx }] = await Promise.all([
    import("../../database/prisma.js"),
    import("../../database/rls.js"),
    import("../core-saas/access-scope/effective-reach.js"),
  ]);
  return withTenantRls(prisma, actor.tenantId, async (tx) => {
    const scope = await readEffectiveReachInTx(tx, actor);
    const rows = await tx.yard.findMany({
      where: {
        tenant_id: actor.tenantId,
        active: true,
        ...(scope.organizationWide ? {} : { id: { in: [...scope.yardIds] } }),
      },
      select: { id: true, name: true, tenant_id: true },
      orderBy: { id: "asc" },
    });
    return { scope, yards: rows.map((row) => ({ id: row.id, name: row.name, tenantId: row.tenant_id })) };
  });
};

// Login/renovação consultam concessões vigentes, como o bootstrap. A sessão já foi emitida:
// falha de leitura fecha apenas o canal do pátio, sem devolver erro depois de gravar a sessão.
export async function readSessionMobileYardAccess(accessToken: string): Promise<MobileYardAccess> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return disabledMobileYardAccess();
  try {
    const [{ verifyAccessToken }, { prisma }, { withTenantRls }, { createPersistentAuthorizationResolver }] = await Promise.all([
      import("../auth/services/jwt.service.js"),
      import("../../database/prisma.js"),
      import("../../database/rls.js"),
      import("../core-saas/middleware/persistent-rbac-context.middleware.js"),
    ]);
    const token = await verifyAccessToken(accessToken);
    if (token.scope) return disabledMobileYardAccess();
    const identity = { tenantId: token.tenant_id, userId: token.sub };
    const authorization = await createPersistentAuthorizationResolver(prisma)(identity);
    const tenant = await withTenantRls(prisma, identity.tenantId, (tx) => tx.tenant.findFirst({
      where: { id: identity.tenantId }, select: { modules: true },
    }));
    return await resolveMobileYardAccess({ ...identity, permissions: authorization.permissions }, tenant?.modules ?? [], readMobileYardContext);
  } catch {
    return disabledMobileYardAccess("yard_access_unavailable");
  }
}
