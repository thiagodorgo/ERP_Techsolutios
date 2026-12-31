import { randomBytes, randomUUID } from "node:crypto";
import { hashProviderWebhookKey } from "./provider-webhook-prisma.repository.js";
import { isTenantAssignableRole } from "../core-saas/permissions/catalog.js";
import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls, setIdentityRlsContext } from "../../database/rls.js";
import { todayBusinessDate } from "../subscription-billing/economic-groups/membership.rules.js";
import { databaseErrorCodes } from "../../database/transient-db-error.js";
import { EnvVaultKeyProvider } from "../subscription-billing/vault/vault-keys.js";
import { env } from "../../config/env.js";
import { isProtectedLifecycleChange } from "./provider-change-policy.js";
import { credentialView, providerConnectionView, type ProviderConnectionListRow } from "./provider-connections.dto.js";
import {
  activateConnection, auditProviderConnection, lockLiveCredential, lockProviderConnection, makeConnectionDefault, replaceCredential,
} from "./provider-connection-writes.js";
import { prepareCredential, rejectWrite } from "./credential-write.js";
import { ProviderConnectionService } from "./provider-connections.service.js";
import { containsLikelyProviderKey } from "./provider-key-text.js";
import { assignmentTransaction, withProviderAssignmentsTransaction } from "./provider-assignments-prisma.repository.js";
import { createProviderAssignmentsRepository } from "./provider-assignments.repository.js";
import { ProviderAssignmentsService } from "./provider-assignments.service.js";
import { changeRequestTransaction, withProviderChangeTransaction } from "./provider-change-requests-prisma.repository.js";
import { CommittedRefusal, ProviderChangeRequestsService } from "./provider-change-requests.service.js";
import { confirmerRepository } from "./provider-change-confirmers-prisma.repository.js";
import type { ConfirmerAuthority } from "./provider-change-confirmers.repository.js";
import { ProviderChangeConfirmersService } from "./provider-change-confirmers.service.js";
import { ProviderAuthorityPrismaReader } from "./provider-authority-prisma.reader.js";

type Actor = { tenantId: string; userId: string; roles: readonly string[]; permissions: readonly string[] };
type ProviderPermission = "provider_connections:read" | "provider_connections:manage";
type Tx = Prisma.TransactionClient;
type Live = { id: string; kind: string; last4: string | null; createdAt: Date };
const webhookConfirmationMs = 10 * 60_000;
const confirmationUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function recognizedGroup(tx: Tx, actor: Actor): Promise<string | null> {
  const day = new Date(todayBusinessDate(new Date()));
  const members = await tx.economicGroupMember.findMany({
    where: { tenant_id: actor.tenantId, valid_from: { lte: day }, OR: [{ valid_to: null }, { valid_to: { gt: day } }],
      group: { deleted_at: null } },
  });
  const [member] = members;
  if (!member || members.length !== 1) return null;
  const identityId = await setIdentityRlsContext(tx, actor);
  if (!identityId) return null;
  const mark = await tx.economicGroupManager.findFirst({
    where: { identity_id: identityId, group_id: member.group_id, revoked_at: null },
    select: { id: true },
  });
  return mark ? member.group_id : null;
}

export class ProviderStore {
  constructor(private readonly client: PrismaClient, private readonly actor: Actor, private readonly keys = new EnvVaultKeyProvider(env)) {}

  private findActiveActor(tx: Tx) {
    const actor = this.actor;
    return tx.user.findFirst({
      where: {
        id: actor.userId, tenant_id: actor.tenantId, status: "active",
        role_assignments: { some: { tenant_id: actor.tenantId } },
      },
      select: { id: true },
    });
  }

