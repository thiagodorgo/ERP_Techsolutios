import type { FiscalDocument, FiscalDocumentStatus, FiscalRecipientRole } from "./fiscal-documents.types";

// B-NFSE-TELA — rótulos, tons, formato de dinheiro, mensagens de recusa e os PREDICADOS de permissão da tela (CA-03).
// Tudo puro (sem React): o teste do bloco chama estas funções direto, e as 3 aparências usam as mesmas.

/** Situação mostrada: as do servidor, mais "Parada na prefeitura" (o `isStuck` do SERVIDOR) e as duas da ficha sem nota. */
export type FiscalSituation = FiscalDocumentStatus | "STUCK" | "TO_ISSUE" | "NONE" | "WAITING";

export const FISCAL_SITUATION: Readonly<Record<FiscalSituation, { readonly label: string; readonly bg: string; readonly fg: string }>> = {
  TO_ISSUE: { label: "A emitir", bg: "color-mix(in srgb, var(--color-status-warning) 12%, var(--surface-panel))", fg: "var(--color-status-warning)" },
  DRAFT: { label: "Na fila de envio", bg: "color-mix(in srgb, var(--color-status-info) 12%, var(--surface-panel))", fg: "var(--color-status-info)" },
  PROCESSING: { label: "Em processamento", bg: "color-mix(in srgb, var(--color-status-info) 12%, var(--surface-panel))", fg: "var(--color-status-info)" },
  STUCK: { label: "Parada na prefeitura", bg: "color-mix(in srgb, var(--color-status-service) 12%, var(--surface-panel))", fg: "var(--color-status-service)" },
  UNKNOWN: { label: "Sem confirmação", bg: "var(--color-neutral-50)", fg: "var(--color-neutral-700)" },
  CONFIRMED: { label: "Emitida", bg: "color-mix(in srgb, var(--color-status-success) 12%, var(--surface-panel))", fg: "var(--color-status-success)" },
  REJECTED: { label: "Rejeitada", bg: "color-mix(in srgb, var(--color-status-danger) 12%, var(--surface-panel))", fg: "var(--color-status-danger)" },
  CANCELLING: { label: "Em cancelamento", bg: "var(--color-neutral-50)", fg: "var(--color-neutral-700)" },
  CANCELLED: { label: "Cancelada", bg: "var(--color-neutral-50)", fg: "var(--color-status-audit)" },
  NONE: { label: "Não gera nota", bg: "var(--color-neutral-50)", fg: "var(--color-status-draft)" },
  WAITING: { label: "Aguarda a liberação", bg: "var(--surface-panel-muted)", fg: "var(--color-status-draft)" },
};

/** A situação de uma nota: "Parada na prefeitura" só quando o SERVIDOR marcou (`isStuck`), nunca pelo relógio daqui. */
export function situationOf(document: Pick<FiscalDocument, "status" | "isStuck">): FiscalSituation {
  return document.status === "PROCESSING" && document.isStuck ? "STUCK" : document.status;
}

export const RECIPIENT_LABEL: Readonly<Record<FiscalRecipientRole, string>> = { OWNER: "Proprietário", ATTORNEY: "Procurador", DRIVER: "Condutor" };

/**
 * Dinheiro do servidor (string decimal canônica, "1234.50") em reais, SEM passar por `Number`: o texto é recortado e
 * agrupado. Valor fora do formato vira "—" (nunca um número inventado).
 */
