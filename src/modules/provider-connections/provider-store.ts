import { isTenantAssignableRole } from "../core-saas/permissions/catalog.js";
import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls, setIdentityRlsContext, setProviderDefaultTarget } from "../../database/rls.js";
import { todayBusinessDate } from "../subscription-billing/economic-groups/membership.rules.js";
import { databaseErrorCodes } from "../../database/transient-db-error.js";
import { EnvVaultKeyProvider, keyForVersion } from "../subscription-billing/vault/vault-keys.js";
import { env } from "../../config/env.js";
import { isProtectedLifecycleChange } from "./provider-change-policy.js";
import { credentialView } from "./provider-connections.dto.js";
import { openProviderCredential } from "./provider-connections.vault.js";
import { prepareCredential, rejectWrite } from "./credential-write.js";
import type { ProviderConnection } from "./provider-connections.repository.js";
import { ProviderConnectionService } from "./provider-connections.service.js";
import { containsLikelyProviderKey } from "./provider-key-text.js";
import { assignmentTransaction, withProviderAssignmentsTransaction } from "./provider-assignments-prisma.repository.js";
import { createProviderAssignmentsRepository } from "./provider-assignments.repository.js";
import { ProviderAssignmentsService } from "./provider-assignments.service.js";

type Actor = { tenantId: string; userId: string; roles: readonly string[]; permissions: readonly string[] };
type ProviderPermission = "provider_connections:read" | "provider_connections:manage";
type Tx = Prisma.TransactionClient;
type Live = { id: string; kind: string; last4: string | null; createdAt: Date };
type LockedConnection = ProviderConnection & { isDefault: boolean };
type SealedApiToken = {
  id: string;
  ciphertext: Uint8Array;
  iv: Uint8Array;
  authTag: Uint8Array;
  keyVersion: number;
};

async function manager(tx: Tx, actor: Actor) {
  const day = new Date(todayBusinessDate(new Date()));
  const members = await tx.economicGroupMember.findMany({
    where: { tenant_id: actor.tenantId, valid_from: { lte: day }, OR: [{ valid_to: null }, { valid_to: { gt: day } }],
      group: { deleted_at: null } },
  });
  const [member] = members;
  if (!member || members.length !== 1) return false;
  const identityId = await setIdentityRlsContext(tx, actor);
  if (!identityId) return false;
  const mark = await tx.economicGroupManager.findFirst({
    where: { identity_id: identityId, group_id: member.group_id, revoked_at: null },
    select: { id: true },
  });
  return Boolean(mark);
}

export class ProviderStore {
  constructor(private readonly client: PrismaClient, private readonly actor: Actor, private readonly keys = new EnvVaultKeyProvider(env)) {}

  private async authorize(tx: Tx, permission: ProviderPermission): Promise<"organization" | "delegated"> {
    const actor = this.actor;
    const user = await tx.user.findFirst({
      where: { id: actor.userId, tenant_id: actor.tenantId, status: "active" },
      select: { id: true },
    });
    if (!user) rejectWrite("forbidden", 403);
    if (await manager(tx, actor)) return "organization";

    const eligiblePermissions = (permission === "provider_connections:read"
      ? [permission, "provider_connections:manage"] : [permission]).filter(key => actor.permissions.includes(key));
    if (!eligiblePermissions.length) rejectWrite("forbidden", 403);
    const auditor = permission === "provider_connections:read"
      && actor.roles.includes("auditor") && actor.permissions.includes(permission);
    if (actor.roles.includes("tenant_admin") || auditor) return "organization";
    if (!actor.roles.some(isTenantAssignableRole)) rejectWrite("forbidden", 403);

    const now = new Date();
    const grant = await tx.userPermissionGrant.findFirst({ where: {
      tenant_id: actor.tenantId, user_id: actor.userId, permission: { key: { in: eligiblePermissions } },
      effect: "allow", revoked_at: null, starts_at: { lte: now },
      OR: [{ expires_at: null }, { expires_at: { gt: now } }],
    } });
    if (!grant) rejectWrite("forbidden", 403);
    return "delegated";
  }

  private run<T>(permission: ProviderPermission, work: (tx: Tx) => Promise<T>) {
    const actor = this.actor;
    return withTenantRls(this.client, actor.tenantId, async tx => {
      if (await this.authorize(tx, permission) === "delegated") {
        const scope = await tx.userAccessScope.findFirst({ where: {
          tenant_id: actor.tenantId, user_id: actor.userId, scope_type: "ORGANIZATION",
        } });
        if (!scope) rejectWrite("forbidden", 403);
      }
      return work(tx);
    });
  }

