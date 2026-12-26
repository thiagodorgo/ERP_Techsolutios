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
