import { createHmac, hkdfSync } from "node:crypto";

import { openSecret, sealSecret, type SealedSecret, type VaultKey } from "../subscription-billing/vault/vault.crypto.js";

export type ProviderCredentialScope = {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly kind: string;
  readonly rowId: string;
};

export type SealedProviderCredential = SealedSecret & { readonly last4: string | null };

function aad({ tenantId, connectionId, kind, rowId }: ProviderCredentialScope): string {
  return `pconn:${tenantId}:${connectionId}:${kind}:${rowId}`;
}

export function sealProviderCredential(plaintext: string, key: VaultKey, scope: ProviderCredentialScope): SealedProviderCredential {
  if (plaintext.length < 16) {
    const error = new Error("Invalid credential.");
    Object.assign(error, { code: "invalid_credential" });
    throw error;
  }
  return {
    ...sealSecret(plaintext, key, aad(scope)),
    last4: plaintext.length >= 24 ? plaintext.slice(-4) : null,
  };
}

export function openProviderCredential(sealed: SealedSecret, key: VaultKey, scope: ProviderCredentialScope) {
  return openSecret(sealed, key, aad(scope));
}

export type PendingProviderValueScope = {
  readonly tenantId: string;
  readonly requestId: string;
  readonly connectionId: string;
  readonly credentialKind: "api_token" | "webhook_secret";
};

function pendingAad(scope: PendingProviderValueScope): string {
  return `pchg:${scope.tenantId}:${scope.requestId}:${scope.connectionId}:${scope.credentialKind}`;
}

export function sealPendingProviderValue(plaintext: string, key: VaultKey, scope: PendingProviderValueScope): SealedSecret {
  return sealSecret(plaintext, key, pendingAad(scope));
}

export function openPendingProviderValue(sealed: SealedSecret, key: VaultKey, scope: PendingProviderValueScope) {
  return openSecret(sealed, key, pendingAad(scope));
}

export type PendingValueBinding = {
  readonly tenantId: string;
  readonly proposedBy: string;
  readonly clientActionId: string;
  readonly connectionId: string;
  readonly credentialKind: "api_token" | "webhook_secret";
};

export function pendingValueMac(key: VaultKey, binding: PendingValueBinding, plaintext: string): Buffer {
  const macKey = Buffer.from(hkdfSync("sha256", key.key, "", "erp-provider-change-value-mac-v1", 32)); // pendingValueMac
  const frame = JSON.stringify([binding.tenantId, binding.proposedBy, binding.clientActionId, binding.connectionId, binding.credentialKind, plaintext]);
  return createHmac("sha256", macKey).update(frame, "utf8").digest(); // pendingValueMac
}
