import { permissionLabel } from "../users/pages/AccessProfilesPage";
import { userRoleLabel } from "../users/users.adapter";
import { apiRequest, ApiError } from "../../services/api/client";
import type { LegacyArchiveApiContext } from "./legacy-archive.types";

// M11-09b — reativação de conta antiga. Molde de `legacy-user-reactivation.routes.ts` / `.repository.ts`: a fila devolve
// só perfil, última atividade e motivo (sem nome); a ficha devolve o nome, as permissões a decidir, os pátios possíveis,
// as retenções e a data da aprovação. Só o administrador da empresa lê e aprova.
export type ReactivationQueueItem = {
  readonly id: string;
  readonly legacyProfile: string | null;
  readonly lastActivityAt: string | null;
  readonly reason: string | null;
};

export type ReactivationSheet = {
  readonly reconciliationId: string;
  readonly name: string;
  readonly reason: string | null;
  readonly mappingIssue: string | null;
  readonly lastActivityAt: string | null;
  readonly suggestedRoleKeys: readonly string[];
  readonly permissions: readonly string[];
  readonly withheldCapabilities: readonly string[];
  readonly yards: readonly { readonly id: string; readonly name: string }[];
  readonly version: string;
  readonly canApprove: boolean;
  readonly approvedAt: string | null;
};

export type InvitationStatus = "sent" | "disabled" | "failed" | "rate_limited" | "pending";

const text = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);
const strings = (value: unknown): readonly string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

function body(response: unknown): Record<string, unknown> {
  const data = (response as { data?: unknown } | null)?.data;
  if (!data || typeof data !== "object") throw new Error("Resposta inesperada da reativação.");
  return data as Record<string, unknown>;
}

const PATH = "/legacy-import/user-reactivations";

export async function listReactivations(context: LegacyArchiveApiContext, after?: string): Promise<{ items: ReactivationQueueItem[]; next: string | null }> {
  const data = body(await apiRequest<unknown>(`${PATH}${after ? `?after=${encodeURIComponent(after)}` : ""}`, context));
  if (!Array.isArray(data.items)) throw new Error("Resposta inesperada da fila de reativação.");
  return {
    items: data.items.map((entry) => {
      const item = entry as Record<string, unknown>;
      if (typeof item.id !== "string") throw new Error("Resposta inesperada da fila de reativação.");
      return { id: item.id, legacyProfile: text(item.legacy_profile_key), lastActivityAt: text(item.last_activity_at), reason: text(item.reason) };
    }),
    next: text(data.next),
  };
}

export async function readReactivation(context: LegacyArchiveApiContext, id: string): Promise<ReactivationSheet> {
  const data = body(await apiRequest<unknown>(`${PATH}/${encodeURIComponent(id)}`, context));
  if (typeof data.name !== "string" || typeof data.version !== "string" || !Array.isArray(data.yards)) throw new Error("Resposta inesperada da ficha.");
  return {
    reconciliationId: id, name: data.name, version: data.version, reason: text(data.reason), mappingIssue: text(data.mappingIssue),
    lastActivityAt: text(data.lastActivityAt), suggestedRoleKeys: strings(data.suggestedRoleKeys), permissions: strings(data.permissions),
    withheldCapabilities: strings(data.withheldCapabilities), canApprove: data.canApprove === true, approvedAt: text(data.approvedAt),
    yards: data.yards.map((yard) => ({ id: String((yard as Record<string, unknown>).id), name: String((yard as Record<string, unknown>).name) })),
  };
}

export async function approveReactivation(context: LegacyArchiveApiContext, id: string, input: {
  readonly version: string; readonly reason: string; readonly yardIds: readonly string[];
  readonly permissions: readonly { readonly key: string; readonly decision: "approved" | "denied" }[];
}): Promise<InvitationStatus> {
  const data = body(await apiRequest<unknown>(`${PATH}/${encodeURIComponent(id)}/approve`, { ...context, method: "POST", body: input }));
  return (text(data.invitationStatus) ?? "pending") as InvitationStatus;
}