  withAssignments<T>(permission: ProviderPermission, work: (service: ProviderAssignmentsService) => Promise<T>) {
    const actor = this.actor;
    return withProviderAssignmentsTransaction(this.client, actor.tenantId, async tx => {
      const authority = await this.authorize(tx, permission);
      const repository = createProviderAssignmentsRepository((_, run) => run(assignmentTransaction(tx, actor)));
      const service = new ProviderAssignmentsService(repository, actor, async reader =>
        authority === "organization" ? { type: "organization" } : reader.readActorYardScope());
      return work(service);
    });
  }

  private async audit(tx: Tx, id: string, action: string, reason?: string) {
    await tx.auditLog.create({ data: {
      tenant_id: this.actor.tenantId, actor_user_id: this.actor.userId,
      entity: "provider_connection", entity_id: id, action,
      metadata: { action, connectionId: id, actorRoles: [...this.actor.roles], ...(reason === undefined ? {} : { reason }) },
    } });
  }

  create(input: Parameters<ProviderConnectionService["create"]>[1]) {
    return this.run("provider_connections:manage", async tx => {
      const service = new ProviderConnectionService({
        create: async row => {
          await tx.$executeRaw`INSERT INTO provider_connections
            (id,tenant_id,kind,provider,environment,label,created_by)
            VALUES (${row.id}::uuid,${row.tenantId}::uuid,${row.kind},${row.provider},${row.environment},${row.label},${this.actor.userId}::uuid)`;
          await this.audit(tx, row.id, "provider_connection.created");
        },
      });
      const { id, kind, provider, environment, label, status } = await service.create(this.actor.tenantId, input);
      return { id, kind, provider, environment, label, status };
    });
  }

  list() {
    return this.run("provider_connections:read", async tx => {
      const rows = await tx.$queryRaw<(ProviderConnection & { isDefault: boolean })[]>`
        SELECT id,kind,provider,environment,label,status,is_default AS "isDefault"
        FROM provider_connections WHERE tenant_id = ${this.actor.tenantId}::uuid ORDER BY created_at,id`;
      const live = await tx.$queryRaw<(Live & { connectionId: string })[]>`
        SELECT connection_id AS "connectionId",kind,last4,created_at AS "createdAt"
        FROM provider_connection_credentials WHERE tenant_id = ${this.actor.tenantId}::uuid AND revoked_at IS NULL`;
      const byKey = new Map(live.map(row => [row.connectionId + row.kind, row]));
      return rows.map(row => ({
        ...row, apiToken: credentialView(byKey.get(row.id + "api_token") ?? null),
        webhookSecret: credentialView(byKey.get(row.id + "webhook_secret") ?? null),
      }));
    });
  }

