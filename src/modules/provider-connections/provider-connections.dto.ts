import type { ProviderChangeRequest } from "./provider-change-requests.repository.js";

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

export type ConfirmationAvailability = "no_confirmer" | "ready";

/**
 * O pedido como a API o mostra. Lista fechada: valor da credencial, marca do valor, estado esperado, resumo do pedido,
 * ação do cliente e organização nunca saem.
 */
export function providerChangeRequestView(request: ProviderChangeRequest, availability: ConfirmationAvailability | null) {
  return {
    id: request.id,
    operation: request.operation,
    kind: request.kind,
    environment: request.environment,
    connectionId: request.connectionId,
    yardIds: [...request.yardIds],
    credentialKind: request.credentialKind,
    reason: request.reason,
    status: request.status,
    approvalBasis: request.approvalBasis,
    proposedBy: request.proposedBy,
    proposedAt: request.proposedAt,
    expiresAt: request.expiresAt,
    decidedBy: request.decidedBy,
    decidedAt: request.decidedAt,
    decisionReason: request.decisionReason,
    stateHash: request.stateHash, // change request dto
    ...(availability === null ? {} : {
      confirmationAvailability: availability,
    }),
  };
}

/** Resposta curta de quem cria: o hash volta porque quem confirma o devolve. */
export function providerChangeReceipt({ id, status, expiresAt, stateHash }: ProviderChangeRequest) {
  return { id, status, expiresAt, stateHash };
}
