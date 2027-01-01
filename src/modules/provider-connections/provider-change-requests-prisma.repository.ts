import { Prisma, type PrismaClient } from "@prisma/client";
import { acquireScopedTransactionLock } from "../../database/financial-period-lock.js";
import { withTenantRlsBudget } from "../../database/rls.js";
import { databaseErrorCodes } from "../../database/transient-db-error.js";
import type { VaultKeyProvider } from "../subscription-billing/vault/vault-keys.js";
import { rejectWrite, sealCredentialRow } from "./credential-write.js";
import { assignmentTransaction } from "./provider-assignments-prisma.repository.js";
import { ProviderAuthorityPrismaReader } from "./provider-authority-prisma.reader.js";
import { createProviderAssignmentsRepository } from "./provider-assignments.repository.js";
import {
  PROTECTED_CONTEXT, type ChangeTargetConnection, type ProviderApprovalBasis, type ProviderChangeActor,
  type ProviderChangeClosing, type ProviderChangeOperation, type ProviderChangeRequest, type ProviderChangeStatus,
  type ProviderChangeTransaction, type ProviderCredentialKind,
} from "./provider-change-requests.repository.js";
import {
  activateConnection, lockLiveCredential, lockProviderConnection, makeConnectionDefault, openLiveApiToken, replaceCredential,
  type ProviderChangeTrail,
} from "./provider-connection-writes.js";

type Tx = Prisma.TransactionClient;

interface RequestRow {
  id: string; operation: string; connection_id: string | null; yard_ids: string[]; credential_kind: string | null;
  pending_ciphertext: Uint8Array | null; pending_iv: Uint8Array | null; pending_auth_tag: Uint8Array | null;
  pending_key_version: number | null; value_mac: Uint8Array | null; value_mac_key_version: number | null;
  state_hash: string; request_digest: string; reason: string; proposed_by: string; proposed_at: Date; expires_at: Date;
  status: string; approval_basis: string | null; decided_by: string | null; decided_at: Date | null; decision_reason: string | null;
  confirmer_designation_id: string | null;
}

const columns = Prisma.sql`id, operation, connection_id, yard_ids, credential_kind,
        pending_ciphertext, pending_iv, pending_auth_tag, pending_key_version, value_mac, value_mac_key_version,
        state_hash, request_digest, reason, proposed_by, proposed_at, expires_at,
        status, approval_basis, decided_by, decided_at, decision_reason, confirmer_designation_id`;

