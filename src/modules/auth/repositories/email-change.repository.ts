// Persistência de pedidos de troca de e-mail; todas as operações são limitadas à organização.
import type { PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../../database/rls.js";
import type { EmailChangeRepository } from "../services/email-change.service.js";

export class PrismaEmailChangeRepository implements EmailChangeRepository {
  constructor(private readonly client: PrismaClient) {}

  async replace(input: Parameters<EmailChangeRepository["replace"]>[0]): Promise<string> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${input.tenantId + ":" + input.userId + ":email-change"}, 0))`;
      const existing = await tx.user.findFirst({ where: { tenant_id: input.tenantId, email: input.newEmail }, select: { id: true } });
      if (existing) throw new Error("email_already_used");
      const target = await tx.user.findFirst({ where: { tenant_id: input.tenantId, id: input.userId }, select: { email: true } });
      if (!target) throw new Error("email_change_user_not_found");
      await tx.$executeRaw`UPDATE user_email_changes SET revoked_at = now() WHERE tenant_id = ${input.tenantId}::uuid AND user_id = ${input.userId}::uuid AND used_at IS NULL AND revoked_at IS NULL`;
      await tx.$executeRaw`INSERT INTO user_email_changes (tenant_id, user_id, requested_by, new_email, token_hash, expires_at) VALUES (${input.tenantId}::uuid, ${input.userId}::uuid, ${input.actorUserId}::uuid, ${input.newEmail}, ${input.tokenHash}, ${input.expiresAt})`;
      return target.email;
    });
  }

  async cancel(tenantId: string, userId: string, actorUserId: string): Promise<void> {
    await withTenantRls(this.client, tenantId, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId + ":" + userId + ":email-change"}, 0))`;
      await tx.$executeRaw`UPDATE user_email_changes SET revoked_at = now(), cancelled_by = ${actorUserId}::uuid WHERE tenant_id = ${tenantId}::uuid AND user_id = ${userId}::uuid AND used_at IS NULL AND revoked_at IS NULL`;
    });
  }

  async confirm(input: Parameters<EmailChangeRepository["confirm"]>[0]): Promise<boolean> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(tenant_id::text || ':' || user_id::text || ':email-change', 0)) FROM user_email_changes WHERE tenant_id = ${input.tenantId}::uuid AND token_hash = ${input.tokenHash}`;
      const rows = await tx.$queryRaw<Array<{ user_id: string; new_email: string }>>`UPDATE user_email_changes SET used_at = ${input.now} WHERE tenant_id = ${input.tenantId}::uuid AND token_hash = ${input.tokenHash} AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ${input.now} AND EXISTS (SELECT 1 FROM users account JOIN tenants organization ON organization.id = account.tenant_id WHERE account.id = user_email_changes.user_id AND account.tenant_id = user_email_changes.tenant_id AND account.status = 'active' AND organization.status = 'active') RETURNING user_id, new_email`;
      const row = rows[0];
      if (!row) return false;
      const updated = await tx.user.updateMany({ where: { tenant_id: input.tenantId, id: row.user_id }, data: { email: row.new_email } });
      if (updated.count !== 1) throw new Error("email_change_user_not_found");
      await tx.localAuthCredential.updateMany({ where: { tenant_id: input.tenantId, user_id: row.user_id }, data: { email: row.new_email } });
      await tx.authSession.updateMany({ where: { tenant_id: input.tenantId, user_id: row.user_id, revoked_at: null }, data: { revoked_at: input.now } });
      await tx.auditLog.create({ data: { tenant_id: input.tenantId, action: "auth.email_change.confirmed", entity: "user", entity_id: row.user_id } });
      return true;
    });
  }
}
