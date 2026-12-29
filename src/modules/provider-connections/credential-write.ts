import { randomUUID } from "node:crypto";
import type { VaultKey } from "../subscription-billing/vault/vault.crypto.js";
import type { ProviderConnection } from "./provider-connections.repository.js";
import { matchesEnvironmentPattern, providerCatalog } from "./provider-connections.catalog.js";
import { sealProviderCredential } from "./provider-connections.vault.js";
import { isProtectedCredentialChange } from "./provider-change-policy.js";

export function rejectWrite(code: string, status = 422): never {
  throw Object.assign(new Error(code), { code, status });
}

export function prepareCredential(connection: ProviderConnection, input: { kind: unknown; value: unknown },
  credentialConfigured: boolean, key: VaultKey | null) {
  if (connection.status === "retired") rejectWrite("connection_retired");
  if (isProtectedCredentialChange({ ...connection, credentialConfigured })) rejectWrite("second_confirmation_required", 422);
  if (Object.keys(input).some(key => key !== "kind" && key !== "value")) rejectWrite("invalid_credential");
  const { kind, value } = input;
  const provider = connection.provider as keyof typeof providerCatalog;
  if ((kind !== "api_token" && kind !== "webhook_secret") || !providerCatalog[provider].credentialKinds.includes(kind)
      || typeof value !== "string" || value.trim().length < 16 || value.length > 4096
      || (kind === "api_token" && !matchesEnvironmentPattern(provider, connection.environment, value))) {
    rejectWrite("invalid_credential");
  }
  if (!key) rejectWrite("vault_unavailable", 503);
  return sealCredentialRow(connection, kind, value, key);
}

/** Cifra o valor para uma linha nova de credencial da conexão. */
export function sealCredentialRow(connection: Pick<ProviderConnection, "tenantId" | "id">,
  kind: "api_token" | "webhook_secret", value: string, key: VaultKey) {
  const rowId = randomUUID();
  const sealed = sealProviderCredential(value, key, {
    tenantId: connection.tenantId, connectionId: connection.id, kind, rowId,
  });
  return { rowId, kind, ...sealed };
}

export type PreparedCredential = ReturnType<typeof sealCredentialRow>;
