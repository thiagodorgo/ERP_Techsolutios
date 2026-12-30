const PROVIDER_CHANGE_AUDIT_KEYS = [
  "action", "changeRequestId", "operation", "kind", "environment", "connectionId", "yardIds", "credentialKind",
  "approvalBasis", "proposedBy", "decidedBy", "reason", "actorRoles", "confirmationRecipientUserIds",
  "confirmerId", "confirmerUserId", "designatedBasis", "revokedBasis",
  "confirmedVia", "confirmerDesignationId",
] as const;

/** Só as chaves da lista vão para a trilha. Segredo, marca do valor e resumo do pedido ficam sempre de fora. */
export function pickProviderConnectionAuditMetadata(raw: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(PROVIDER_CHANGE_AUDIT_KEYS.filter(key => raw[key] !== undefined && raw[key] !== null)
    .map(key => [key, raw[key]]));
}