export async function resendReactivationInvitation(context: LegacyArchiveApiContext, id: string): Promise<InvitationStatus> {
  const data = body(await apiRequest<unknown>(`${PATH}/${encodeURIComponent(id)}/resend-invitation`, { ...context, method: "POST", body: { requestId: crypto.randomUUID() } }));
  return (text(data.invitationStatus) ?? "pending") as InvitationStatus;
}

const REASONS: Readonly<Record<string, string>> = {
  legacy_user_status_unrecognized: "Situação antiga não reconhecida",
  email_conflicts_with_current_user: "E-mail já usado por outra pessoa",
  permission_mapping_unresolved: "Perfil antigo sem permissão equivalente",
};
const ISSUES: Readonly<Record<string, string>> = {
  map_missing: "O mapa de permissões ainda não foi enviado",
  map_not_validated: "O mapa de permissões ainda não foi validado",
  legacy_profile_missing: "A conta antiga não tem perfil",
  legacy_profile_unmapped: "O perfil antigo não está no mapa",
  authority_portal_only: "O perfil antigo só dava acesso ao portal da autoridade",
};
const WITHHELD: Readonly<Record<string, string>> = {
  F10: "Consulta de documentos fiscais retida",
  F11: "Uma função do sistema antigo segue retida",
};

export const reactivationReasonLabel = (reason: string | null): string => (reason && REASONS[reason]) || "Aguardando revisão";
export const reactivationIssueLabel = (issue: string | null): string => (issue ? ISSUES[issue] ?? "O perfil antigo precisa de revisão" : "Sem pendência no perfil antigo");
export const withheldLabel = (code: string): string => WITHHELD[code] ?? "Capacidade do sistema antigo retida";
export const roleNames = (keys: readonly string[]): string => keys.map((key) => userRoleLabel(key)).join(", ") || "Sem perfil sugerido";

/** Nome da ação em português. Telas usam o nome que o servidor dá no catálogo; o resto, o do cadastro de perfis. */
export function decisionLabel(key: string, screenNames: ReadonlyMap<string, string>): string {
  const screen = screenNames.get(key);
  if (screen) return `Abrir a tela ${screen}`;
  return permissionLabel(key) ?? EXTRA_LABELS[key] ?? "Ação sem nome cadastrado";
}

