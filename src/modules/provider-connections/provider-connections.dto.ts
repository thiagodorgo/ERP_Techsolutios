export interface CredentialViewSource {
  readonly last4: string | null;
  readonly createdAt: Date;
}

export function credentialView(credential: CredentialViewSource | null) {
  return {
    configured: credential !== null,
    last4: credential?.last4 ?? null,
    updatedAt: credential?.createdAt ?? null,
  };
}
