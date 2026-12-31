import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../../../database/rls.js";
import { openProviderCredential } from "../../../provider-connections/provider-connections.vault.js";
import { keyForVersion, type VaultKeyProvider } from "../../../subscription-billing/vault/vault-keys.js";
import type { PrivateNfseBinding } from "./private-nfse.contract.js";
import { createPrivateNfseRuntime, type PrivateNfseRuntimeDependencies } from "./private-nfse.runtime.js";

type CredentialKind = "api_token" | "webhook_secret";
type ClosedReason = "private_nfse_disabled" | "private_nfse_credential_reference_invalid" | "private_nfse_credential_missing" | "private_nfse_vault_unavailable";
class PrivateNfseVaultError extends Error {
  constructor(readonly code: ClosedReason) {
    super("Private NFS-e credential unavailable.");
    this.name = "PrivateNfseVaultError";
  }
}

/** Internal only. The existing partial UNIQUE index guarantees one live row per scope. */
export async function readPrivateNfseCredential(
  tx: Prisma.TransactionClient,
  keys: VaultKeyProvider,
  selection: PrivateNfseBinding,
  kind: CredentialKind,
  enabled = false,
) {
  if (!enabled) throw new PrivateNfseVaultError("private_nfse_disabled");
  const match = /^secret:\/\/provider-connections\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(selection.credentialSecretRef);
  if (!match || !selection.tenantId || !["FOCUSNFE", "NFEIO", "PLUGNOTAS"].includes(selection.providerCode)
    || !["sandbox", "production"].includes(selection.environment) || !["api_token", "webhook_secret"].includes(kind)) {
    throw new PrivateNfseVaultError("private_nfse_credential_reference_invalid");
  }
  const tenantId = selection.tenantId;
  const connectionId = match[1].toLowerCase();
  try {
    const credential = await tx.providerConnectionCredential.findFirst({
      where: {
        tenant_id: tenantId,
        connection_id: connectionId,
        kind,
        revoked_at: null,
        connection: {
          tenant_id: tenantId,
          provider: selection.providerCode.toLowerCase(),
          environment: selection.environment,
          kind: "invoice",
        },
      },
      select: { id: true, ciphertext: true, iv: true, auth_tag: true, key_version: true },
    });
    if (!credential) throw new PrivateNfseVaultError("private_nfse_credential_missing");
    const key = keyForVersion(keys, credential.key_version);
    if (!key) throw new PrivateNfseVaultError("private_nfse_vault_unavailable");
    return openProviderCredential({
      ciphertext: Buffer.from(credential.ciphertext),
      iv: Buffer.from(credential.iv),
      authTag: Buffer.from(credential.auth_tag),
      keyVersion: credential.key_version,
    }, key, { tenantId, connectionId, kind, rowId: credential.id });
  } catch (error) {
    if (error instanceof PrivateNfseVaultError) throw error;
    // No database/decryption error, cause or credential may escape this boundary.
    throw new PrivateNfseVaultError("private_nfse_vault_unavailable");
  }
}

/** Composition bridge; no global client, no cache of plaintext and disabled by default. */
export function createVaultPrivateNfseRuntime(options: {
  readonly client: PrismaClient;
  readonly keys: VaultKeyProvider;
  readonly enabled?: boolean;
  readonly national: PrivateNfseRuntimeDependencies["national"];
  readonly transport: PrivateNfseRuntimeDependencies["transport"];
}) {
  const enabled = options.enabled === true;
  async function read(selection: PrivateNfseBinding, kind: CredentialKind) {
    if (!enabled) throw new PrivateNfseVaultError("private_nfse_disabled");
    try {
      return await withTenantRls(options.client, selection.tenantId,
        tx => readPrivateNfseCredential(tx, options.keys, selection, kind, enabled));
    } catch (error) {
      if (error instanceof PrivateNfseVaultError) throw error;
      throw new PrivateNfseVaultError("private_nfse_vault_unavailable");
    }
  }
  return createPrivateNfseRuntime({
    enabled, national: options.national, transport: options.transport,
    credentialsAvailable: async selection => { await read(selection, "api_token"); return true; },
    readSecret: async (selection, kind) => (await read(selection, kind)).reveal(),
  });
}

/** Preserve the supplied national port exactly while the private channel is disabled. */
export function composeVaultPrivateNfseIssuer(options: Parameters<typeof createVaultPrivateNfseRuntime>[0]) {
  return options.enabled === true ? createVaultPrivateNfseRuntime(options) : options.national;
}
