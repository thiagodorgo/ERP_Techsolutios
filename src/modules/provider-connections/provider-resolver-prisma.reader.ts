import type { Prisma, PrismaClient } from "@prisma/client";
import { env } from "../../config/env.js";
import { withTenantRls } from "../../database/rls.js";
import { keyForVersion, type VaultKeyProvider } from "../subscription-billing/vault/vault-keys.js";
import { providerCatalog } from "./provider-connections.catalog.js";
import { openProviderCredential } from "./provider-connections.vault.js";
import { resolveProviderForYard, type ProviderResolutionInput, type ProviderResolverReader } from "./provider-resolver.js";

const connectionSelect = { id: true, provider: true, status: true } as const;

export function createPrismaProviderResolverReader(
  tx: Prisma.TransactionClient,
  keys: VaultKeyProvider,
  { tenantId, kind, environment }: Omit<ProviderResolutionInput, "yardId">,
): ProviderResolverReader {
  const scope = { tenant_id: tenantId, kind, environment };
  return {
    async isYardActive(yardId) {
      return (await tx.yard.findFirst({
        where: { id: yardId, tenant_id: tenantId, active: true },
        select: { id: true },
      })) !== null;
    },
    async findAssignedConnection(yardId) {
      const assignment = await tx.yardProviderAssignment.findFirst({
        where: { ...scope, yard_id: yardId, ended_at: null },
        select: { connection: { select: connectionSelect } },
      });
      return assignment?.connection ?? null;
    },
    findDefaultConnection() {
      return tx.providerConnection.findFirst({
        where: { ...scope, is_default: true, status: "active" },
        select: connectionSelect,
      });
    },
    async hasReadableCredential(connectionId) {
      return Boolean(await readPrismaPaymentApiToken(tx, keys, tenantId, connectionId));
    },
  };
}

export function resolvePrismaProviderForYard(
  client: PrismaClient,
  keys: VaultKeyProvider,
  input: Omit<ProviderResolutionInput, "environment">,
) {
  const environment = env.NODE_ENV === "production" ? "production" : "sandbox";
  const request = { ...input, environment } satisfies ProviderResolutionInput;
  return withTenantRls(client, input.tenantId, (tx) => resolveProviderForYard(
    createPrismaProviderResolverReader(tx, keys, request),
    request,
    (provider) => Object.hasOwn(providerCatalog, provider) &&
      providerCatalog[provider as keyof typeof providerCatalog].adapterAvailable,
  ), { isolationLevel: "RepeatableRead" });
}

export async function readPrismaPaymentApiToken(
  tx: Prisma.TransactionClient,
  keys: VaultKeyProvider,
  tenantId: string,
  connectionId: string,
) {
  const kind = "api_token";
  const credential = await tx.providerConnectionCredential.findFirst({
    where: { tenant_id: tenantId, connection_id: connectionId, kind, revoked_at: null },
    select: { id: true, ciphertext: true, iv: true, auth_tag: true, key_version: true },
  });
  if (!credential) return undefined;
  const key = keyForVersion(keys, credential.key_version);
  if (!key) return undefined;

  try {
    return openProviderCredential({
      ciphertext: Buffer.from(credential.ciphertext),
      iv: Buffer.from(credential.iv),
      authTag: Buffer.from(credential.auth_tag),
      keyVersion: credential.key_version,
    }, key, { tenantId, connectionId, kind, rowId: credential.id });
  } catch {
    return undefined;
  }
}
