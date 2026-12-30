import type { Prisma } from "@prisma/client";
import { todayBusinessDate } from "../subscription-billing/economic-groups/membership.rules.js";
import { isPlatformRole, isTenantAssignableRole } from "../core-saas/permissions/catalog.js";
import { PersistentAuthorizationService } from "../core-saas/services/persistent-authorization.service.js";
import { assignmentTransaction } from "./provider-assignments-prisma.repository.js";
import type { ProviderNeed } from "./provider-authority.js";

/** Leitor preso à transação da operação e à organização, inclusive para destinatários de avisos. */
export class ProviderAuthorityPrismaReader {
  constructor(private readonly tx: Prisma.TransactionClient, private readonly tenantId: string) {}

  async authorize(userId: string, need: ProviderNeed, lock = false): Promise<"organization" | "delegated" | null> {
    const { tx, tenantId } = this;
    if (lock) {
      // Na confirmação, só depois da trava do pedido: retirada anterior à decisão continua valendo.
      await tx.$queryRaw`SELECT id FROM user_role_assignments
        WHERE tenant_id = ${tenantId}::uuid AND user_id = ${userId}::uuid ORDER BY id FOR SHARE`;
      await tx.$queryRaw`SELECT id FROM user_permission_grants
        WHERE tenant_id = ${tenantId}::uuid AND user_id = ${userId}::uuid ORDER BY id FOR SHARE`;
    }
    // O mesmo resolvedor das rotas: concessão vigente e negação individual incluídas.
    // As consultas dos adaptadores selecionam só o necessário e nunca usam o cliente global.
    const resolver = new PersistentAuthorizationService(
      { listByUserForTenant: async () => {
        const rows = await tx.userRoleAssignment.findMany({
          where: { tenant_id: tenantId, user_id: userId },
          select: { role: { select: { id: true, key: true } } },
        });
        return rows.filter(row => !isPlatformRole(row.role.key));
      } },
      { listPermissionsByRoleId: async roleId => {
        const rows = await tx.userRoleAssignment.findMany({
          where: { tenant_id: tenantId, user_id: userId, role_id: roleId },
          select: { role: { select: { role_permissions: { select: { permission: { select: { key: true } } } } } } },
        });
        return rows.flatMap(row => row.role.role_permissions);
      } },
      { findStatusForTenant: async () => {
        const row = await tx.user.findFirst({
          where: { tenant_id: tenantId, id: userId },
          select: { status: true, local_auth_credentials: { where: { tenant_id: tenantId }, select: { must_change_password: true } } },
        });
        return row ? { status: row.status, mustChangePassword: row.local_auth_credentials.some(c => c.must_change_password) } : null;
      } },
      { listByUserForTenant: () => tx.userPermissionGrant.findMany({
        where: { tenant_id: tenantId, user_id: userId },
        select: { effect: true, starts_at: true, expires_at: true, revoked_at: true, permission: { select: { key: true } } },
      }) },
    );
    const authority = await resolver.resolveForActor({ tenantId, userId });
    const eligible = (need === "provider_connections:read" ? [need, "provider_connections:manage"] : [need])
      .filter(key => authority.permissions.includes(key as ProviderNeed));
    if (!eligible.length) return null;
    if (authority.roles.includes("tenant_admin") || (need === "provider_connections:read" && authority.roles.includes("auditor"))) {
      return "organization";
    }
    if (!authority.roles.some(isTenantAssignableRole)) return null;
    const now = new Date();
    const grant = await tx.userPermissionGrant.findFirst({
      where: { tenant_id: tenantId, user_id: userId, permission: { key: { in: eligible } }, effect: "allow",
        revoked_at: null, starts_at: { lte: now }, OR: [{ expires_at: null }, { expires_at: { gt: now } }] },
      select: { id: true },
    });
    return grant ? "delegated" : null;
  }

  async lockLiveConfirmerDesignation(userId: string) {
    const { tx, tenantId } = this;
    const [row] = await tx.$queryRaw<Array<{ id: string; designatedGroupId: string | null }>>`
      SELECT d.id, d.designated_group_id AS "designatedGroupId"
      FROM provider_change_confirmers d
      JOIN users u ON u.tenant_id = d.tenant_id AND u.id = d.user_id
      WHERE d.tenant_id = ${tenantId}::uuid AND d.user_id = ${userId}::uuid
        AND d.revoked_at IS NULL -- live designation
        AND u.tenant_id = ${tenantId}::uuid AND u.status = 'active'
      FOR SHARE OF d, u`;
    return row ?? null;
  }

  async isOrganizationInGroupToday(groupId: string) {
    const { tx, tenantId } = this;
    const day = new Date(todayBusinessDate(new Date()));
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT m.id FROM economic_group_members m
      JOIN economic_groups g ON g.id = m.group_id
      WHERE m.tenant_id = ${tenantId}::uuid AND m.group_id = ${groupId}::uuid
        AND m.valid_from <= ${day}::date AND (m.valid_to IS NULL OR m.valid_to > ${day}::date)
        AND g.deleted_at IS NULL
      FOR SHARE OF m, g`;
    return rows.length === 1;
  }

  async listConfirmationCandidates() {
    const { tx, tenantId } = this;
    const rows = await tx.providerChangeConfirmer.findMany({
      where: { tenant_id: tenantId, revoked_at: null }, select: { user_id: true }, orderBy: { user_id: "asc" },
    });
    return rows.map(row => ({ userId: row.user_id }));
  }

  async readUserManagementReach(userId: string) {
    const authority = await this.authorize(userId, "provider_connections:manage", true);
    if (authority === null) return null;
    if (authority === "organization") return { type: "organization" } as const;
    return assignmentTransaction(this.tx, { tenantId: this.tenantId, userId, roles: [] }).readActorYardScope();
  }
}
