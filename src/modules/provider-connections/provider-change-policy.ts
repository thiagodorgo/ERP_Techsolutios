export interface CredentialChange {
  readonly kind: string;
  readonly environment: string;
  readonly status: string;
  readonly credentialConfigured: boolean;
}

/** A troca de uma credencial em produção ativa depende de confirmação independente. */
export function isProtectedCredentialChange(change: CredentialChange): boolean {
  return change.kind === "payment" && change.environment === "production" && change.status === "active" && change.credentialConfigured;
}
