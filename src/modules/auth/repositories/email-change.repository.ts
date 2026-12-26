// Persistência de pedidos de troca de e-mail; todas as operações são limitadas à organização.
import type { Prisma, PrismaClient } from "@prisma/client";
import { assertWriterSeesTarget, readWriterAndTargetReach, writerManagesTarget } from "../../core-saas/access-scope/effective-reach.js";
import { assertTargetBelowActor, permissionKeysByRole, targetNotManageableError } from "../../core-saas/services/tenant-admin-guard.js";
import { CoreSaasError } from "../../core-saas/types/core-saas.types.js";
import { withTenantRls } from "../../../database/rls.js";
import type { EmailChangeRepository } from "../services/email-change.service.js";

type AuthorizeTarget = (tx: Prisma.TransactionClient, tenantId: string, userId: string, actorUserId: string) => Promise<void>;

const authorizeTarget: AuthorizeTarget = async (tx, tenantId, userId, actorUserId) => {
  if (userId.toLowerCase() === actorUserId.toLowerCase()) throw new CoreSaasError(403, "FORBIDDEN", "self_change_forbidden", "A pessoa não pode alterar o próprio e-mail.");
  await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenantId}::uuid FOR NO KEY UPDATE`;
  await tx.$queryRaw`SELECT id FROM users WHERE tenant_id = ${tenantId}::uuid AND id = ${userId}::uuid FOR NO KEY UPDATE`;
  const target = await tx.user.findFirst({ where: { tenant_id: tenantId, id: userId }, select: {
    role_assignments: { select: { role: { select: { key: true, role_permissions: { select: { permission: { select: { key: true } } } } } } } },
    permission_grants: { where: { effect: "allow", revoked_at: null }, select: { permission: { select: { key: true } } } },
  } });
  if (!target) throw new CoreSaasError(404, "NOT_FOUND", "user_not_found", "User was not found for this organization.");
  const actor = await tx.user.findFirst({ where: { tenant_id: tenantId, id: actorUserId }, select: {
    role_assignments: { select: { role: { select: { key: true, role_permissions: { select: { permission: { select: { key: true } } } } } } } },
    permission_grants: { where: { effect: "deny", revoked_at: null }, select: { permission: { select: { key: true } } } },
  } });
  if (!actor) throw targetNotManageableError();
  const reach = await readWriterAndTargetReach(tx, { tenantId, actorUserId, targetUserId: userId });
  assertWriterSeesTarget(reach, userId);
  const withinReach = writerManagesTarget(reach);
  if (!withinReach) throw targetNotManageableError();
  assertTargetBelowActor({
    actorRoles: actor.role_assignments.map(({ role }) => role.key), isSelf: false,
    currentRoles: target.role_assignments.map(({ role }) => role.key),
    heldPermissionKeys: [...target.role_assignments.flatMap(({ role }) => role.role_permissions.map(({ permission }) => permission.key)), ...target.permission_grants.map(({ permission }) => permission.key)],
    actorHeldPermissionKeys: permissionKeysByRole([actor]), targetWithinActorReach: withinReach,
    changesName: true, changesStatus: false, nextRoles: undefined,
  });
};
export class PrismaEmailChangeRepository implements EmailChangeRepository {
  constructor(private readonly client: PrismaClient, private readonly authorize: AuthorizeTarget = authorizeTarget) {}

  async replace(input: Parameters<EmailChangeRepository["replace"]>[0]): Promise<string> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${input.tenantId.toLowerCase() + ":" + input.userId.toLowerCase() + ":email-change"}, 0))`;
      await this.authorize(tx, input.tenantId, input.userId, input.actorUserId);
      const existing = await tx.user.findFirst({ where: { tenant_id: input.tenantId, email: input.newEmail }, select: { id: true } });
      if (existing) throw new CoreSaasError(409, "CONFLICT", "email_already_used", "email_already_used");
      const target = await tx.user.findFirst({ where: { tenant_id: input.tenantId, id: input.userId }, select: { email: true } });
      if (!target) throw new Error("email_change_user_not_found");
      await tx.$executeRaw`UPDATE user_email_changes SET revoked_at = now() WHERE tenant_id = ${input.tenantId}::uuid AND user_id = ${input.userId}::uuid AND used_at IS NULL AND revoked_at IS NULL`;
      await tx.$executeRaw`INSERT INTO user_email_changes (tenant_id, user_id, requested_by, new_email, token_hash, expires_at, previous_email) VALUES (${input.tenantId}::uuid, ${input.userId}::uuid, ${input.actorUserId}::uuid, ${input.newEmail}, ${input.tokenHash}, ${input.expiresAt}, ${target.email})`;
      return target.email;
    });
  }

  async cancel(tenantId: string, userId: string, actorUserId: string): Promise<void> {
    await withTenantRls(this.client, tenantId, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId.toLowerCase() + ":" + userId.toLowerCase() + ":email-change"}, 0))`;
      await this.authorize(tx, tenantId, userId, actorUserId);
      await tx.$executeRaw`UPDATE user_email_changes SET revoked_at = now(), cancelled_by = ${actorUserId}::uuid WHERE tenant_id = ${tenantId}::uuid AND user_id = ${userId}::uuid AND used_at IS NULL AND revoked_at IS NULL`;
    });
  }

  async confirm(input: Parameters<EmailChangeRepository["confirm"]>[0]): Promise<boolean> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(tenant_id::text || ':' || user_id::text || ':email-change', 0)) FROM user_email_changes WHERE tenant_id = ${input.tenantId}::uuid AND token_hash = ${input.tokenHash}`;
      const rows = await tx.$queryRaw<Array<{ user_id: string; new_email: string }>>`UPDATE user_email_changes SET used_at = ${input.now} WHERE tenant_id = ${input.tenantId}::uuid AND token_hash = ${input.tokenHash} AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ${input.now} AND EXISTS (SELECT 1 FROM users account JOIN tenants organization ON organization.id = account.tenant_id WHERE account.id = user_email_changes.user_id AND account.tenant_id = user_email_changes.tenant_id AND account.status = 'active' AND organization.status = 'active') RETURNING user_id, new_email`;
      const row = rows[0];
      if (!row) return false;
      try {
        const updated = await tx.user.updateMany({ where: { tenant_id: input.tenantId, id: row.user_id }, data: { email: row.new_email } });
        if (updated.count !== 1) throw new Error("email_change_user_not_found");
        await tx.localAuthCredential.updateMany({ where: { tenant_id: input.tenantId, user_id: row.user_id }, data: { email: row.new_email } });
      } catch (error) {
        if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
          throw new CoreSaasError(409, "CONFLICT", "email_already_used", "email_already_used");
        }
        throw error;
      }
      await tx.authSession.updateMany({ where: { tenant_id: input.tenantId, user_id: row.user_id, revoked_at: null }, data: { revoked_at: input.now } });
      await tx.auditLog.create({ data: { tenant_id: input.tenantId, action: "auth.email_change.confirmed", entity: "user", entity_id: row.user_id } });
      return true;
    });
  }
}
