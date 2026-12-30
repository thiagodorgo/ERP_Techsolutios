import type {
  ProviderApprovalBasis, ProviderChangeOperation, ProviderChangeRequest, ProviderChangeTransaction,
} from "./provider-change-requests.repository.js";
import { readValidConfirmerDesignation, reachesProviderChange } from "./provider-authority.js";

type NoticeReader = Pick<ProviderChangeTransaction, "listConfirmationCandidates" | "readUserManagementReach" | "lockLiveConfirmerDesignation" | "isOrganizationInGroupToday">;
type NoticeWriter = Pick<ProviderChangeTransaction, "listActiveAdministratorIds" | "insertNotices">;
type AppliedRequest = ProviderChangeRequest & { readonly approvalBasis: ProviderApprovalBasis; readonly decidedBy: string };

const appliedText: Record<ProviderChangeOperation, string> = {
  activate_connection: "Uma conta de pagamento de produção foi ativada.",
  set_default: "A conta de pagamento padrão da organização foi trocada.",
  rotate_credential: "Uma chave da conta de pagamento de produção foi trocada.",
  assign_yards: "A conta de pagamento de um ou mais pátios foi trocada.",
  end_assignments: "Um ou mais pátios voltaram a usar a conta de pagamento padrão da organização.",
};

/**
 * Mesma seleção para entrega e disponibilidade: designação viva, gerir e alcance integral. O gestor conserva a via própria.
 */
export async function listQualifiedConfirmers(reader: NoticeReader, request: ProviderChangeRequest): Promise<string[]> {
  const requestedRecipientIds: string[] = [];
  for (const candidate of await reader.listConfirmationCandidates()) {
    if (candidate.userId === request.proposedBy) continue;
    const hasLiveDesignation = await readValidConfirmerDesignation(reader, candidate.userId) !== null;
    const reach = hasLiveDesignation ? await reader.readUserManagementReach(candidate.userId) : null;
    const canManage = reach !== null && reachesProviderChange(reach, request);
    const canReceive = hasLiveDesignation && canManage;
    if (canReceive) requestedRecipientIds.push(candidate.userId);
  }
  return [...new Set(requestedRecipientIds)].sort();
}

export function pickProviderChangeNoticeMetadata(request: ProviderChangeRequest): Record<string, unknown> {
  return {
    requestId: request.id,
    operation: request.operation,
    kind: request.kind,
    environment: request.environment,
    approvalBasis: request.approvalBasis, // notice metadata
  };
}

function noticesFor(request: ProviderChangeRequest, type: string, recipients: readonly string[], title: string, message: string) {
  return recipients.map(recipientUserId => ({
    recipientUserId, type, title, message, requestId: request.id,
    metadata: pickProviderChangeNoticeMetadata(request),
    idempotencyKey: `provider-change:${request.id}:${type}`,
  }));
}

/** Aviso do pedido pendente a quem pode confirmar. */
export async function writeProviderChangeRequestedNotices(
  tx: NoticeWriter, request: ProviderChangeRequest, recipientIds: readonly string[],
): Promise<number> {
  if (!recipientIds.length) return 0;
  return tx.insertNotices(noticesFor(request, "provider_change.requested", recipientIds,
    "Mudança na conta de pagamento aguarda confirmação",
    "Há um pedido de mudança na conta de pagamento de produção. Confira e confirme em até 24 horas."));
}

/** Aviso da mudança aplicada a todo administrador ativo da organização, menos quem decidiu. */
export async function writeProviderChangeNotices(tx: NoticeWriter, request: AppliedRequest): Promise<number> {
  const byGroupManager = request.approvalBasis === "group_manager";
  const recipients = (await tx.listActiveAdministratorIds()).filter(id => id !== request.decidedBy);
  if (!recipients.length) return 0;
  const type = byGroupManager ? "provider_change.applied_by_group_manager" : "provider_change.applied";
  return tx.insertNotices(noticesFor(request, type, recipients,
    byGroupManager ? "O gestor do grupo mudou a conta de pagamento" : "Mudança na conta de pagamento confirmada",
    appliedText[request.operation]));
}
