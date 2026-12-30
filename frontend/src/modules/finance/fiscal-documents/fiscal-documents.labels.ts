import type { FiscalDocument, FiscalDocumentsPage, FiscalDocumentStatus, FiscalRecipientRole } from "./fiscal-documents.types";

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

/**
 * As situações que a lista separa. O servidor conta "na fila" e "sem confirmação" dentro de "Em processamento": um bloco
 * próprio para elas mostraria sempre zero.
 */
export const LISTED_STATUSES = ["PROCESSING", "CONFIRMED", "REJECTED", "CANCELLING", "CANCELLED"] as const satisfies readonly FiscalDocumentStatus[];

export const LISTED_STATUS_HELP: Readonly<Record<(typeof LISTED_STATUSES)[number], string>> = {
  PROCESSING: "A prefeitura ainda processa a nota",
  CONFIRMED: "A prefeitura confirmou a emissão",
  REJECTED: "A prefeitura recusou a nota. Confira o motivo na ficha",
  CANCELLING: "O cancelamento está em curso",
  CANCELLED: "A prefeitura confirmou o cancelamento",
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

/** Centavos do servidor em reais. */
export function formatCents(value: number | null | undefined): string {
  if (!Number.isSafeInteger(value)) return "—";
  const digits = String(Math.abs(value!)).padStart(3, "0");
  return formatBrl(`${value! < 0 ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}`);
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

/** Só o dia, no fuso de São Paulo. */
export function formatDay(iso: string | null | undefined): string {
  return formatDateTime(iso).split(",")[0]!;
}

export type PermissionSet = { readonly has: (permission: string) => boolean };

export const FISCAL_READ_PERMISSION = "fiscal_documents:read";
export const FISCAL_DOCUMENTS_SCREEN_PERMISSION = "screen:finance.fiscalDocuments";
export const FISCAL_ISSUE_PERMISSION = "fiscal_documents:issue";
export const FISCAL_ISSUE_SCREEN_PERMISSION = "screen:patios:processo:nfse";

/** Permissão de operação para as leituras fiscais, inclusive as do processo. */
export function canReadFiscalDocuments(perms: PermissionSet): boolean {
  return perms.has(FISCAL_READ_PERMISSION);
}

/** Listar documentos exige a operação e a tela, conforme GET /fiscal/documents. */
export function canListFiscalDocuments(perms: PermissionSet): boolean {
  return canReadFiscalDocuments(perms) && perms.has(FISCAL_DOCUMENTS_SCREEN_PERMISSION);
}

/** Imprimir e exportar a lista: as chaves que a rota do relatório exige além da leitura. */
export function canExportFiscalReport(perms: PermissionSet): boolean {
  return ["reports:read", "reports:money:read", "reports:export"].every((key) => perms.has(key));
}

/** Emitir: as DUAS chaves que a rota `POST …/nfse` exige (ação E tela). Sem uma delas, o botão não aparece. */
export function canIssueNfse(perms: PermissionSet): boolean {
  return perms.has(FISCAL_ISSUE_PERMISSION) && perms.has(FISCAL_ISSUE_SCREEN_PERMISSION);
}

/** F19 — a frase da cobrança sem serviço fiscal, igual na prévia, no pedido e no painel. */
export const FISCAL_SERVICE_PENDING = "Escolha o serviço fiscal desta cobrança antes de emitir.";
/** A prévia não respondeu: nenhum pedido novo saiu. */
export const ISSUE_NOT_CHECKED = "Não deu para conferir este serviço antes de emitir. Nenhum pedido novo saiu; tente de novo.";
export const ISSUE_PREVIOUS_UNCONFIRMED = "Um pedido anterior deste serviço ainda não foi confirmado, por isso nenhum pedido novo saiu. Tente de novo em instantes.";
export const ISSUE_YARD_CHANGED = "O pátio deste processo mudou durante a conferência, e nenhum pedido saiu. Confira e emita de novo.";

const ISSUE_REFUSALS: Readonly<Record<string, string>> = {
  process_not_released: "A nota só sai depois que a liberação for concluída.",
  charge_not_settled: "Este serviço ainda não foi quitado na guia de débitos.",
  non_positive_amount: "Valor zero ou negativo não gera nota.",
  cte_document_not_supported: "Este serviço sai em conhecimento de transporte, não em nota de serviço.",
  cte_route_confirmation_required: "Confirme o trajeto do transporte antes de emitir.",
  cte_route_confirmation_mismatch: "O trajeto confirmado mudou. Confira a versão atual antes de emitir.",
  cte_route_municipality_invalid: "Confira a cidade, a UF e o código IBGE da origem e do destino do transporte.",
  yard_required: "O processo não tem pátio; a nota precisa da cidade da prestação.",
  yard_municipality_required: "O pátio não tem o código da cidade cadastrado. Peça ao administrador para completar o cadastro do pátio.",
  recipient_missing: "Não há pessoa cadastrada neste papel no processo. Escolha outro ou complete o cadastro.",
  recipient_fields_missing: "O cadastro de quem recebe a nota está incompleto (documento, endereço, CEP ou cidade). Complete o cadastro e tente de novo.",
  foreign_recipient_fiscal_review: "Quem recebe mora fora do país: a nota vai para a revisão fiscal antes de sair.",
  fiscal_charge_service_required: FISCAL_SERVICE_PENDING,
  service_classification_pending: "Falta a classificação fiscal do serviço. Peça ao responsável fiscal para aprová-la.",
  approved_rule_required: "Falta a regra fiscal aprovada para este pátio.",
  effective_rule_required: "Não há regra fiscal vigente para este pátio na data de hoje.",
  issuer_setting_not_active: "A emissão de notas ainda não está ligada para esta organização.",
  issuer_setting_required: "A emissão de notas ainda não está configurada para esta organização.",
  ambiguous_service_classification: "Há mais de uma classificação fiscal vigente. Peça ao responsável fiscal para corrigir.",
  ambiguous_tax_rule: "Há mais de uma regra fiscal vigente para o pátio. Peça ao responsável fiscal para corrigir.",
  ambiguous_issuer_setting: "Há mais de uma configuração de emissão vigente. Peça ao responsável fiscal para corrigir.",
  document_exists: "Este serviço já tem nota. A lista foi atualizada.",
  reissue_required: 'A última nota deste serviço foi cancelada; por isso nenhuma nota nova saiu. Para emitir outra, abra a linha do serviço e use "Emitir de novo".',
  idempotency_conflict: "Este pedido já foi usado com outros dados. Feche e emita de novo.",
  yard_scope_forbidden: "O seu perfil não atende o pátio deste processo.",
  nfse_dispatch_closed: "O envio de notas à prefeitura está desligado no momento. A nota não foi criada.",
  issuer_closed: "O envio de notas à prefeitura está desligado no momento. A nota não foi criada.",
  issuer_unavailable: "A prefeitura não respondeu agora. Tente de novo em instantes.",
};

/** A frase da RECUSA do servidor (resultado conhecido). Queda de rede e 5xx não passam aqui: ver `issueUnknownOutcome`. */
export function issueRefusalMessage(error: unknown): string {
  const reason = (error as { reason?: unknown } | null)?.reason;
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof reason === "string" && ISSUE_REFUSALS[reason]) return ISSUE_REFUSALS[reason]!;
  if (status === 403) return "O seu perfil não pode emitir esta nota.";
  if (status === 404) return "O processo ou o serviço não foi encontrado.";
  return "O servidor recusou o pedido e a nota não foi criada. Confira os dados e tente de novo.";
}

/** F19 — a cobrança não tem serviço fiscal válido no pátio dela. */
export function isFiscalServicePending(error: unknown): boolean {
  const { reason, status } = (error ?? {}) as { reason?: unknown; status?: unknown };
  return status === 422 && (reason === "fiscal_charge_service_required"
    || reason === "fiscal_classification_missing" || reason === "cte_document_not_supported");
}

/** O servidor tem um pedido antigo com esta MESMA chave e papel, sem saber o fim dele: recupera-se pela consulta, nunca com chave nova. */
export function isLegacyIntentUnknown(error: unknown): boolean {
  return (error as { reason?: unknown } | null)?.reason === "legacy_issue_intent_unknown";
}

/** Recusas em que repetir a MESMA chave não adianta: a próxima tentativa leva uma chave nova. */
export function isIssueConflict(error: unknown): boolean {
  const reason = (error as { reason?: unknown } | null)?.reason;
  return reason === "document_exists" || reason === "idempotency_conflict";
}

/** Enquanto a tela relê o servidor depois de um pedido sem resposta. */
export const ISSUE_CHECKING = "A resposta do servidor não chegou. Conferindo se a nota foi registrada…";

/**
 * O pedido de emissão saiu e a resposta não chegou: o que a tela pode afirmar com o que o servidor mostra AGORA (`page`
 * `null` = a releitura também caiu). `before` é a nota que o serviço tinha quando o pedido saiu. `followUp` = o que falta:
 * "confirm", conferir de novo; "retry", conferir ou repetir o MESMO pedido (mesma chave: o servidor não cria duas notas).
 */
export function issueUnknownOutcome(page: FiscalDocumentsPage | null, chargeId: string, before: string | null): { readonly ok: boolean; readonly text: string; readonly followUp: "confirm" | "retry" | null } {
  if (page === null) return { ok: false, followUp: "confirm", text: "Não deu para confirmar se a nota foi registrada: a resposta do servidor não chegou. Confira de novo antes de emitir outra." }; // FISCAL_ISSUE_UNCONFIRMED
  const latest = page.items.find((document) => document.chargeId === chargeId) ?? null;
  if (latest === null || latest.id === before) {
    return { ok: false, followUp: "retry", text: "A resposta do servidor não chegou, e a nota nova não aparece no servidor. Confira de novo ou repita o pedido: repetir não cria duas notas." };
  }
  const situation = FISCAL_SITUATION[situationOf(latest)].label;
  if (latest.status === "CANCELLED") return { ok: false, followUp: null, text: `A resposta do servidor não chegou. No servidor, a última nota deste serviço está "${situation}". Para emitir outra, abra a linha do serviço e use "Emitir de novo".` };
  if (latest.status === "REJECTED") return { ok: false, followUp: null, text: `A resposta do servidor não chegou. No servidor, a última nota deste serviço está "${situation}". Confira o motivo antes de emitir de novo.` };
  return { ok: true, followUp: null, text: `a resposta do servidor não chegou, mas a nota deste serviço está registrada. Situação: ${situation}.` };
}

/** Chave de idempotência nova para um pedido de emissão (reusada nas novas tentativas do MESMO pedido). */
export function newClientActionId(): string {
  const random = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `nfse-web-${random}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// B-NFSE-TELA (F5) — atualizar a situação, cancelar e arquivar. A tela NUNCA afirma o que o servidor não disse: a frase
// vem da situação devolvida (e do motivo, que separa "recusado" de "sem resposta"), e um resultado DESCONHECIDO (rede
// caída, 5xx) só vira frase depois de reler o servidor.

/** Teto do motivo do cancelamento (o servidor recusa mais que isto). */
export const CANCEL_REASON_MAX = 500;

const ACTION_REFUSALS: Readonly<Record<string, string>> = {
  cancel_reason_required: "Informe o motivo do cancelamento (até 500 caracteres).",
  cancel_invalid_state: "Esta nota não pode ser cancelada na situação em que está. A lista foi atualizada.",
  cancel_in_progress: "Já há um pedido de cancelamento em andamento para esta nota.",
  archive_invalid_state: "Só nota rejeitada que ainda não foi arquivada pode ser arquivada. A lista foi atualizada.",
  refresh_invalid_state: "Esta nota não pode ser atualizada.",
  refresh_in_progress: "Já há uma consulta à prefeitura em andamento para esta nota. Tente de novo em instantes.",
  refresh_superseded: "A situação da nota mudou durante a consulta. A lista foi atualizada.",
  dispatch_in_flight: "A nota ainda está sendo enviada à prefeitura. Tente de novo em instantes.",
  fiscal_document_not_external: "Esta nota não chegou a ser enviada à prefeitura; não há o que consultar nem cancelar lá.",
  idempotency_conflict: "Este pedido já foi usado com outros dados. Feche a janela e abra de novo.",
  nfse_dispatch_closed: "O envio de notas à prefeitura está desligado no momento. Nada foi alterado.",
};

const LIST_UPDATED = "A lista foi atualizada.";

/** "A lista foi atualizada" só vale se a releitura trouxe a lista. */
export function aboutList(text: string, listRead: boolean): string {
  return listRead ? text : text.replace(LIST_UPDATED, "Não deu para atualizar a lista agora.");
}

/** A recusa do servidor, em português. 403 e 404 sem detalhe técnico. */
export function fiscalActionRefusalMessage(error: unknown): string {
  const reason = (error as { reason?: unknown } | null)?.reason;
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof reason === "string" && ACTION_REFUSALS[reason]) return ACTION_REFUSALS[reason]!;
  if (status === 403) return "O seu perfil não pode fazer isto com esta nota.";
  if (status === 404) return "A nota não foi encontrada. A lista foi atualizada.";
  return "A ação não foi concluída. Confira a situação da nota e tente de novo.";
}

/** Os 5xx em que o servidor DIZ que nada foi gravado. Qualquer outro 5xx é resultado desconhecido. */
const NOTHING_DONE_REASONS: ReadonlySet<string> = new Set(["nfse_dispatch_closed", "issuer_closed"]);

/**
 * O pedido saiu e a resposta não veio inteira: queda de rede (sem `status`), 408 ou erro do servidor (5xx) SEM um motivo
 * que diga que nada foi feito. Nesse caso o resultado é DESCONHECIDO: a tela relê o servidor antes de dizer qualquer
 * coisa. Vale para TODA ação da tela: emitir, lote, cancelar, arquivar e atualizar.
 */
export function isUnknownActionOutcome(error: unknown): boolean {
  const reason = (error as { reason?: unknown } | null)?.reason;
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status !== "number") return true;
  if (status < 500) return status === 408;
  return !(typeof reason === "string" && NOTHING_DONE_REASONS.has(reason));
}

/** Frase depois de PEDIR o cancelamento, pela situação devolvida (e o motivo). Nunca "cancelada" sem o servidor dizer. */
export function cancelResultMessage(status: FiscalDocumentStatus, cancelReason: string | null): string {
  if (status === "CANCELLING") return "Cancelamento enviado. A prefeitura ainda vai confirmar.";
  if (status === "CANCELLED") return "Nota cancelada."; // FISCAL_CANCEL_RESULT
  if (status === "CONFIRMED" && cancelReason !== null) return "A prefeitura ainda não respondeu ao cancelamento. Não use esta nota até a confirmação.";
  if (status === "CONFIRMED") return "O cancelamento não foi aceito. A nota continua valendo.";
  return `A situação da nota agora é "${FISCAL_SITUATION[status].label}". Confira o detalhe.`;
}

/**
 * Frase depois de um cancelamento de resultado DESCONHECIDO, pela situação RELIDA do servidor (`null` = a releitura
 * também falhou). Só diz que o pedido chegou quando o servidor mostra que chegou.
 * Nota emitida sem motivo tem DOIS passados possíveis (o pedido não chegou, ou chegou e a prefeitura recusou), e o detalhe
 * não os separa: a frase diz o que vale nos dois.
 */
export function cancelUnknownMessage(reread: { readonly status: FiscalDocumentStatus; readonly cancelReason: string | null } | null): { readonly text: string; readonly settled: boolean } {
  if (reread === null) {
    return { text: "Não deu para confirmar se o pedido de cancelamento foi registrado. Não use esta nota até conferir de novo.", settled: false };
  }
  if (reread.status === "CANCELLING" || reread.status === "CANCELLED" || (reread.status === "CONFIRMED" && reread.cancelReason !== null)) {
    return { text: cancelResultMessage(reread.status, reread.cancelReason), settled: true };
  }
  if (reread.status === "CONFIRMED") {
    return { text: "A resposta do servidor não chegou. No servidor, a nota segue emitida e sem pedido de cancelamento em aberto: ela continua valendo. Para cancelar, tente de novo com o mesmo motivo.", settled: false };
  }
  return { text: cancelResultMessage(reread.status, reread.cancelReason), settled: true };
}

/** Frase depois de um arquivamento de resultado DESCONHECIDO em que a releitura não mostra a nota arquivada. */
export function archiveUnknownMessage(reread: { readonly status: FiscalDocumentStatus } | null): string {
  if (reread === null) return "Não deu para confirmar se a nota foi arquivada. Confira de novo.";
  return "A resposta do servidor não chegou, e no servidor a nota ainda não está arquivada. Confira ou tente de novo.";
}

/** Frase da consulta que andou (200): compara a situação de antes com a devolvida. */
export function refreshResultMessage(before: FiscalDocumentStatus, after: FiscalDocumentStatus): string {
  if (before === "CANCELLING" && after === "CONFIRMED") return "A prefeitura recusou o cancelamento. A nota continua valendo.";
  if (before === "CANCELLING" && after === "CANCELLED") return cancelResultMessage("CANCELLED", null);
  if (before === "CANCELLING" && after === "CANCELLING") return "A prefeitura ainda vai confirmar o cancelamento.";
  if (before === after) return `Consultamos a prefeitura: a situação segue "${FISCAL_SITUATION[after].label}".`;
  return `Consultamos a prefeitura: a situação agora é "${FISCAL_SITUATION[after].label}".`;
}

/**
 * `refresh_invalid_state` (422): em nota emitida quer dizer "nada mudou", mas SÓ se o servidor, relido agora, ainda mostra
 * a nota emitida — ela pode ter sido cancelada ou arquivada por outra pessoa. `null` = a releitura falhou.
 */
export function refreshInvalidMessage(reread: { readonly status: FiscalDocumentStatus; readonly archivedAt: string | null } | null): string {
  if (reread === null) return "Esta nota não pode ser atualizada.";
  if (reread.archivedAt !== null) return "Esta nota foi arquivada por outra pessoa. A lista foi atualizada.";
  if (reread.status === "CONFIRMED") return "Nada mudou: a nota continua emitida.";
  return `A situação da nota mudou para "${FISCAL_SITUATION[reread.status].label}". A lista foi atualizada.`;
}

/** Frase da consulta de resultado DESCONHECIDO, pela situação relida. */
export function refreshUnknownMessage(reread: { readonly status: FiscalDocumentStatus } | null): string {
  if (reread === null) return "Não deu para confirmar o resultado da consulta à prefeitura, e a nota não pôde ser relida. Confira de novo.";
  return `A resposta da consulta não chegou. No nosso servidor a situação é "${FISCAL_SITUATION[reread.status].label}".`;
}
