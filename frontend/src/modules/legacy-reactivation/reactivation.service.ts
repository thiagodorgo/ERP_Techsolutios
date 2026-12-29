import { isMockMode } from "../../config/env";
import { ApiError, apiData } from "../../services/api/client";

// M11-09 — contas do sistema antigo que estão bloqueadas e podem ser reativadas, uma a uma, pelo administrador da empresa.
// A organização sai SEMPRE da sessão; o servidor é a autoridade (permissão e papel) e devolve a ficha e a versão dela.

export type ReactivationContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

export type ReactivationItem = {
  readonly id: string;
  readonly legacy_profile_key: string | null;
  readonly last_activity_at: string | null;
  readonly reason: string | null;
  readonly name: string | null;
};

export type ReactivationList = { readonly items: readonly ReactivationItem[]; readonly next: string | null };

export type ReactivationSheet = {
  readonly reconciliationId: string;
  readonly status: string;
  readonly reason: string | null;
  readonly legacyProfile: string | null;
  readonly lastActivityAt: string | null;
  readonly mappingIssue: string | null;
  readonly legacyYard: string | number | null;
  readonly legacySector: string | number | null;
  readonly suggestedRoleKeys: readonly string[];
  readonly permissions: readonly string[];
  readonly withheldCapabilities: readonly string[];
  readonly yards: readonly { readonly id: string; readonly name: string }[];
  readonly version: string;
  readonly canApprove: boolean;
  readonly name: string;
  readonly approvedAt: string | null;
};

export type PermissionDecision = "approved" | "denied";

export type ApprovalInput = {
  readonly version: string;
  readonly reason: string;
  readonly yardIds: readonly string[];
  readonly permissions: readonly { readonly key: string; readonly decision: PermissionDecision }[];
};

export type InvitationStatus = "sent" | "disabled" | "failed" | "rate_limited" | "pending";

const BASE = "/legacy-import/user-reactivations";
const one = (id: string) => `${BASE}/${encodeURIComponent(id)}`;

export async function listReactivations(context: ReactivationContext, after?: string): Promise<ReactivationList> {
  if (isMockMode()) return { items: [], next: null };
  return apiData<ReactivationList>(after ? `${BASE}?after=${encodeURIComponent(after)}` : BASE, context);
}

export async function getReactivationSheet(context: ReactivationContext, id: string): Promise<ReactivationSheet> {
  return apiData<ReactivationSheet>(one(id), context);
}

export async function approveReactivation(
  context: ReactivationContext,
  id: string,
  input: ApprovalInput,
): Promise<{ readonly invitationStatus: InvitationStatus }> {
  return apiData(`${one(id)}/approve`, { ...context, method: "POST", retryOnUnauthorized: false, body: input });
}

export async function resendReactivationInvitation(
  context: ReactivationContext,
  id: string,
  requestId: string,
): Promise<{ readonly invitationStatus: InvitationStatus }> {
  return apiData(`${one(id)}/resend-invitation`, { ...context, method: "POST", retryOnUnauthorized: false, body: { requestId } });
}

const REFUSALS: Readonly<Record<string, string>> = {
  legacy_user_already_approved: "Esta conta já foi aprovada por outra pessoa. A lista foi atualizada.",
  legacy_user_not_reviewable: "Esta conta ainda não pode ser reativada: falta informação na ficha.",
  legacy_user_sheet_changed: "A ficha mudou enquanto você decidia. Confira de novo e refaça as escolhas.",
  legacy_user_permission_review_incomplete: "Decida cada permissão antes de aprovar.",
  legacy_user_permission_review_ineligible: "Com essas escolhas a conta não pode ser criada. Permita ao menos uma permissão do perfil.",
  legacy_user_yard_review_invalid: "Um dos pátios escolhidos não vale para esta conta.",
  legacy_user_permission_not_installed: "Uma permissão escolhida ainda não está instalada no sistema.",
  legacy_user_target_changed: "O usuário desta conta mudou. Confira a ficha de novo.",
  legacy_user_target_not_pristine: "Já existe um usuário com este e-mail. A conta antiga não foi ligada a ele.",
  legacy_user_invitation_not_pending: "Não há convite pendente para esta conta.",
  legacy_user_self_reactivation: "Você não pode reativar a própria conta.",
  legacy_user_company_admin_required: "Só o administrador da empresa reativa contas antigas.",
  legacy_user_not_found: "Esta conta não está mais disponível.",
  legacy_user_review_invalid_input: "Confira o motivo, os pátios e as permissões.",
};

export function reactivationRefusal(error: unknown): string {
  const known = error instanceof ApiError && error.reason ? REFUSALS[error.reason] : undefined;
  if (known) return known;
  if (error instanceof ApiError && error.status === 403) return "Você não tem permissão para esta ação.";
  return "Não foi possível concluir agora. Nada foi presumido: confira a ficha e tente de novo.";
}

export const INVITATION_LABELS: Readonly<Record<InvitationStatus, string>> = {
  sent: "Convite enviado por e-mail.",
  disabled: "Conta reativada, mas o envio de e-mail está desligado neste ambiente.",
  failed: "Conta reativada, mas o convite não saiu. Envie de novo.",
  rate_limited: "Conta reativada. O limite de envios foi atingido: espere e envie de novo.",
  pending: "Conta reativada. O convite ainda está em envio.",
};
