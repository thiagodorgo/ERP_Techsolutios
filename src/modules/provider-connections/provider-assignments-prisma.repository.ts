import { Prisma, type PrismaClient } from "@prisma/client";
import { withTenantRlsBudget } from "../../database/rls.js";
import { databaseErrorCodes } from "../../database/transient-db-error.js";
import { scopeFromPersistedRows } from "../core-saas/access-scope/user-access-scope.js";
import { resolveCanonicalUserAccessScopes } from "../core-saas/repositories/user-access-scope.repository.js";
import type { ProviderChangeTrail } from "./provider-connection-writes.js";
import {
  createProviderAssignmentsRepository,
  providerAssignmentError,
  type ProviderAssignmentActor,
  type ProviderAssignmentConnection,
  type ProviderAssignmentContext,
  type ProviderAssignmentsRepository,
  type ProviderAssignmentsTransaction,
} from "./provider-assignments.repository.js";

function liveWhere(tenantId: string, { kind, environment }: ProviderAssignmentContext) {
  return { tenant_id: tenantId, kind, environment, ended_at: null };
}

export function assignmentTransaction(tx: Prisma.TransactionClient, actor: ProviderAssignmentActor,
  trail?: ProviderChangeTrail): ProviderAssignmentsTransaction {
  const { tenantId, userId } = actor;
  return {
    async readActorYardScope() {
      await tx.$queryRaw`
        SELECT id FROM user_access_scopes
        WHERE tenant_id = ${tenantId}::uuid AND user_id = ${userId}::uuid
        ORDER BY id
        FOR SHARE`;
      // A delegação depende de alcance explícito. Dentro dele, aplicam-se os pátios da filial e do grupo.
      const scopes = await resolveCanonicalUserAccessScopes(tx, userId, tenantId, { inheritLegacyBranch: false });
      const reach = scopeFromPersistedRows(scopes);
      return reach.organizationWide ? { type: "organization" } : { type: "yards", yardIds: [...reach.yardIds] };
    },
    readYards(yardIds) {
      return tx.$queryRaw<{ id: string; active: boolean }[]>`
        SELECT id, active FROM yards
        WHERE tenant_id = ${tenantId}::uuid
          AND id IN (${Prisma.join(yardIds.map(id => Prisma.sql`${id}::uuid`))})
        ORDER BY id
        FOR SHARE`;
    },
    async readConnection(id) {
      // Kind is checked against the request. The environment comes from this locked row.
      const [row] = await tx.$queryRaw<ProviderAssignmentConnection[]>`
        SELECT id, kind, environment, status FROM provider_connections
        WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid
        FOR SHARE`;
      return row ?? null;
    },
    async listLive(context, reach) {
      const rows = await tx.yardProviderAssignment.findMany({
        where: {
          ...liveWhere(tenantId, context),
          ...(reach.type === "yards" ? { yard_id: { in: [...reach.yardIds] } } : {}),
        },
        select: {
          yard_id: true, connection_id: true, assigned_at: true,
          yard: { select: { name: true } },
        },
        orderBy: { yard_id: "asc" },
      });
      return rows.map(row => ({
        yardId: row.yard_id,
        yardName: row.yard.name,
        kind: context.kind,
        connectionId: row.connection_id,
        assignedAt: row.assigned_at,
        source: "yard",
      }));
    },
    async readLive(context, yardIds) {
      // End only this observed row. A concurrent replacement must not be overwritten.
      const rows = await tx.yardProviderAssignment.findMany({
        where: { ...liveWhere(tenantId, context), yard_id: { in: [...yardIds] } },
        select: { id: true, yard_id: true, connection_id: true },
      });
      return rows.map(row => ({ ...context, id: row.id, yardId: row.yard_id, connectionId: row.connection_id }));
    },
    async endLive(assignment, endedAt, reason) {
      const result = await tx.yardProviderAssignment.updateMany({
        where: {
          ...liveWhere(tenantId, assignment),
          id: assignment.id, yard_id: assignment.yardId, connection_id: assignment.connectionId,
        },
        data: { ended_at: endedAt, ended_by: userId, reason },
      });
      return result.count === 1;
    },
    async insertLive(assignment, assignedAt) {
      const [row] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO yard_provider_assignments
          (tenant_id, yard_id, kind, environment, connection_id, assigned_by, assigned_at)
        VALUES (${tenantId}::uuid, ${assignment.yardId}::uuid, ${assignment.kind}, ${assignment.environment},
                ${assignment.connectionId}::uuid, ${userId}::uuid, ${assignedAt})
        ON CONFLICT (tenant_id, yard_id, kind, environment) WHERE ended_at IS NULL DO NOTHING
        RETURNING id`;
      return row?.id ?? null;
    },
    async appendAudit({ assignmentId, action, kind, environment, yardId, connectionId,
      fromConnectionId, toConnectionId, reason }) {
      await tx.auditLog.create({
        data: {
          tenant_id: tenantId, actor_user_id: userId, action,
          entity: "provider_assignment", entity_id: assignmentId,
          metadata: {
            action, kind, environment, yardId, reason, connectionId,
            fromConnectionId, toConnectionId, actorRoles: [...actor.roles],
            ...(trail ? { ...trail } : {}),
          },
        },
      });
    },
  };
}

export function createPrismaProviderAssignmentsRepository(client: PrismaClient): ProviderAssignmentsRepository {
  return createProviderAssignmentsRepository((actor, work) =>
    withProviderAssignmentsTransaction(client, actor.tenantId, tx => work(assignmentTransaction(tx, actor))));
}

export async function withProviderAssignmentsTransaction<T>(
  client: PrismaClient, tenantId: string, work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  try {
    // O lote de até 200 pátios pode gravar histórico, vínculo e trilha para cada pátio.
    return await withTenantRlsBudget(client, tenantId, { maxWait: 5_000, timeout: 30_000 }, work);
  } catch (error) {
    // Lotes sobrepostos podem alterar as mesmas linhas em ordens diferentes.
    if (databaseErrorCodes(error).some(code => code === "P2034" || code === "40P01" || code === "40001" || code === "55P03")) {
      providerAssignmentError("assignment_conflict", 409);
    }
    throw error;
  }
}
