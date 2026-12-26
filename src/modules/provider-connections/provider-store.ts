import type { Prisma, PrismaClient } from "@prisma/client";
import { setTenantRlsContext } from "../../database/rls.js";
import { PLATFORM_ORGANIZATION_SLUG } from "../subscription-billing/economic-groups/economic-group-managers.repository.js";
import { todayBusinessDate } from "../subscription-billing/economic-groups/membership.rules.js";
import { EnvVaultKeyProvider } from "../subscription-billing/vault/vault-keys.js";
import { env } from "../../config/env.js";
import { credentialView } from "./provider-connections.dto.js";
import { prepareCredential, rejectWrite } from "./credential-write.js";
import type { ProviderConnection } from "./provider-connections.repository.js";
import { ProviderConnectionService } from "./provider-connections.service.js";

type Actor = { tenantId: string; userId: string; roles: readonly string[]; permissions: readonly string[] };
type Tx = Prisma.TransactionClient;
type Live = { id: string; kind: string; last4: string | null; createdAt: Date };

async function manager(tx: Tx, actor: Actor) {
  const day = new Date(todayBusinessDate(new Date()));
  const member = await tx.economicGroupMember.findFirst({
    where: { tenant_id: actor.tenantId, valid_from: { lte: day }, OR: [{ valid_to: null }, { valid_to: { gt: day } }],
      group: { deleted_at: null } },
  });
  if (!member) return false;
  const link = await tx.authIdentityLink.findFirst({ where: { tenant_id: actor.tenantId, user_id: actor.userId } });
  const platform = await tx.tenant.findUnique({ where: { slug: PLATFORM_ORGANIZATION_SLUG }, select: { id: true } });
  if (!link || !platform) return false;
  await setTenantRlsContext(tx, platform.id);
  const mark = await tx.economicGroupManager.findFirst({
    where: { tenant_id: platform.id, identity_id: link.identity_id, group_id: member.group_id, revoked_at: null },
    select: { id: true },
  });
  await setTenantRlsContext(tx, actor.tenantId);
  return Boolean(mark);
}

export class ProviderStore {
  constructor(private readonly client: PrismaClient, private readonly actor: Actor) {}

  private run<T>(permission: "provider_connections:read" | "provider_connections:manage", work: (tx: Tx) => Promise<T>) {
    const actor = this.actor;
    return this.client.$transaction(async tx => {
      await setTenantRlsContext(tx, actor.tenantId);
      if (!await manager(tx, actor)) {
        const admin = actor.roles.includes("tenant_admin");
        const auditor = permission === "provider_connections:read" && actor.roles.includes("auditor");
        if (!actor.permissions.includes(permission)) rejectWrite("forbidden", 403);
        if (!admin && !auditor) {
          const now = new Date();
          const grant = await tx.userPermissionGrant.findFirst({ where: {
            tenant_id: actor.tenantId, user_id: actor.userId, permission: { key: permission },
            effect: "allow", revoked_at: null, starts_at: { lte: now },
            OR: [{ expires_at: null }, { expires_at: { gt: now } }],
          } });
          const scope = await tx.userAccessScope.findFirst({ where: {
            tenant_id: actor.tenantId, user_id: actor.userId, scope_type: "ORGANIZATION",
          } });
          if (!grant || !scope || !actor.roles.some(role => role !== "super_admin" && role !== "platform_admin")) {
            rejectWrite("forbidden", 403);
          }
        }
      }
      return work(tx);
    });
  }

  private async audit(tx: Tx, id: string, action: string) {
    await tx.auditLog.create({ data: {
      tenant_id: this.actor.tenantId, actor_user_id: this.actor.userId,
      entity: "provider_connection", entity_id: id, action,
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

  rotate(id: string, input: { kind: unknown; value: unknown }) {
    const { tenantId, userId } = this.actor;
    return this.run("provider_connections:manage", async tx => {
      if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) rejectWrite("connection_not_found", 404);
      const [row] = await tx.$queryRaw<ProviderConnection[]>`
        SELECT id,tenant_id AS "tenantId",kind,provider,environment,label,status FROM provider_connections
        WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
      if (!row) rejectWrite("connection_not_found", 404);
      if (input.kind !== "api_token" && input.kind !== "webhook_secret") rejectWrite("invalid_credential");
      const [old] = await tx.$queryRaw<Live[]>`
        SELECT id FROM provider_connection_credentials WHERE tenant_id = ${tenantId}::uuid
        AND connection_id = ${id}::uuid AND kind = ${input.kind} AND revoked_at IS NULL FOR UPDATE`;
      const sealed = prepareCredential(row, input, Boolean(old), new EnvVaultKeyProvider(env).current());
      if (old) await tx.$executeRaw`UPDATE provider_connection_credentials SET revoked_at = now()
        WHERE tenant_id = ${tenantId}::uuid AND id = ${old.id}::uuid AND revoked_at IS NULL`;
      const [saved] = await tx.$queryRaw<Live[]>`INSERT INTO provider_connection_credentials
        (id,tenant_id,connection_id,kind,ciphertext,iv,auth_tag,key_version,last4,created_by,rotated_from_id)
        VALUES (${sealed.rowId}::uuid,${tenantId}::uuid,${row.id}::uuid,${sealed.kind},${sealed.ciphertext},
          ${sealed.iv},${sealed.authTag},${sealed.keyVersion},${sealed.last4},${userId}::uuid,${old?.id ?? null}::uuid)
        RETURNING last4,created_at AS "createdAt"`;
      await this.audit(tx, row.id, old ? "provider_credential.rotated" : "provider_credential.created");
      return credentialView(saved!);
    });
  }
}
