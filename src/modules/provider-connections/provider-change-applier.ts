import type { ProviderChangeRequest, ProviderChangeWrites } from "./provider-change-requests.repository.js";
import type { ProviderChangeTrail } from "./provider-connection-writes.js";
import type { VaultSecret } from "../subscription-billing/vault/vault-secret.js";

/** Pedido já decidido: a trilha de cada ato leva quem pediu, quem aprovou e com qual base. */
export interface DecidedProviderChange {
  readonly request: ProviderChangeRequest;
  readonly decidedBy: string;
  readonly approvalBasis: ProviderChangeTrail["approvalBasis"];
  readonly confirmedVia: "group_manager" | "designated";
  readonly confirmerDesignationId: string | null;
  /** Só na troca de credencial: o valor aberto do pedido, que será cifrado de novo para a credencial. */
  readonly pendingValue: VaultSecret | null;
}

/** O único lugar que aplica mudança protegida. Roda dentro da transação que encerra o pedido. */
export async function applyProviderChange(tx: ProviderChangeWrites, change: DecidedProviderChange): Promise<void> {
  const { request, decidedBy, approvalBasis, pendingValue } = change;
  const trail: ProviderChangeTrail = { changeRequestId: request.id, proposedBy: request.proposedBy, decidedBy, approvalBasis,
    confirmedVia: change.confirmedVia, confirmerDesignationId: change.confirmerDesignationId };
  switch (request.operation) {
    case "activate_connection":
      return tx.activate(request.connectionId!, trail);
    case "set_default":
      return tx.setDefault(request.connectionId!, trail);
    case "rotate_credential":
      return tx.replaceCredential(request.connectionId!, request.credentialKind!, pendingValue!, trail);
    case "assign_yards":
      return tx.assignYards(request.connectionId!, request.yardIds, request.reason, trail);
    case "end_assignments":
      return tx.endAssignments(request.yardIds, request.reason, trail);
  }
}
