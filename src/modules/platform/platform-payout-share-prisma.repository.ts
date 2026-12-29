import type { Prisma, PrismaClient } from "@prisma/client";

import { acquireNamedLockExclusive } from "../../database/financial-period-lock.js";
import { withTenantRls } from "../../database/rls.js";
import { PayoutError } from "../payouts/payout.types.js";
import type {
  PlatformPayoutShareReadRepository,
  PlatformPayoutShareVersionChangeKind,
  PlatformPayoutShareVersionChangeRepository,
  PlatformPayoutShareVersionChangeTransaction,
  PlatformPayoutShareVersionCreateRepository,
  PlatformPayoutShareVersionCreateTransaction,
} from "./platform-payout-share.service.js";

type StoredReceipt = NonNullable<Awaited<ReturnType<PlatformPayoutShareVersionCreateTransaction["findReceipt"]>>>;
type ActionKind = PlatformPayoutShareVersionChangeKind | "VERSION_CREATE";
type AuditAction = "payout_share_rate.create" | "payout_share_rate.contract_approve" | "payout_share_rate.activate";

const versionSelect = {
  id: true,
  rate_percent: true,
  status: true,
  version: true,
  effective_from: true,
  contract_approved_at: true,
  updated_at: true,
} satisfies Prisma.PlatformPayoutShareRateSelect;

function toShareVersion(row: Prisma.PlatformPayoutShareRateGetPayload<{ select: typeof versionSelect }>) {
  return { ...row, rate_percent: row.rate_percent.toFixed(6) };
}

function shareWriteTransaction(tx: Prisma.TransactionClient, tenantId: string, kind: ActionKind) {
  return {
    async findReceipt(actorUserId, clientActionId) {
      const receipt = await tx.platformPayoutShareActionReceipt.findUnique({
        where: {
          tenant_id_actor_user_id_action_kind_client_action_id: {
            tenant_id: tenantId,
            actor_user_id: actorUserId,
            action_kind: kind,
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
        // Este recibo imutável só recebe a projeção pública do ato que o gravou.
        result_public_snapshot: receipt.result_public_snapshot as StoredReceipt["result_public_snapshot"],
      };
    },
    async insertReceipt({ actorUserId, clientActionId, ...result }) {
      await tx.platformPayoutShareActionReceipt.create({
        data: {
          ...result,
          tenant_id: tenantId,
          actor_user_id: actorUserId,
          action_kind: kind,
          client_action_id: clientActionId,
        },
      });
    },
  } satisfies Pick<PlatformPayoutShareVersionCreateTransaction, "findReceipt" | "insertReceipt">;
}

async function insertAudit(
  tx: Prisma.TransactionClient,
  tenantId: string,
  action: AuditAction,
  { actorUserId, rateId, metadata }: Parameters<PlatformPayoutShareVersionCreateTransaction["insertAudit"]>[0],
) {
  await tx.auditLog.create({
    data: {
      tenant_id: tenantId,
      actor_user_id: actorUserId,
      action,
      entity: "platform_payout_share_rate",
      entity_id: rateId,
      metadata,
    },
  });
}

function versionCreateTransaction(
  tx: Prisma.TransactionClient,
  tenantId: string,
): PlatformPayoutShareVersionCreateTransaction {
  return {
    ...shareWriteTransaction(tx, tenantId, "VERSION_CREATE"),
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
        select: versionSelect,
      });
      return toShareVersion(draft);
    },
    insertAudit(input) {
      return insertAudit(tx, tenantId, "payout_share_rate.create", input);
    },
  };
}

function versionChangeTransaction(
  tx: Prisma.TransactionClient,
  tenantId: string,
  kind: PlatformPayoutShareVersionChangeKind,
): PlatformPayoutShareVersionChangeTransaction {
  return {
    ...shareWriteTransaction(tx, tenantId, kind),
    async findVersion(id) {
      const row = await tx.platformPayoutShareRate.findUnique({
        where: { tenant_id_id: { tenant_id: tenantId, id } },
        select: versionSelect,
      });
      return row ? toShareVersion(row) : null;
    },
    async approveDraft({ actorUserId, id, at }) {
      const row = await tx.platformPayoutShareRate.update({
        where: { tenant_id_id: { tenant_id: tenantId, id }, status: "DRAFT" },
        data: { contract_approved_at: at, contract_approved_by: actorUserId, updated_by: actorUserId, updated_at: at },
        select: versionSelect,
      });
      return toShareVersion(row);
    },
    async activateDraft({ actorUserId, id, at, reason }) {
      await tx.platformPayoutShareRate.updateMany({
        where: { tenant_id: tenantId, status: "ACTIVE" },
        data: { status: "ARCHIVED", effective_to: at, updated_by: actorUserId, updated_at: at },
      });
      const row = await tx.platformPayoutShareRate.update({
        where: { tenant_id_id: { tenant_id: tenantId, id }, status: "DRAFT" },
        data: { status: "ACTIVE", effective_from: at, reason, updated_by: actorUserId, updated_at: at },
        select: versionSelect,
      });
      return toShareVersion(row);
    },
    insertAudit({ action, ...input }) {
      return insertAudit(tx, tenantId, action, input);
    },
  };
}

export function createPlatformPayoutSharePrismaRepository(
  client: PrismaClient,
): PlatformPayoutShareReadRepository & PlatformPayoutShareVersionCreateRepository & PlatformPayoutShareVersionChangeRepository {
  function withShareLock<T>(tenantId: string, work: (tx: Prisma.TransactionClient) => Promise<T>) {
    return withTenantRls(client, tenantId, async (tx) => {
      await acquireNamedLockExclusive(tx, `platform_payout_share:${tenantId}`);
      return work(tx);
    }, { isolationLevel: "ReadCommitted" });
  }

  async function organizationExists(tx: Prisma.TransactionClient, tenantId: string) {
    return (await tx.tenant.findUnique({ where: { id: tenantId }, select: { id: true } })) !== null;
  }

  return {
    findActive(tenantId) {
      return withTenantRls(client, tenantId, async (tx) => {
        if (!await organizationExists(tx, tenantId)) return undefined;
        const row = await tx.platformPayoutShareRate.findFirst({
          where: { tenant_id: tenantId, status: "ACTIVE" },
          select: versionSelect,
        });
        return row === null ? null : toShareVersion(row);
      });
    },
    listVersions(tenantId) {
      return withTenantRls(client, tenantId, async (tx) => {
        if (!await organizationExists(tx, tenantId)) return undefined;
        const rows = await tx.platformPayoutShareRate.findMany({
          where: { tenant_id: tenantId },
          orderBy: { version: "desc" },
          select: versionSelect,
        });
        return rows.map(toShareVersion);
      });
    },
    withVersionCreate(tenantId, work) {
      return withShareLock(tenantId, async (tx) => {
        // EF2-07: criação em organização inexistente → 404 org_not_found pelo contrato da porta,
        // em vez do erro de FK opaco. Mesmo predicado das leituras (organizationExists).
        if (!(await organizationExists(tx, tenantId))) {
          throw new PayoutError(404, "org_not_found", "Organization was not found.");
        }
        return work(versionCreateTransaction(tx, tenantId));
      });
    },
    withVersionChange(tenantId, kind, work) {
      return withShareLock(tenantId, (tx) => work(versionChangeTransaction(tx, tenantId, kind)));
    },
  };
}
