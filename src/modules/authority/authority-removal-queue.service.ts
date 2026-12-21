import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { canAccessScopedResource, resolveActorAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { AuditLogRepository } from "../core-saas/repositories/audit-log.repository.js";
import { resolveCanonicalUserAccessScopes } from "../core-saas/repositories/user-access-scope.repository.js";
import { PrismaAuthorityRemovalQueueRepository } from "./authority-removal-queue.repository.js";
import type {
  AuthorityRemovalAlarmPreference,
  AuthorityRemovalQueueActor,
  AuthorityRemovalQueueFilter,
  AuthorityRemovalQueuePage,
  AuthorityRemovalReceiveResult,
} from "./authority-removal-queue.types.js";

type LockedRemoval = {
  readonly id: string;
  readonly status: string;
  readonly yardId: string | null;
  readonly workOrderId: string | null;
};

export async function resolveCallYardCandidatesInTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  callYardId: string | null,
  workOrderId: string | null,
): Promise<readonly string[]> {
  let processYardId: string | null = null;
  if (workOrderId) {
    const processes = await tx.$queryRaw<Array<{ yard_id: string | null }>>`
      SELECT yard_id FROM impound_processes
      WHERE tenant_id = ${tenantId}::uuid AND service_order_id = ${workOrderId}::uuid
      FOR SHARE
    `;
    processYardId = processes[0]?.yard_id ?? null;
  }
  const candidates = [...new Set([callYardId, processYardId].filter((value): value is string => value !== null))];
  if (candidates.length > 0) {
    await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM yards WHERE tenant_id = ${tenantId}::uuid AND id = ANY(${candidates}::uuid[]) FOR SHARE
    `;
  }
  return candidates;
}

function preferenceFrom(value: unknown): AuthorityRemovalAlarmPreference {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { alarmSound: false };
  const nested = (value as Record<string, unknown>).authorityRemovals;
  if (!nested || typeof nested !== "object" || Array.isArray(nested)) return { alarmSound: false };
  return { alarmSound: (nested as Record<string, unknown>).alarmSound === true };
}

export class AuthorityRemovalQueueService {
  private readonly repository: PrismaAuthorityRemovalQueueRepository;

  constructor(private readonly prismaClient: PrismaClient, repository?: PrismaAuthorityRemovalQueueRepository) {
    this.repository = repository ?? new PrismaAuthorityRemovalQueueRepository(prismaClient);
  }

  list(actor: AuthorityRemovalQueueActor, filter: AuthorityRemovalQueueFilter): Promise<AuthorityRemovalQueuePage> {
    return this.repository.list(actor, filter);
  }

  async receive(actor: AuthorityRemovalQueueActor, callId: string): Promise<AuthorityRemovalReceiveResult> {
    return withTenantRls(this.prismaClient, actor.tenantId, async (tx) => {
      const removals = await tx.$queryRaw<Array<{ id: string; status: string; yard_id: string | null; work_order_id: string | null }>>`
        SELECT id, status, yard_id, work_order_id FROM authority_removal_requests
        WHERE tenant_id = ${actor.tenantId}::uuid AND id = ${callId}::uuid
        FOR UPDATE
      `;
      const row = removals[0];
      if (!row) return { kind: "not_found" };
      const removal: LockedRemoval = { id: row.id, status: row.status, yardId: row.yard_id, workOrderId: row.work_order_id };
      const candidates = await resolveCallYardCandidatesInTx(tx, actor.tenantId, removal.yardId, removal.workOrderId);
      const users = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM users WHERE tenant_id = ${actor.tenantId}::uuid AND id = ${actor.userId}::uuid FOR SHARE
      `;
      if (users.length === 0) return { kind: "not_found" };
      const scope = await resolveActorAccessScope(
        { listByUserForTenant: (userId, tenantId) => resolveCanonicalUserAccessScopes(tx, userId, tenantId) },
        actor,
      );
      const inScope = candidates.length === 0
        ? scope.organizationWide
        : candidates.some((yardId) => canAccessScopedResource(scope, { yardId }));
      // Escopo antes do estado: fora do alcance, o chamado já recebido ou cancelado responde como inexistente.
      if (!inScope) return { kind: "not_found" };
      if (row.status !== "OPEN") return { kind: "already_received" };
      const updated = await tx.$queryRaw<Array<{ received_at: Date }>>`
        UPDATE authority_removal_requests
        SET status = 'RECEIVED', received_at = now(), received_by = ${actor.userId}::uuid, updated_at = now()
        WHERE tenant_id = ${actor.tenantId}::uuid AND id = ${callId}::uuid AND status = 'OPEN'
        RETURNING received_at
      `;
      if (updated.length === 0) return { kind: "already_received" };
      const receivedAt = updated[0].received_at;
      await new AuditLogRepository(tx).create({
        tenant_id: actor.tenantId,
        actor_user_id: actor.userId,
        action: "authority_removal.received",
        entity: "authority_removal_request",
        entity_id: callId,
        metadata: { callId, previousStatus: removal.status, receivedAt: receivedAt.toISOString() },
      });
      return { kind: "received", receivedAt };
    });
  }

  async getPreference(actor: AuthorityRemovalQueueActor): Promise<AuthorityRemovalAlarmPreference> {
    return withTenantRls(this.prismaClient, actor.tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ ui_preferences: unknown }>>`
        SELECT ui_preferences FROM users
        WHERE tenant_id = ${actor.tenantId}::uuid AND id = ${actor.userId}::uuid
      `;
      return preferenceFrom(rows[0]?.ui_preferences);
    });
  }

  async savePreference(
    actor: AuthorityRemovalQueueActor,
    preference: AuthorityRemovalAlarmPreference,
  ): Promise<AuthorityRemovalAlarmPreference> {
    return withTenantRls(this.prismaClient, actor.tenantId, async (tx) => {
      const value = JSON.stringify({ alarmSound: preference.alarmSound });
      const rows = await tx.$queryRaw<Array<{ ui_preferences: unknown }>>`
        UPDATE users
        SET ui_preferences = jsonb_set(coalesce(ui_preferences, '{}'::jsonb), '{authorityRemovals}', ${value}::jsonb, true),
            updated_at = now()
        WHERE tenant_id = ${actor.tenantId}::uuid AND id = ${actor.userId}::uuid
        RETURNING ui_preferences
      `;
      return preferenceFrom(rows[0]?.ui_preferences);
    });
  }
}
