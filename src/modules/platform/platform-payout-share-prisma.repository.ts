import type { Prisma, PrismaClient } from "@prisma/client";

import { acquireNamedLockExclusive } from "../../database/financial-period-lock.js";
import { withTenantRls } from "../../database/rls.js";
import type {
  PlatformPayoutShareVersionCreateRepository,
  PlatformPayoutShareVersionCreateTransaction,
} from "./platform-payout-share.service.js";

type StoredReceipt = NonNullable<Awaited<ReturnType<PlatformPayoutShareVersionCreateTransaction["findReceipt"]>>>;

function versionCreateTransaction(
  tx: Prisma.TransactionClient,
  tenantId: string,
): PlatformPayoutShareVersionCreateTransaction {
  return {
    async findReceipt(actorUserId, clientActionId) {
      const receipt = await tx.platformPayoutShareActionReceipt.findUnique({
        where: {
          tenant_id_actor_user_id_action_kind_client_action_id: {
            tenant_id: tenantId,
            actor_user_id: actorUserId,
            action_kind: "VERSION_CREATE",
            client_action_id: clientActionId,
          },
        },
        select: {
          request_fingerprint: true,
          result_rate_id: true,
          result_version: true,
          result_http_status: true,
          result_public_snapshot: true,
        },
      });
      if (!receipt) return null;
      return {
        ...receipt,
        // Este recibo imutável só recebe a projeção pública do serviço na criação.
        result_public_snapshot: receipt.result_public_snapshot as StoredReceipt["result_public_snapshot"],
      };
    },
    async findLatestVersionNumber() {
      const latest = await tx.platformPayoutShareRate.findFirst({
        where: { tenant_id: tenantId },
        orderBy: { version: "desc" },
        select: { version: true },
      });
      return latest?.version ?? null;
    },
    async insertDraft({ actorUserId, rate_percent, reason, version }) {
      const draft = await tx.platformPayoutShareRate.create({
        data: {
          tenant_id: tenantId,
          created_by: actorUserId,
          updated_by: actorUserId,
          status: "DRAFT",
          rate_percent,
          reason,
          version,
        },
        select: {
          id: true,
          rate_percent: true,
          status: true,
          version: true,
          effective_from: true,
          contract_approved_at: true,
          updated_at: true,
        },
      });
      return { ...draft, rate_percent: draft.rate_percent.toFixed(6) };
    },
    async insertAudit({ actorUserId, rateId, metadata }) {
      await tx.auditLog.create({
        data: {
          tenant_id: tenantId,
          actor_user_id: actorUserId,
          action: "payout_share_rate.create",
          entity: "platform_payout_share_rate",
          entity_id: rateId,
          metadata,
        },
      });
    },
    async insertReceipt({ actorUserId, clientActionId, ...result }) {
      await tx.platformPayoutShareActionReceipt.create({
        data: {
          ...result,
          tenant_id: tenantId,
          actor_user_id: actorUserId,
          action_kind: "VERSION_CREATE",
          client_action_id: clientActionId,
        },
      });
    },
  };
}

export function createPlatformPayoutSharePrismaRepository(client: PrismaClient): PlatformPayoutShareVersionCreateRepository {
  return {
    withVersionCreate(tenantId, work) {
      return withTenantRls(client, tenantId, async (tx) => {
        await acquireNamedLockExclusive(tx, `platform_payout_share:${tenantId}`);
        return work(versionCreateTransaction(tx, tenantId));
      }, { isolationLevel: "ReadCommitted" });
    },
  };
}
