import type { Prisma, ProviderChangeConfirmer } from "@prisma/client";
import { pickProviderConnectionAuditMetadata } from "./provider-connections.audit.js";

import type {
  ConfirmerAuthority, ConfirmerRecord, ConfirmerStatus, ProviderChangeConfirmersRepository,
} from "./provider-change-confirmers.repository.js";

export function confirmerRepository(tx: Prisma.TransactionClient, tenantId: string): ProviderChangeConfirmersRepository {
  return {
    list(status: ConfirmerStatus) {
      return tx.providerChangeConfirmer.findMany({
        where: {
          tenant_id: tenantId,
          ...(status === "all" ? {} : { revoked_at: status === "live" ? null : { not: null } }),
        },
        orderBy: [{ designated_at: "desc" }, { id: "asc" }],
      });
    },
    find(id: string) {
      return tx.providerChangeConfirmer.findFirst({ where: { tenant_id: tenantId, id } });
    },
    readUser(userId: string) {
      return tx.user.findFirst({
        where: { tenant_id: tenantId, id: userId },
        select: { status: true },
      });
    },
    async designate(userId: string, reason: string, authority: ConfirmerAuthority) {
      const designatedBy = authority.basis === "group_manager" ? authority.userId : null;
      const groupId = authority.basis === "group_manager" ? authority.groupId : null;
      const [row] = await tx.$queryRaw<ProviderChangeConfirmer[]>`
        INSERT INTO provider_change_confirmers
          (tenant_id, user_id, designated_basis, designated_by, designated_group_id, reason)
        VALUES (${tenantId}::uuid, ${userId}::uuid, ${authority.basis}, ${designatedBy}::uuid, ${groupId}::uuid, ${reason})
        ON CONFLICT (tenant_id, user_id) WHERE revoked_at IS NULL DO NOTHING
        RETURNING *
      `;
      return row;
    },
    async revoke(id: string, reason: string, authority: ConfirmerAuthority) {
      const revokedBy = authority.basis === "group_manager" ? authority.userId : null;
      const [row] = await tx.$queryRaw<ProviderChangeConfirmer[]>`
        UPDATE provider_change_confirmers
        SET revoked_at = clock_timestamp(), revoked_basis = ${authority.basis},
            revoked_by = ${revokedBy}::uuid, revoke_reason = ${reason}, updated_at = clock_timestamp()
        WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid AND revoked_at IS NULL
        RETURNING *
      `;
      return row;
    },
    async audit(action: "designated" | "revoked", row: ConfirmerRecord, authority: ConfirmerAuthority) {
      const event = "provider_change_confirmer." + action;
      await tx.auditLog.create({ data: {
        tenant_id: tenantId, actor_user_id: authority.basis === "group_manager" ? authority.userId : null,
        action: event, entity: "provider_change_confirmer", entity_id: row.id,
        metadata: {
          ...pickProviderConnectionAuditMetadata({
            confirmerId: row.id, confirmerUserId: row.user_id,
            ...(action === "designated" ? { designatedBasis: authority.basis } : { revokedBasis: authority.basis }),
          }) as Prisma.InputJsonObject,
          ...(authority.basis === "platform" ? { origin: "platform", actorType: "system" } : {}),
        },
      } });
      if (authority.basis === "platform") {
        await tx.platformAuditLog.create({ data: {
          tenant_id: tenantId, actor_user_id: authority.userId,
          action: event, entity: "provider_change_confirmer", entity_id: row.id, metadata: {},
        } });
      }
    },
  };
}