const EXTRA_LABELS: Readonly<Record<string, string>> = {
  "faq:read": "Ver perguntas frequentes", "faq:manage": "Cuidar das perguntas frequentes",
  "help_articles:read": "Ver artigos de ajuda", "help_articles:manage": "Cuidar dos artigos de ajuda",
  "impound:read_dashboard": "Ver o painel dos pátios", "impound:allocate": "Alocar veículo em vaga",
  "impound:photos_upload_repairs": "Enviar fotos de reparo", "impound:photos_upload_documents": "Enviar fotos de documentos",
  "impound:yard_checklist_create": "Criar vistoria de pátio", "impound:read_other_destinations": "Ver outras destinações",
  "impound:read_judicial_removals": "Ver retiradas judiciais", "impound:read_notifications": "Ver notificações dos processos",
  "reports:yard_in_out": "Relatório de entradas e saídas", "reports:yard_removals": "Relatório de remoções e guarda",
  "reports:billing": "Relatório de faturamento", "reports:billing_monthly": "Relatório mensal de faturamento",
  "reports:services_by_vehicle": "Relatório de serviços por veículo", "reports:statistics": "Relatório de estatísticas",
  "reports:yard_stock": "Relatório de estoque do pátio", "reports:receipts": "Relatório de recebimentos",
  "branches:read": "Ver filiais", "branches:create": "Cadastrar filiais", "branches:update": "Alterar filiais",
  "operator_profiles:read": "Ver prestadores", "operator_profiles:create": "Cadastrar prestadores", "operator_profiles:update": "Alterar prestadores",
  "price_tables:read": "Ver tabelas de preço", "price_tables:create": "Cadastrar tabelas de preço", "price_tables:update": "Alterar tabelas de preço",
  "suppliers:read": "Ver fornecedores", "suppliers:create": "Cadastrar fornecedores", "suppliers:update": "Alterar fornecedores",
  "teams:read": "Ver equipes", "teams:create": "Cadastrar equipes", "teams:update": "Alterar equipes",
  "vehicles:read": "Ver veículos", "vehicles:create": "Cadastrar veículos", "vehicles:update": "Alterar veículos",
  "tariffs:create": "Cadastrar tarifas", "tariffs:update": "Alterar tarifas",
  "auction:manage": "Cuidar do leilão", "auction:record_result": "Registrar resultado do leilão", "auction:record_return": "Lançar e conferir o retorno do leilão", "auction:pickup": "Entregar arrematado",
  "auction:appraise": "Avaliar para leilão", "auction:reclaim": "Tratar reclamação de leilão", "auction:send_lot": "Enviar lote ao leilão",
  "auction:integration_manage": "Cuidar da integração de leilão",
  "charging:entry_items": "Lançar itens de entrada", "charging:cash_out": "Retirar do caixa", "charging:create": "Criar cobranças",
  "charging:project": "Simular cobranças", "charging:cash_out_approve": "Aprovar retirada do caixa",
  "impound_payments:read": "Ver pagamentos on-line", "impound_payments:cancel": "Cancelar pagamento on-line", "impound_payments:requery": "Consultar pagamento on-line",
  "financial_accounts:read": "Ver contas", "financial_accounts:create": "Criar contas", "financial_accounts:update": "Alterar contas",
  "financial_titles:delete": "Apagar títulos", "financial_entries:create": "Lançar no extrato", "financial_entries:update": "Alterar lançamentos",
  "financial_entries:reverse": "Estornar lançamentos",
  "cost_centers:read": "Ver centros de custo", "cost_centers:create": "Criar centros de custo", "cost_centers:update": "Alterar centros de custo",
  "financial_categories:read": "Ver categorias financeiras", "financial_categories:create": "Criar categorias financeiras", "financial_categories:update": "Alterar categorias financeiras",
  "late_entry:grant": "Liberar lançamento fora do prazo", "legacy_archive:read_financial": "Ver financeiro do acervo antigo",
  "fiscal_documents:refresh": "Atualizar documentos fiscais", "fiscal_documents:archive_rejected": "Arquivar nota rejeitada",
};

export function reactivationRefusal(error: unknown): string {
  if (!(error instanceof ApiError)) return "Não foi possível salvar. Consulte a ficha antes de tentar outra vez.";
  if (error.reason === "legacy_user_sheet_changed") return "A ficha mudou enquanto você decidia. Confira de novo e aprove.";
  if (error.reason === "legacy_user_already_approved") return "Esta conta já foi aprovada.";
  if (error.reason === "legacy_user_not_reviewable") return "Esta conta ainda não pode ser aprovada: falta completar o perfil, o e-mail ou o pátio.";
  if (error.reason === "legacy_user_permission_review_ineligible") return "Aprove pelo menos uma permissão que o perfil desta conta possa dar.";
  if (error.reason === "legacy_user_yard_review_invalid") return "Escolha só pátios que aparecem na ficha.";
  if (error.reason === "legacy_user_self_reactivation") return "Você não pode reativar a própria conta.";
  if (error.reason === "legacy_user_target_not_pristine" || error.reason === "legacy_user_target_changed") return "O usuário desta conta já existe e precisa ser conferido com o suporte.";
  if (error.status === 403) return "Só o administrador da empresa aprova a reativação.";
  return "Não foi possível salvar. Consulte a ficha antes de tentar outra vez.";
}

export function invitationText(status: InvitationStatus): string {
  if (status === "sent") return "Convite enviado.";
  if (status === "disabled") return "Conta aprovada. O envio de convite está desligado neste ambiente.";
  if (status === "rate_limited") return "Conta aprovada. O convite foi enviado há pouco; tente reenviar mais tarde.";
  if (status === "failed") return "Conta aprovada, mas o convite não saiu. Reenvie.";
  return "Conta aprovada. O convite está em envio.";
}