  private async authorize(tx: Tx, permission: ProviderPermission): Promise<"organization" | "delegated" | "group_manager"> {
    const actor = this.actor;
    if (!await this.findActiveActor(tx)) rejectWrite("forbidden", 403);
    if (await recognizedGroup(tx, actor)) return "group_manager";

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

  listConfirmers(status: unknown) {
    return withTenantRls(this.client, this.actor.tenantId, async tx => {
      await this.authorize(tx, "provider_connections:read");
      return new ProviderChangeConfirmersService(confirmerRepository(tx, this.actor.tenantId)).list(status);
    });
  }

  designateConfirmer(body: Record<string, unknown>) {
    return this.runConfirmerWrite((service, authority) => service.designate(authority, body));
  }

  revokeConfirmer(id: string, body: Record<string, unknown>) {
    return this.runConfirmerWrite((service, authority) => service.revoke(authority, id, body));
  }

  private async requireGroupManagerAuthority(tx: Tx): Promise<ConfirmerAuthority> {
    if (!await this.findActiveActor(tx)) rejectWrite("group_manager_required", 403);
    const groupId = await recognizedGroup(tx, this.actor);
    if (!groupId) rejectWrite("group_manager_required", 403);
    return { basis: "group_manager", groupId, userId: this.actor.userId };
  }

  private runConfirmerWrite<T>(
    work: (service: ProviderChangeConfirmersService, authority: ConfirmerAuthority) => Promise<T>,
  ) {
    const { tenantId } = this.actor;
    return withTenantRls(this.client, tenantId, async tx => {
      const authority = await this.requireGroupManagerAuthority(tx);
      return work(new ProviderChangeConfirmersService(confirmerRepository(tx, tenantId)), authority);
    });
  }

  private async assertWebhookConnection(tx: Tx, connectionId: string) {
    const { tenantId } = this.actor;
    const connection = await lockProviderConnection(tx, tenantId, connectionId);
    if (connection.kind !== "payment") rejectWrite("webhook_not_supported_for_kind", 422);
    if (connection.status === "retired") rejectWrite("connection_retired", 422);
    if (connection.provider !== "stripe") rejectWrite("adapter_unavailable", 422);
  }

  rotateWebhookKey(connectionId: string) {
    return this.run("provider_connections:manage", async (tx) => {
      const { tenantId, userId } = this.actor;
      await this.assertWebhookConnection(tx, connectionId);
      const webhookKey = randomBytes(32).toString("hex");
      const confirmationId = randomUUID();
      const now = new Date();
      await tx.providerWebhookRoute.updateMany({
        where: {
          tenant_id: tenantId, connection_id: connectionId, created_by: userId,
          revoked_at: { not: null }, confirmation_id: { not: null },
        },
        data: { confirmation_id: null },
      });
      await tx.providerWebhookRoute.create({
        data: {
          tenant_id: tenantId,
          connection_id: connectionId,
          webhook_key_hash: hashProviderWebhookKey(webhookKey),
          created_by: userId,
          created_at: now,
          revoked_at: now,
          confirmation_id: confirmationId,
        },
      });
      return { webhookKey, confirmationId };
    });
  }

  confirmWebhookKey(connectionId: string, confirmationId: unknown) {
    return this.run("provider_connections:manage", async (tx) => {
      await this.assertWebhookConnection(tx, connectionId);
      if (typeof confirmationId !== "string" || !confirmationUuid.test(confirmationId)) {
        rejectWrite("invalid_webhook_key_confirmation");
      }
      const { tenantId, userId } = this.actor;
      const scope = { tenant_id: tenantId, connection_id: connectionId };
      const proposed = await tx.providerWebhookRoute.findFirst({
        where: { ...scope, created_by: userId, confirmation_id: confirmationId },
        select: { webhook_key_hash: true, created_at: true, revoked_at: true },
      });
      const now = new Date();
      if (!proposed || proposed.created_at.getTime() + webhookConfirmationMs <= now.getTime()) {
        rejectWrite("webhook_key_confirmation_expired", 409);
      }
      if (proposed.revoked_at === null) return { confirmed: true as const };
      await tx.providerWebhookRoute.updateMany({
        where: { ...scope, revoked_at: null },
        data: { revoked_at: now, confirmation_id: null },
      });
      await tx.providerWebhookRoute.updateMany({
        where: { ...scope, confirmation_id: { not: null } },
        data: { confirmation_id: null },
      });
      await tx.providerWebhookRoute.update({
        where: { webhook_key_hash: proposed.webhook_key_hash },
        data: { revoked_at: null, confirmation_id: confirmationId },
      });
      await auditProviderConnection(tx, this.actor, connectionId, "provider_connection.webhook_key_created");
      return { confirmed: true as const };
    });
  }

  withAssignments<T>(permission: ProviderPermission, work: (service: ProviderAssignmentsService) => Promise<T>) {
    const actor = this.actor;
    return withProviderAssignmentsTransaction(this.client, actor.tenantId, async tx => {
      const authority = await this.authorize(tx, permission);
      const repository = createProviderAssignmentsRepository((_, run) => run(assignmentTransaction(tx, actor)));
      const service = new ProviderAssignmentsService(repository, actor, async reader =>
        authority === "delegated" ? reader.readActorYardScope() : { type: "organization" });
      return work(service);
    });
  }

  /** Recusa gravada (pedido vencido ou velho) só vira erro depois do commit. */
  async withChangeRequests<T>(work: (service: ProviderChangeRequestsService) => Promise<T>): Promise<Exclude<T, CommittedRefusal>> {
    const { actor, keys } = this;
    const result = await withProviderChangeTransaction(this.client, actor.tenantId, tx => work(new ProviderChangeRequestsService(
      changeRequestTransaction(tx, actor, keys), actor, keys,
      {
        authorize: async (permission, lock = false) => {
          if (!await this.findActiveActor(tx)) rejectWrite("forbidden", 403);
          if (await recognizedGroup(tx, actor)) return "organization";
          const authority = await new ProviderAuthorityPrismaReader(tx, actor.tenantId).authorize(actor.userId, permission, lock);
          if (authority === null) rejectWrite("forbidden", 403);
          return authority;
        },
        // A decisão relê o vínculo e a marca na mesma transação, inclusive depois da trava do pedido.
        recognizeGroupManager: async () => Boolean(await this.findActiveActor(tx) && await recognizedGroup(tx, actor)),
      })));
    if (result instanceof CommittedRefusal) rejectWrite(result.code, result.status);
    return result as Exclude<T, CommittedRefusal>;
  }

  create(input: Parameters<ProviderConnectionService["create"]>[1]) {
    return this.run("provider_connections:manage", async tx => {
      const service = new ProviderConnectionService({
        create: async row => {
          await tx.$executeRaw`INSERT INTO provider_connections
            (id,tenant_id,kind,provider,environment,label,created_by)
            VALUES (${row.id}::uuid,${row.tenantId}::uuid,${row.kind},${row.provider},${row.environment},${row.label},${this.actor.userId}::uuid)`;
          await auditProviderConnection(tx, this.actor, row.id, "provider_connection.created");
        },
      });
      const { id, kind, provider, environment, label, status } = await service.create(this.actor.tenantId, input);
      return { id, kind, provider, environment, label, status };
    });
  }

  list(includeAuthority = false) {
    return withTenantRls(this.client, this.actor.tenantId, async tx => {
      await this.authorize(tx, "provider_connections:read");
      const rows = await tx.$queryRaw<ProviderConnectionListRow[]>`
        SELECT id,kind,provider,environment,label,status,is_default AS "isDefault",
               created_at AS "createdAt",updated_at AS "updatedAt"
        FROM provider_connections WHERE tenant_id = ${this.actor.tenantId}::uuid ORDER BY created_at,id`;
      const live = await tx.$queryRaw<(Live & { connectionId: string })[]>`
        SELECT connection_id AS "connectionId",kind,last4,created_at AS "createdAt"
        FROM provider_connection_credentials WHERE tenant_id = ${this.actor.tenantId}::uuid AND revoked_at IS NULL`;
      const byKey = new Map(live.map(row => [row.connectionId + row.kind, row]));
      const items = rows.map(row => providerConnectionView(
        row,
        byKey.get(row.id + "api_token") ?? null,
        byKey.get(row.id + "webhook_secret") ?? null,
      ));
      if (!includeAuthority) return items;
      return { items, manageYardIds: await this.catalogManagementYards(tx) };
    });
  }

  private async catalogManagementYards(tx: Tx): Promise<readonly string[] | null> {
    try {
      if (await this.authorize(tx, "provider_connections:manage") !== "delegated") return null;
      const reach = await assignmentTransaction(tx, this.actor).readActorYardScope();
      return reach.type === "organization" ? null : reach.yardIds;
    } catch (error) {
      if (error instanceof Error && "status" in error && error.status === 403 && error.message === "forbidden") return [];
      throw error;
    }
  }

  activate(id: string) {
    return this.run("provider_connections:manage", async tx => {
      const row = await lockProviderConnection(tx, this.actor.tenantId, id);
      if (row.status !== "draft") rejectWrite("invalid_transition");
      if (isProtectedLifecycleChange({ ...row, operation: "activate" })) rejectWrite("second_confirmation_required");
      await activateConnection(tx, this.actor, this.keys, row);
      return { id: row.id, status: "active", isDefault: false };
    });
  }

  async setDefault(id: string) {
    try {
      return await this.run("provider_connections:manage", async tx => {
        const row = await lockProviderConnection(tx, this.actor.tenantId, id);
        if (row.status !== "active") rejectWrite("connection_not_active");
        if (isProtectedLifecycleChange({ ...row, operation: "default" })) rejectWrite("second_confirmation_required");
        if (!row.isDefault) await makeConnectionDefault(tx, this.actor, row);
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
      const row = await lockProviderConnection(tx, tenantId, id);
      if (row.status === "retired") rejectWrite("invalid_transition");
      const reason = typeof inputReason === "string" ? inputReason.trim() : "";
      if (!reason || containsLikelyProviderKey(reason)) rejectWrite("invalid_reason");

      await tx.$executeRaw`UPDATE provider_connections SET status = 'retired', is_default = false,
        retired_by = ${userId}::uuid, retired_at = now(), updated_at = now()
        WHERE tenant_id = ${tenantId}::uuid AND id = ${row.id}::uuid`;
      await auditProviderConnection(tx, this.actor, row.id, "provider_connection.retired", { reason });
      return { id: row.id, status: "retired", isDefault: false };
    });
  }

  rotate(id: string, input: { kind: unknown; value: unknown }) {
    const { tenantId } = this.actor;
    return this.run("provider_connections:manage", async tx => {
      const row = await lockProviderConnection(tx, tenantId, id);
      if (input.kind !== "api_token" && input.kind !== "webhook_secret") rejectWrite("invalid_credential");
      const old = await lockLiveCredential(tx, tenantId, row.id, input.kind);
      const sealed = prepareCredential(row, input, Boolean(old), this.keys.current());
      return credentialView(await replaceCredential(tx, this.actor, row.id, old?.id ?? null, sealed));
    });
  }
}