function toRequest(row: RequestRow): ProviderChangeRequest {
  return {
    ...PROTECTED_CONTEXT,
    id: row.id,
    operation: row.operation as ProviderChangeOperation,
    connectionId: row.connection_id,
    yardIds: row.yard_ids,
    credentialKind: row.credential_kind as ProviderCredentialKind | null,
    pendingValue: row.pending_ciphertext && row.pending_iv && row.pending_auth_tag && row.pending_key_version !== null
      ? {
          ciphertext: Buffer.from(row.pending_ciphertext), iv: Buffer.from(row.pending_iv),
          authTag: Buffer.from(row.pending_auth_tag), keyVersion: row.pending_key_version,
        }
      : null,
    valueMac: row.value_mac,
    valueMacKeyVersion: row.value_mac_key_version,
    stateHash: row.state_hash,
    requestDigest: row.request_digest,
    reason: row.reason,
    proposedBy: row.proposed_by,
    proposedAt: row.proposed_at,
    expiresAt: row.expires_at,
    status: row.status as ProviderChangeStatus,
    approvalBasis: row.approval_basis as ProviderApprovalBasis | null,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at,
    decisionReason: row.decision_reason,
    confirmerDesignationId: row.confirmer_designation_id ?? null,
    confirmedVia: row.approval_basis === null ? null : row.confirmer_designation_id ? "designated" : "group_manager",
  };
}

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const uuidList = (ids: readonly string[]) => Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`));
const forUpdate = (lock: boolean) => (lock ? Prisma.sql`FOR UPDATE` : Prisma.empty);

export function changeRequestTransaction(tx: Tx, actor: ProviderChangeActor, keys: VaultKeyProvider): ProviderChangeTransaction {
  const { tenantId, userId } = actor;
  const { kind, environment } = PROTECTED_CONTEXT;
  const assignments = assignmentTransaction(tx, actor);
  const authority = new ProviderAuthorityPrismaReader(tx, tenantId);
  // O pedido já passou pela autoridade e pelo alcance; aqui só a recusa da rota direta é dispensada.
  const confirmedAssignments = (trail: ProviderChangeTrail) => createProviderAssignmentsRepository(
    (_, work) => work(assignmentTransaction(tx, actor, trail)), { confirmed: true });
  const wholeOrganization = async () => ({ type: "organization" }) as const;

  return {
    lockLiveConfirmerDesignation: userId => authority.lockLiveConfirmerDesignation(userId),
    isOrganizationInGroupToday: groupId => authority.isOrganizationInGroupToday(groupId),
    listConfirmationCandidates: () => authority.listConfirmationCandidates(),
    readUserManagementReach: userId => authority.readUserManagementReach(userId),
    async expireOverdue(exceptId) {
      // SKIP LOCKED: pedido que outra pessoa está decidindo agora é encerrado por essa decisão.
      const rows = await tx.$queryRaw<RequestRow[]>`
        UPDATE provider_change_requests SET status = 'expired', updated_at = now(),
          pending_ciphertext = NULL, pending_iv = NULL, pending_auth_tag = NULL, pending_key_version = NULL
        WHERE tenant_id = ${tenantId}::uuid AND id IN (
          SELECT overdue.id FROM provider_change_requests overdue
          WHERE overdue.tenant_id = ${tenantId}::uuid AND overdue.status = 'pending' AND overdue.expires_at <= now()
            AND overdue.id IS DISTINCT FROM ${exceptId ?? null}::uuid
          ORDER BY overdue.id FOR UPDATE SKIP LOCKED)
        RETURNING ${columns}`;
      return rows.map(toRequest);
    },
    async findByAction(proposedBy, clientActionId) {
      const [row] = await tx.$queryRaw<RequestRow[]>`
        SELECT ${columns} FROM provider_change_requests
        WHERE tenant_id = ${tenantId}::uuid AND proposed_by = ${proposedBy}::uuid AND client_action_id = ${clientActionId}::uuid`;
      return row ? toRequest(row) : null;
    },
    async insertRequest(row) {
      const pending = row.pendingValue;
      const yardIds = row.yardIds.length ? Prisma.sql`ARRAY[${uuidList(row.yardIds)}]` : Prisma.sql`ARRAY[]::uuid[]`;
      try {
        const [saved] = await tx.$queryRaw<RequestRow[]>`
          INSERT INTO provider_change_requests
            (id, tenant_id, operation, kind, environment, connection_id, yard_ids, credential_kind,
             pending_ciphertext, pending_iv, pending_auth_tag, pending_key_version, value_mac, value_mac_key_version,
             expected_state, state_hash, request_digest, client_action_id, reason, proposed_by, proposed_at, expires_at)
          VALUES (${row.id}::uuid, ${tenantId}::uuid, ${row.operation}, ${kind}, ${environment}, ${row.connectionId}::uuid,
            ${yardIds}, ${row.credentialKind},
            ${pending?.ciphertext ?? null}::bytea, ${pending?.iv ?? null}::bytea, ${pending?.authTag ?? null}::bytea,
            ${pending?.keyVersion ?? null}::integer, ${row.valueMac}::bytea, ${row.valueMacKeyVersion}::integer,
            ${JSON.stringify(row.expectedState)}::jsonb, ${row.stateHash}, ${row.requestDigest}, ${row.clientActionId}::uuid,
            ${row.reason}, ${row.proposedBy}::uuid, now(), now() + interval '24 hours')
          ON CONFLICT ("tenant_id", "proposed_by", "client_action_id") DO NOTHING
          RETURNING ${columns}`;
        return saved ? toRequest(saved) : null;
      } catch (error) {
        // A ação repetida sai pelo ON CONFLICT; a outra unicidade que esta linha pode ferir é a de um pendente por alvo.
        if (databaseErrorCodes(error).some(code => code === "23505" || code === "P2002")) rejectWrite("request_already_pending", 409);
        throw error;
      }
    },
    async lockRequest(id) {
      if (!uuid.test(id)) return null;
      const [row] = await tx.$queryRaw<(RequestRow & { overdue: boolean })[]>`
        WITH locked AS MATERIALIZED (
          SELECT ${columns} FROM provider_change_requests
          WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE
        )
        SELECT locked.*, expires_at <= clock_timestamp() AS overdue FROM locked`;
      return row ? { ...toRequest(row), overdue: row.overdue } : null;
    },
    async listRequests(status) {
      const rows = await tx.$queryRaw<RequestRow[]>`
        SELECT ${columns} FROM provider_change_requests
        WHERE tenant_id = ${tenantId}::uuid AND (${status}::text IS NULL OR status = ${status}::text)
        ORDER BY proposed_at DESC, id LIMIT 200`;
      return rows.map(toRequest);
    },
    async closeRequest(id, closing) {
      const count = await tx.$executeRaw`
        WITH decision AS MATERIALIZED (SELECT clock_timestamp() AS observed_at)
        UPDATE provider_change_requests SET status = ${closing.status}, ${closingColumns(closing)} updated_at = decision.observed_at,
          pending_ciphertext = NULL, pending_iv = NULL, pending_auth_tag = NULL, pending_key_version = NULL
        FROM decision
        WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid AND status = 'pending'
          AND (${closing.status}::text <> 'applied' OR expires_at > decision.observed_at)`; // confirm
      return count === 1;
    },

    async readConnection(id, lock) {
      const [row] = await tx.$queryRaw<ChangeTargetConnection[]>`
        SELECT id, kind, provider, environment, status,
          to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt"
        FROM provider_connections WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid ${forUpdate(lock)}`;
      return row ?? null;
    },
    readLiveCredentials(connectionId, lock) {
      return tx.$queryRaw<{ id: string; kind: string }[]>`
        SELECT id, kind FROM provider_connection_credentials
        WHERE tenant_id = ${tenantId}::uuid AND connection_id = ${connectionId}::uuid AND revoked_at IS NULL
        ORDER BY kind ${forUpdate(lock)}`;
    },
    lockDefaultSelection() {
      return acquireScopedTransactionLock(tx, `provider_default:${tenantId.toLowerCase()}:${kind}:${environment}`, "exclusive");
    },
    async readCurrentDefaultId(lock) {
      const [row] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM provider_connections
        WHERE tenant_id = ${tenantId}::uuid AND kind = ${kind} AND environment = ${environment} AND is_default ${forUpdate(lock)}`;
      return row?.id ?? null;
    },
    readLiveAssignments(yardIds, lock) {
      return tx.$queryRaw<{ id: string; yardId: string; connectionId: string }[]>`
        SELECT id, yard_id AS "yardId", connection_id AS "connectionId" FROM yard_provider_assignments
        WHERE tenant_id = ${tenantId}::uuid AND kind = ${kind} AND environment = ${environment} AND ended_at IS NULL
          AND yard_id IN (${uuidList(yardIds)})
        ORDER BY yard_id ${forUpdate(lock)}`;
    },
    readActorYardScope: () => assignments.readActorYardScope(),
    readYards: yardIds => assignments.readYards(yardIds),
    readLiveApiToken: connectionId => openLiveApiToken(tx, tenantId, keys, connectionId),

    async activate(connectionId, trail) {
      await activateConnection(tx, actor, keys, await lockProviderConnection(tx, tenantId, connectionId), trail);
    },
    async setDefault(connectionId, trail) {
      await makeConnectionDefault(tx, actor, await lockProviderConnection(tx, tenantId, connectionId), trail);
    },
    async replaceCredential(connectionId, credentialKind, value, trail) {
      const key = keys.current();
      if (!key) rejectWrite("vault_unavailable", 503);
      const connection = await lockProviderConnection(tx, tenantId, connectionId);
      const previous = await lockLiveCredential(tx, tenantId, connectionId, credentialKind);
      const sealed = sealCredentialRow(connection, credentialKind, value.reveal(), key);
      await replaceCredential(tx, actor, connectionId, previous?.id ?? null, sealed, trail);
    },
    async assignYards(connectionId, yardIds, reason, trail) {
      await confirmedAssignments(trail).assignYards(actor, { kind, connectionId, yardIds, reason }, wholeOrganization);
    },
    async endAssignments(yardIds, reason, trail) {
      await confirmedAssignments(trail).endAssignments(actor, { kind, environment, yardIds, reason }, wholeOrganization);
    },

    async appendRequestAudit({ requestId, action, actorUserId, metadata }) {
      await tx.auditLog.create({ data: {
        tenant_id: tenantId, actor_user_id: actorUserId, action,
        entity: "provider_change_request", entity_id: requestId, metadata: metadata as Prisma.InputJsonObject,
      } });
    },
    async listActiveAdministratorIds() {
      const rows = await tx.user.findMany({
        where: { tenant_id: tenantId, status: "active",
          role_assignments: { some: { tenant_id: tenantId, role: { key: "tenant_admin" } } } },
        select: { id: true }, orderBy: { id: "asc" },
      });
      return rows.map(row => row.id);
    },
    async insertNotices(notices) {
      const { count } = await tx.notification.createMany({
        data: notices.map(notice => ({
          tenant_id: tenantId, recipient_user_id: notice.recipientUserId, type: notice.type, title: notice.title,
          message: notice.message, severity: "warning", source_type: "provider_change_request", source_id: notice.requestId,
          metadata: notice.metadata as Prisma.InputJsonObject, idempotency_key: notice.idempotencyKey,
        })),
        skipDuplicates: true,
      });
      return count;
    },
  };

  function closingColumns(closing: ProviderChangeClosing) {
    if (closing.status === "expired") return Prisma.empty;
    if (closing.status === "stale") return Prisma.sql`decided_by = ${userId}::uuid, decided_at = decision.observed_at,`;
    const basis = closing.status === "applied" ? closing.approvalBasis : null;
    const designationId = closing.status === "applied" ? closing.confirmerDesignationId : null;
    return Prisma.sql`approval_basis = ${basis}, decided_by = ${closing.decidedBy}::uuid, confirmer_designation_id = ${designationId}::uuid, decided_at = decision.observed_at,
          decision_reason = ${closing.decisionReason},`;
  }
}

/**
 * Transação das rotas de pedido. O prazo da trava é maior que o das atribuições: o segundo confirmador precisa esperar o
 * primeiro terminar para receber a resposta certa (o pedido já foi decidido).
 */
export async function withProviderChangeTransaction<T>(
  client: PrismaClient, tenantId: string, work: (tx: Tx) => Promise<T>,
): Promise<T> {
  try {
    return await withTenantRlsBudget(client, tenantId,
      { maxWait: 5_000, timeout: 30_000, lockTimeoutMs: 15_000, statementTimeoutMs: 20_000 }, work);
  } catch (error) {
    const codes = databaseErrorCodes(error);
    if (codes.includes("PPC01")) rejectWrite("default_conflict", 409);
    if (codes.some(code => code === "P2034" || code === "40P01" || code === "40001" || code === "55P03")) {
      rejectWrite("change_conflict", 409);
    }
    throw error;
  }
}
