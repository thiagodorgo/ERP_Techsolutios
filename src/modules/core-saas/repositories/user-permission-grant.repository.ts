import { Prisma, type PrismaClient } from "@prisma/client";

import { prisma } from "../../../database/prisma.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

export type UpsertUserPermissionGrantData = {
  readonly tenant_id: string;
  readonly user_id: string;
  readonly permission_id: string;
  readonly effect: "allow" | "deny";
  readonly starts_at: Date;
  readonly expires_at?: Date | null;
  readonly reason: string;
  readonly access_policy?: Prisma.InputJsonValue | null;
  readonly actor_user_id: string;
  readonly actor_source?: "platform";
};

export class UserPermissionGrantRepository {
  constructor(private readonly client: PrismaExecutor = prisma) {}

  listByUserForTenant(userId: string, tenantId: string) {
    return this.client.userPermissionGrant.findMany({
      where: { tenant_id: tenantId, user_id: userId },
      include: { permission: true },
      orderBy: [{ permission: { key: "asc" } }, { effect: "asc" }],
    });
  }

  async listUsersWithAdjustments(tenantId: string, userIds: readonly string[], at: Date): Promise<readonly string[]> {
    const groups = await this.client.userPermissionGrant.groupBy({
      by: ["user_id"],
      where: {
        tenant_id: tenantId,
        user_id: { in: [...userIds] },
        revoked_at: null,
        starts_at: { lte: at },
        OR: [{ expires_at: null }, { expires_at: { gt: at } }],
      },
    });
    return groups.map(({ user_id }) => user_id);
  }

  async upsert(data: UpsertUserPermissionGrantData) {
    await this.assertUserBelongsToTenant(data.user_id, data.tenant_id);

    const platformActor = data.actor_source === "platform";
    const updater = {
      updated_by: platformActor ? null : data.actor_user_id,
      updated_by_platform: platformActor ? data.actor_user_id : null,
    };
    return this.client.userPermissionGrant.upsert({
      where: {
        tenant_id_user_id_permission_id_effect: {
          tenant_id: data.tenant_id,
          user_id: data.user_id,
          permission_id: data.permission_id,
          effect: data.effect,
        },
      },
      create: {
        tenant_id: data.tenant_id,
        user_id: data.user_id,
        permission_id: data.permission_id,
        effect: data.effect,
        starts_at: data.starts_at,
        expires_at: data.expires_at ?? null,
        reason: data.reason,
        access_policy: data.access_policy ?? Prisma.DbNull,
        created_by: platformActor ? null : data.actor_user_id,
        created_by_platform: platformActor ? data.actor_user_id : null,
        ...updater,
      },
      update: {
        starts_at: data.starts_at,
        expires_at: data.expires_at ?? null,
        revoked_at: null,
        reason: data.reason,
        access_policy: data.access_policy ?? Prisma.DbNull,
        ...updater,
      },
      include: { permission: true },
    });
  }

  revoke(id: string, tenantId: string, actorUserId: string, revokedAt: Date) {
    return this.client.userPermissionGrant.updateMany({
      where: { id, tenant_id: tenantId, revoked_at: null },
      data: { revoked_at: revokedAt, updated_by: actorUserId, updated_by_platform: null },
    });
  }

  revokePlatformAllows(tenantId: string, userId: string, permissionIds: string[], actorUserId: string, revokedAt: Date) {
    return this.client.userPermissionGrant.updateMany({
      where: {
        tenant_id: tenantId,
        user_id: userId,
        permission_id: { in: permissionIds },
        effect: "allow",
        revoked_at: null,
      },
      data: { revoked_at: revokedAt, updated_by: null, updated_by_platform: actorUserId },
    });
  }

  private async assertUserBelongsToTenant(userId: string, tenantId: string) {
    const user = await this.client.user.findFirst({
      where: { id: userId, tenant_id: tenantId },
      select: { id: true },
    });

    if (!user) throw new Error("User does not belong to tenant.");
  }
}
