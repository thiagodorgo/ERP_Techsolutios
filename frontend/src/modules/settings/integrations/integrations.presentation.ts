import { ApiError } from "../../../services/api/client";
import type {
  ProviderChangeRequest,
  ProviderChangeStatus,
  ProviderConnection,
  ProviderConnectionInput,
  ProviderCredentialKind,
  ProviderEnvironment,
  ProviderKind,
} from "../provider-connections.types";

// B-PROVEDORES-POR-PATIO F5 — textos da tela de integrações de pagamento e de nota (nunca o nome técnico).

export const KIND_LABELS: Readonly<Record<ProviderKind, string>> = { payment: "Pagamento", invoice: "Nota fiscal" };
export const ENVIRONMENT_LABELS: Readonly<Record<ProviderEnvironment, string>> = { production: "Produção", sandbox: "Teste" };
export const CREDENTIAL_LABELS: Readonly<Record<ProviderCredentialKind, string>> = {
  api_token: "Chave da API",
  webhook_secret: "Segredo do aviso de pagamento",
};

export const PROVIDERS: readonly { readonly value: ProviderConnectionInput["provider"]; readonly label: string; readonly kind: ProviderKind }[] = [
  { value: "stripe", label: "Stripe", kind: "payment" },
  { value: "asaas", label: "Asaas", kind: "payment" },
  { value: "focusnfe", label: "Focus NFe", kind: "invoice" },
  { value: "nfeio", label: "NFE.io", kind: "invoice" },
  { value: "plugnotas", label: "PlugNotas", kind: "invoice" },
  { value: "webmaniabr", label: "Webmania", kind: "invoice" },
  { value: "notagateway", label: "NotaGateway", kind: "invoice" },
];

export const providerLabel = (value: string) => PROVIDERS.find((provider) => provider.value === value)?.label ?? "Outro provedor";

export const CONNECTION_STATUS: Readonly<Record<ProviderConnection["status"], { readonly label: string; readonly tone: "success" | "warning" | "default" }>> = {
  draft: { label: "Rascunho", tone: "warning" },
  active: { label: "Ativa", tone: "success" },
  retired: { label: "Aposentada", tone: "default" },
};

export const REQUEST_STATUS: Readonly<Record<ProviderChangeStatus, { readonly label: string; readonly tone: "success" | "warning" | "danger" | "default" }>> = {
  pending: { label: "Aguardando confirmação", tone: "warning" },
  applied: { label: "Aplicado", tone: "success" },
  cancelled: { label: "Cancelado", tone: "default" },
  expired: { label: "Vencido (24 h)", tone: "default" },
  stale: { label: "O alvo mudou", tone: "danger" },
};

export const OPERATION_LABELS: Readonly<Record<ProviderChangeRequest["operation"], string>> = {
  activate_connection: "Ativar conexão",
  set_default: "Marcar como padrão do grupo",
  rotate_credential: "Trocar a chave",
  assign_yards: "Atribuir a pátios",
  end_assignments: "Encerrar atribuição",
};

/** Mudança protegida: pagamento em produção pede a confirmação de um segundo usuário. */
export const needsSecondConfirmation = (kind: ProviderKind, environment: ProviderEnvironment) => kind === "payment" && environment === "production";

export function keyText(summary: ProviderConnection["apiToken"]): string {
  if (!summary.configured) return "Não gravada";
  const date = summary.updatedAt ? new Date(summary.updatedAt).toLocaleDateString("pt-BR") : null;
  return `•••• ${summary.last4 ?? ""}${date ? ` · gravada em ${date}` : ""}`;
}

const REASONS: Readonly<Record<string, string>> = {
  forbidden: "Seu acesso não permite esta ação.",
  invalid_credential: "A chave não tem o formato esperado para este provedor. Confira e grave de novo.",
  credential_environment_mismatch: "Essa chave é de outro ambiente (produção ou teste).",
  environment_unverifiable: "Não foi possível confirmar o ambiente dessa chave.",
  adapter_unavailable: "A integração com este provedor ainda não está disponível.",
  invalid_label: "O nome da conexão é inválido. Use até 80 caracteres e não cole chave no nome.",
  invalid_reason: "O motivo é inválido. Não cole chave no motivo.",
  invalid_transition: "A situação atual da conexão não permite esta ação.",
  connection_not_active: "A conexão precisa estar ativa.",
  connection_retired: "A conexão está aposentada.",
  webhook_key_confirmation_expired: "A geração da chave venceu ou foi substituída. Feche esta janela e gere outra chave.",
  default_conflict: "O padrão do grupo mudou. Atualize e tente de novo.",
  second_confirmation_required: "Pagamento em produção precisa de pedido com segunda confirmação.",
  same_actor: "Quem pediu não pode confirmar o próprio pedido.",
  confirmer_not_independent: "A confirmação precisa vir de outra pessoa, independente de quem pediu.",
  request_expired: "O pedido venceu. Faça um novo.",
  request_not_pending: "O pedido já foi decidido.",
  state_changed: "O alvo do pedido mudou desde que ele foi aberto. Faça um novo pedido.",
  hash_mismatch: "O alvo do pedido mudou desde que ele foi aberto. Atualize a lista.",
  yard_not_found: "Um dos pátios não foi encontrado.",
  yard_inactive: "Um dos pátios está inativo.",
  too_many_yards: "Escolha no máximo 200 pátios por vez.",
  vault_unavailable: "O cofre de chaves está indisponível. Tente mais tarde.",
};

export function actionError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.reason && REASONS[error.reason]) return REASONS[error.reason]!;
    if (error.status === 403) return REASONS.forbidden!;
    if (error.status === 409) return "Os dados mudaram enquanto a janela estava aberta. Atualize e tente de novo.";
  }
  return "Não foi possível concluir. Confira a conexão e tente de novo.";
}
