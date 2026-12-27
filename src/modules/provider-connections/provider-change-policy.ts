/** Ativar e escolher o padrão de pagamento em produção exigem segunda confirmação. */
export function isProtectedLifecycleChange(change: {
  readonly kind: string;
  readonly environment: string;
  readonly operation: "activate" | "default" | "retire";
}): boolean {
  return change.kind === "payment" && change.environment === "production"
    && (change.operation === "activate" || change.operation === "default");
}

export interface CredentialChange {
  readonly kind: string;
  readonly environment: string;
  readonly status: string;
  readonly credentialConfigured: boolean;
}

/** A troca de uma credencial em produção ativa depende de confirmação independente. */
export function isProtectedCredentialChange(change: CredentialChange): boolean {
  return change.kind === "payment" && change.environment === "production" && change.status === "active";
}
