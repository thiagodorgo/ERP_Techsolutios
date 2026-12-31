import type { Prisma } from "@prisma/client";
import { setProviderDefaultTarget } from "../../database/rls.js";
import { keyForVersion, type VaultKeyProvider } from "../subscription-billing/vault/vault-keys.js";
import { rejectWrite, type PreparedCredential } from "./credential-write.js";
import type { ProviderConnection } from "./provider-connections.repository.js";
import { openProviderCredential } from "./provider-connections.vault.js";

// Primitivas de escrita da conexão. Servem à rota direta (uma pessoa) e ao aplicador do pedido confirmado.
// Quem chama já conferiu a autoridade e já decidiu se a mudança é protegida.

type Tx = Prisma.TransactionClient;
type WriteActor = { readonly tenantId: string; readonly userId: string; readonly roles: readonly string[] };
export type LockedConnection = ProviderConnection & { isDefault: boolean };

/** O pedido que autorizou o ato. Entra na trilha de cada ato aplicado. */
export interface ProviderChangeTrail {
  readonly changeRequestId: string;
  readonly proposedBy: string;
  readonly decidedBy: string;
  readonly approvalBasis: "second_user" | "group_manager";
  readonly confirmedVia?: "group_manager" | "designated";
  readonly confirmerDesignationId?: string | null;
}

type SealedApiToken = {
  id: string;
  ciphertext: Uint8Array;
  iv: Uint8Array;
  authTag: Uint8Array;
  keyVersion: number;
};

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export async function lockProviderConnection(tx: Tx, tenantId: string, id: string): Promise<LockedConnection> {
  if (!uuid.test(id)) rejectWrite("connection_not_found", 404);
  const [row] = await tx.$queryRaw<LockedConnection[]>`
      SELECT id,tenant_id AS "tenantId",kind,provider,environment,label,status,is_default AS "isDefault"
      FROM provider_connections WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
  if (!row) rejectWrite("connection_not_found", 404);
  return row;
}

export async function auditProviderConnection(
  tx: Tx, actor: WriteActor, connectionId: string, action: string,
  extra: { readonly reason?: string; readonly trail?: ProviderChangeTrail } = {},
) {
  await tx.auditLog.create({ data: {
    tenant_id: actor.tenantId, actor_user_id: actor.userId,
    entity: "provider_connection", entity_id: connectionId, action,
    metadata: {
      action, connectionId, actorRoles: [...actor.roles],
      ...(extra.reason === undefined ? {} : { reason: extra.reason }),
      ...(extra.trail ? { ...extra.trail } : {}),
    },
  } });
}

/** Abre a chave viva da API. Conexão sem chave, ou com o cofre indisponível, não é ativada. */
export async function openLiveApiToken(tx: Tx, tenantId: string, keys: VaultKeyProvider, connectionId: string) {
  const kind = "api_token";
  const [credential] = await tx.$queryRaw<SealedApiToken[]>`
        SELECT id,ciphertext,iv,auth_tag AS "authTag",key_version AS "keyVersion"
        FROM provider_connection_credentials WHERE tenant_id = ${tenantId}::uuid
        AND connection_id = ${connectionId}::uuid AND kind = ${kind} AND revoked_at IS NULL`;
  if (!credential) rejectWrite("credential_missing");
  const key = keyForVersion(keys, credential.keyVersion);
  if (!key) rejectWrite("vault_unavailable", 503);
  try {
    return openProviderCredential({
      ciphertext: Buffer.from(credential.ciphertext), iv: Buffer.from(credential.iv),
      authTag: Buffer.from(credential.authTag), keyVersion: credential.keyVersion,
    }, key, { tenantId, connectionId, kind, rowId: credential.id });
  } catch {
    rejectWrite("vault_unavailable", 503);
  }
}

export async function activateConnection(
  tx: Tx, actor: WriteActor, keys: VaultKeyProvider, row: LockedConnection, trail?: ProviderChangeTrail,
) {
  const { tenantId, userId } = actor;
  await openLiveApiToken(tx, tenantId, keys, row.id);
  await tx.$executeRaw`UPDATE provider_connections SET status = 'active',
        activated_by = ${userId}::uuid, activated_at = now(), updated_at = now()
        WHERE tenant_id = ${tenantId}::uuid AND id = ${row.id}::uuid`;
  await auditProviderConnection(tx, actor, row.id, "provider_connection.activated", { trail });
}

export async function makeConnectionDefault(tx: Tx, actor: WriteActor, row: LockedConnection, trail?: ProviderChangeTrail) {
  const { tenantId } = actor;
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
  await auditProviderConnection(tx, actor, row.id, "provider_connection.default_changed", { trail });
}

/** Trava a credencial viva do tipo, se existir. */
export async function lockLiveCredential(tx: Tx, tenantId: string, connectionId: string, kind: string) {
  const [live] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM provider_connection_credentials WHERE tenant_id = ${tenantId}::uuid
        AND connection_id = ${connectionId}::uuid AND kind = ${kind} AND revoked_at IS NULL FOR UPDATE`;
  return live ?? null;
}

/** Revoga a credencial viva e grava a nova, já cifrada para a própria linha. */
export async function replaceCredential(
  tx: Tx, actor: WriteActor, connectionId: string, previousId: string | null, sealed: PreparedCredential,
  trail?: ProviderChangeTrail,
) {
  const { tenantId, userId } = actor;
  if (previousId) await tx.$executeRaw`UPDATE provider_connection_credentials SET revoked_at = now()
        WHERE tenant_id = ${tenantId}::uuid AND id = ${previousId}::uuid AND revoked_at IS NULL`;
  const [saved] = await tx.$queryRaw<{ last4: string | null; createdAt: Date }[]>`INSERT INTO provider_connection_credentials
        (id,tenant_id,connection_id,kind,ciphertext,iv,auth_tag,key_version,last4,created_by,rotated_from_id)
        VALUES (${sealed.rowId}::uuid,${tenantId}::uuid,${connectionId}::uuid,${sealed.kind},${sealed.ciphertext},
          ${sealed.iv},${sealed.authTag},${sealed.keyVersion},${sealed.last4},${userId}::uuid,${previousId}::uuid)
        RETURNING last4,created_at AS "createdAt"`;
  await auditProviderConnection(tx, actor, connectionId, "provider_connection.credential_set", { trail });
  return saved!;
}