  private async lockConnection(tx: Tx, id: string): Promise<LockedConnection> {
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) rejectWrite("connection_not_found", 404);
    const [row] = await tx.$queryRaw<LockedConnection[]>`
      SELECT id,tenant_id AS "tenantId",kind,provider,environment,label,status,is_default AS "isDefault"
      FROM provider_connections WHERE tenant_id = ${this.actor.tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
    if (!row) rejectWrite("connection_not_found", 404);
    return row;
  }

  activate(id: string) {
    const { tenantId, userId } = this.actor;
    return this.run("provider_connections:manage", async tx => {
      const row = await this.lockConnection(tx, id);
      if (row.status === "retired") rejectWrite("invalid_transition");
      if (row.status === "active") rejectWrite("invalid_transition");
      if (isProtectedLifecycleChange({ ...row, operation: "activate" })) rejectWrite("second_confirmation_required");

      const kind = "api_token";
      const [credential] = await tx.$queryRaw<SealedApiToken[]>`
        SELECT id,ciphertext,iv,auth_tag AS "authTag",key_version AS "keyVersion"
        FROM provider_connection_credentials WHERE tenant_id = ${tenantId}::uuid
        AND connection_id = ${row.id}::uuid AND kind = ${kind} AND revoked_at IS NULL`;
      if (!credential) rejectWrite("credential_missing");
      const key = keyForVersion(this.keys, credential.keyVersion);
      if (!key) rejectWrite("vault_unavailable", 503);
      try {
        openProviderCredential({
          ciphertext: Buffer.from(credential.ciphertext), iv: Buffer.from(credential.iv),
          authTag: Buffer.from(credential.authTag), keyVersion: credential.keyVersion,
        }, key, { tenantId, connectionId: row.id, kind, rowId: credential.id });
      } catch {
        rejectWrite("vault_unavailable", 503);
      }

      await tx.$executeRaw`UPDATE provider_connections SET status = 'active',
        activated_by = ${userId}::uuid, activated_at = now(), updated_at = now()
        WHERE tenant_id = ${tenantId}::uuid AND id = ${row.id}::uuid`;
      await this.audit(tx, row.id, "provider_connection.activated");
      return { id: row.id, status: "active", isDefault: false };
    });
  }

  async setDefault(id: string) {
    const { tenantId } = this.actor;
    try {
      return await this.run("provider_connections:manage", async tx => {
        const row = await this.lockConnection(tx, id);
        if (row.status !== "active") rejectWrite("connection_not_active");
        if (isProtectedLifecycleChange({ ...row, operation: "default" })) rejectWrite("second_confirmation_required");
        if (row.isDefault) return { id: row.id, status: row.status, isDefault: true };

        await tx.$executeRaw`UPDATE provider_connections SET is_default = false, updated_at = now()
          WHERE tenant_id = ${tenantId}::uuid AND kind = ${row.kind} AND environment = ${row.environment} AND is_default`;

        // O adaptador Prisma retém os campos da violação 23505, mas não o nome do índice.
        // O PostgreSQL distingue o índice pelo diagnóstico estruturado antes de devolver o SQLSTATE.
        await setProviderDefaultTarget(tx, row.id);
        await tx.$executeRaw`DO $provider_default$
          DECLARE conflict_index text;
          BEGIN
            UPDATE provider_connections SET is_default = true, updated_at = now()
            WHERE tenant_id = current_setting('app.current_tenant_id')::uuid
              AND id = current_setting('app.provider_default_target')::uuid;
          EXCEPTION WHEN unique_violation THEN
            GET STACKED DIAGNOSTICS conflict_index = CONSTRAINT_NAME;
            IF conflict_index = 'provider_connections_default_key' THEN
              RAISE EXCEPTION USING ERRCODE = 'PPC01', MESSAGE = 'default_conflict';
            END IF;
            RAISE;
          END;
        $provider_default$`;
        await this.audit(tx, row.id, "provider_connection.default_changed");
        return { id: row.id, status: row.status, isDefault: true };
      });
    } catch (error) {
      if (databaseErrorCodes(error).includes("PPC01")) rejectWrite("default_conflict", 409);
      throw error;
    }
  }

  retire(id: string, inputReason: unknown) {
    const { tenantId, userId } = this.actor;
    return this.run("provider_connections:manage", async tx => {
      const row = await this.lockConnection(tx, id);
      if (row.status === "retired") rejectWrite("invalid_transition");
      const reason = typeof inputReason === "string" ? inputReason.trim() : "";
      if (!reason || containsLikelyProviderKey(reason)) rejectWrite("invalid_reason");

      await tx.$executeRaw`UPDATE provider_connections SET status = 'retired', is_default = false,
        retired_by = ${userId}::uuid, retired_at = now(), updated_at = now()
        WHERE tenant_id = ${tenantId}::uuid AND id = ${row.id}::uuid`;
      await this.audit(tx, row.id, "provider_connection.retired", reason);
      return { id: row.id, status: "retired", isDefault: false };
    });
  }

  rotate(id: string, input: { kind: unknown; value: unknown }) {
    const { tenantId, userId } = this.actor;
    return this.run("provider_connections:manage", async tx => {
      const row = await this.lockConnection(tx, id);
      if (input.kind !== "api_token" && input.kind !== "webhook_secret") rejectWrite("invalid_credential");
      const [old] = await tx.$queryRaw<Live[]>`
        SELECT id FROM provider_connection_credentials WHERE tenant_id = ${tenantId}::uuid
        AND connection_id = ${id}::uuid AND kind = ${input.kind} AND revoked_at IS NULL FOR UPDATE`;
      const sealed = prepareCredential(row, input, Boolean(old), this.keys.current());
      if (old) await tx.$executeRaw`UPDATE provider_connection_credentials SET revoked_at = now()
        WHERE tenant_id = ${tenantId}::uuid AND id = ${old.id}::uuid AND revoked_at IS NULL`;
      const [saved] = await tx.$queryRaw<Live[]>`INSERT INTO provider_connection_credentials
        (id,tenant_id,connection_id,kind,ciphertext,iv,auth_tag,key_version,last4,created_by,rotated_from_id)
        VALUES (${sealed.rowId}::uuid,${tenantId}::uuid,${row.id}::uuid,${sealed.kind},${sealed.ciphertext},
          ${sealed.iv},${sealed.authTag},${sealed.keyVersion},${sealed.last4},${userId}::uuid,${old?.id ?? null}::uuid)
        RETURNING last4,created_at AS "createdAt"`;
      await this.audit(tx, row.id, "provider_connection.credential_set");
      return credentialView(saved!);
    });
  }
}