export function formatBrl(value: string | null | undefined): string {
  if (typeof value !== "string" || !/^-?\d+\.\d{2}$/.test(value)) return "—";
  const negative = value.startsWith("-");
  const [integer, cents] = (negative ? value.slice(1) : value).split(".");
  const grouped = integer!.replace(/^0+(?=\d)/, "").replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${negative ? "−" : ""}R$ ${grouped},${cents}`;
}

/** Sinal de um decimal canônico, sem `Number`: > 0. */
export function isPositiveAmount(value: string): boolean {
  return /^\d+\.\d{2}$/.test(value) && /[1-9]/.test(value);
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(date);
}

export type PermissionSet = { readonly has: (permission: string) => boolean };

export const FISCAL_READ_PERMISSION = "fiscal_documents:read";
export const FISCAL_ISSUE_PERMISSION = "fiscal_documents:issue";
export const FISCAL_ISSUE_SCREEN_PERMISSION = "screen:patios:processo:nfse";

/** Ver a tela, o painel e a lista: a MESMA permissão da rota do servidor (`GET /fiscal/documents`). */
export function canReadFiscalDocuments(perms: PermissionSet): boolean {
  return perms.has(FISCAL_READ_PERMISSION);
}

/** Emitir: as DUAS chaves que a rota `POST …/nfse` exige (ação E tela). Sem uma delas, o botão não aparece. */
export function canIssueNfse(perms: PermissionSet): boolean {
  return perms.has(FISCAL_ISSUE_PERMISSION) && perms.has(FISCAL_ISSUE_SCREEN_PERMISSION);
}

const ISSUE_REFUSALS: Readonly<Record<string, string>> = {
  process_not_released: "A nota só sai depois que a liberação for concluída.",
  charge_not_settled: "Este serviço ainda não foi quitado na guia de débitos.",
  non_positive_amount: "Valor zero ou negativo não gera nota.",
  cte_document_not_supported: "Este serviço sai em conhecimento de transporte, não em nota de serviço.",
  yard_required: "O processo não tem pátio; a nota precisa da cidade da prestação.",
  yard_municipality_required: "O pátio não tem o código da cidade cadastrado. Peça ao administrador para completar o cadastro do pátio.",
  recipient_missing: "Não há pessoa cadastrada neste papel no processo. Escolha outro ou complete o cadastro.",
  recipient_fields_missing: "O cadastro de quem recebe a nota está incompleto (documento, endereço, CEP ou cidade). Complete o cadastro e tente de novo.",
  foreign_recipient_fiscal_review: "Quem recebe mora fora do país: a nota vai para a revisão fiscal antes de sair.",
  service_classification_pending: "Falta a classificação fiscal do serviço. Peça ao responsável fiscal para aprová-la.",
  approved_rule_required: "Falta a regra fiscal aprovada para este pátio.",
  effective_rule_required: "Não há regra fiscal vigente para este pátio na data de hoje.",
  issuer_setting_not_active: "A emissão de notas ainda não está ligada para esta organização.",
  issuer_setting_required: "A emissão de notas ainda não está configurada para esta organização.",
  ambiguous_service_classification: "Há mais de uma classificação fiscal vigente. Peça ao responsável fiscal para corrigir.",
  ambiguous_tax_rule: "Há mais de uma regra fiscal vigente para o pátio. Peça ao responsável fiscal para corrigir.",
  ambiguous_issuer_setting: "Há mais de uma configuração de emissão vigente. Peça ao responsável fiscal para corrigir.",
  document_exists: "Este serviço já tem nota. A lista foi atualizada.",
  idempotency_conflict: "Este pedido já foi usado com outros dados. Feche e emita de novo.",
  yard_scope_forbidden: "O seu perfil não atende o pátio deste processo.",
  nfse_dispatch_closed: "O envio de notas à prefeitura está desligado no momento. A nota não foi criada.",
  issuer_closed: "O envio de notas à prefeitura está desligado no momento. A nota não foi criada.",
  issuer_unavailable: "A prefeitura não respondeu agora. Tente de novo em instantes.",
};

/** A frase da recusa do servidor. Nunca diz "emitida" quando o servidor recusou (CA-06). */
export function issueRefusalMessage(error: unknown): string {
  const reason = (error as { reason?: unknown } | null)?.reason;
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof reason === "string" && ISSUE_REFUSALS[reason]) return ISSUE_REFUSALS[reason]!;
  if (status === 403) return "O seu perfil não pode emitir esta nota.";
  if (status === 404) return "O processo ou o serviço não foi encontrado.";
  return "A nota não foi enviada. Tente de novo em instantes.";
}

/** A recusa que muda a lista (a nota já existe): fecha a emissão e relê. */
export function isIssueConflict(error: unknown): boolean {
  const reason = (error as { reason?: unknown } | null)?.reason;
  return reason === "document_exists";
}

/** Chave de idempotência nova para um pedido de emissão (reusada nas novas tentativas do MESMO pedido). */
export function newClientActionId(): string {
  const random = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `nfse-web-${random}`;
}
