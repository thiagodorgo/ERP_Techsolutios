// B-NFSE-TELA (F2) — documentos fiscais (notas fiscais de serviço) na web. Contrato do servidor:
// `GET /api/v1/fiscal/documents` (F1, PR 917) devolve `{ items, summary, pagination }` sob o escopo de pátio do ator; o
// resumo e as contagens vêm do servidor (nunca somados no navegador) e o dinheiro é string decimal canônica ("150.00").
// "Parada na prefeitura" (`isStuck`) é derivada NO SERVIDOR (2 dias ou mais em processamento), nunca pelo relógio do
// navegador. Emitir: `POST /impound-processes/:processId/charges/:chargeId/nfse` com `recipientRole` e `client_action_id`
// (repetir com a mesma chave devolve a mesma nota). F5: atualizar a situação, cancelar e arquivar, cada um só quando a
// `capability` do SERVIDOR (no detalhe) for verdadeira. A resposta dessas ações traz `capabilities` sempre falsas: a tela
// nunca as usa, relê o detalhe e a lista.

export const FISCAL_DOCUMENT_STATUSES = ["DRAFT", "PROCESSING", "UNKNOWN", "CONFIRMED", "REJECTED", "CANCELLING", "CANCELLED"] as const;
export type FiscalDocumentStatus = (typeof FISCAL_DOCUMENT_STATUSES)[number];

export const FISCAL_RECIPIENT_ROLES = ["OWNER", "ATTORNEY", "DRIVER"] as const;
export type FiscalRecipientRole = (typeof FISCAL_RECIPIENT_ROLES)[number];

/** Um item da lista global (allowlist de 14 chaves do servidor). */
export type FiscalDocument = {
  readonly id: string;
  readonly processId: string;
  readonly chargeId: string;
  readonly yardId: string;
  readonly documentType: string;
  readonly status: FiscalDocumentStatus;
  readonly isStuck: boolean;
  /** String decimal canônica com 2 casas ("150.00"); nunca `Number`. */
  readonly totalAmount: string;
  readonly currency: string;
  readonly recipientRole: FiscalRecipientRole | null;
  readonly number: string | null;
  readonly issuedAt: string | null;
  readonly plate: string | null;
  /** Nome de quem recebe a nota; o servidor o abrevia para quem não lê dado pessoal. */
  readonly partyName: string | null;
};

export type FiscalDocumentsSummary = {
  readonly total: number;
  readonly byStatus: Readonly<Record<FiscalDocumentStatus, number>>;
  readonly stuck: number;
  readonly totalAmount: string;
};

export type FiscalDocumentsPagination = {
  readonly page: number;
  readonly pageSize: number;
  readonly totalItems: number;
  readonly totalPages: number;
};

export type FiscalDocumentsPage = {
  readonly items: readonly FiscalDocument[];
  readonly summary: FiscalDocumentsSummary;
  readonly filteredSummary: {
    readonly byStatus: Readonly<Record<FiscalDocumentStatus, { readonly count: number; readonly totalAmount: string }>>;
    readonly stuck: number;
  } | null;
  readonly pagination: FiscalDocumentsPagination;
  /** Soma do SERVIDOR para o conjunto filtrado inteiro, em centavos. `null` = ele não informou. */
  readonly totalAmountCents: number | null;
};

export type FiscalSort = `${"issued_at" | "number" | "amount_cents" | "status"}:${"asc" | "desc"}`;

/** `GET /fiscal/documents/report`: o conjunto filtrado inteiro, conferido (linhas = contagem, soma = total). */
export type FiscalReport = {
  readonly generatedAt: string;
  readonly items: readonly (FiscalDocument & { readonly amountCents: number })[];
  readonly totalItems: number;
  readonly totalAmountCents: number;
};

export type FiscalDailyTotals = { readonly totalItems: number; readonly totalAmountCents: number };
/** `GET /fiscal/documents/daily-summary`: um ponto por dia civil, com zero contado pelo servidor. */
export type FiscalDaily = FiscalDailyTotals & {
  readonly from: string;
  readonly to: string;
  readonly days: readonly (FiscalDailyTotals & { readonly date: string })[];
  readonly previous: FiscalDailyTotals & { readonly from: string; readonly to: string };
};

export type FiscalDocumentsQuery = {
  readonly page: number;
  readonly pageSize: number;
  readonly status?: FiscalDocumentStatus | null;
  readonly yardId?: string | null;
  readonly processId?: string | null;
  /** F5: só `true` vai ao servidor (`archived=true`: apenas as arquivadas). Ausente/false: as arquivadas ficam fora. */
  readonly archived?: boolean;
  readonly q?: string;
  /** Instantes completos; o servidor só aceita os dois juntos. */
  readonly issuedFrom?: string;
  readonly issuedTo?: string;
  readonly sort?: FiscalSort;
};

/** Uma tentativa de emissão: a mesma chave na prévia e no pedido, para o servidor reconhecer a ação já reservada. */
export type NfseAttempt = { readonly recipientRole: FiscalRecipientRole; readonly clientActionId: string };

/**
 * F19 — a prévia de UMA cobrança (`GET …/nfse/eligibility`), sem efeito. "pending" = a cobrança não tem serviço fiscal
 * válido no pátio dela; "reserved" = a ação desta chave já existe e a nota é a que voltou. `canManageSelectedYard` é do
 * servidor: se quem pediu pode configurar o pátio da cobrança.
 */
export type NfseEligibility =
  | { readonly status: "ready"; readonly canManageSelectedYard: boolean }
  | { readonly status: "pending"; readonly canManageSelectedYard: boolean }
  | { readonly status: "reserved"; readonly canManageSelectedYard: boolean; readonly document: { readonly id: string; readonly status: FiscalDocumentStatus } };

/** O que o SERVIDOR diz que o ator pode fazer com a nota (só no detalhe; nunca vale a da resposta de uma ação). */
export type FiscalDocumentCapabilities = {
  readonly canRefresh: boolean;
  readonly canCancel: boolean;
  readonly canArchive: boolean;
};

/** Detalhe de uma nota (`GET /fiscal/documents/:id`), só os campos que a tela mostra. */
export type FiscalDocumentDetail = {
  readonly id: string;
  readonly status: FiscalDocumentStatus;
  readonly totalAmount: string;
  readonly recipientRole: FiscalRecipientRole | null;
  readonly number: string | null;
  readonly issuedAt: string | null;
  readonly confirmedAt: string | null;
  readonly cancelledAt: string | null;
  readonly rejectionMessage: string | null;
  /** Motivo do pedido de cancelamento (texto ou nulo, nunca ausente). Nulo em nota que nunca teve pedido aceito. */
  readonly cancelReason: string | null;
  readonly archivedAt: string | null;
  /** `null` = o servidor não mandou o campo: nenhum botão de ação aparece. */
  readonly origin?: {
    readonly processId: string;
    readonly yardId: string;
    readonly serviceDescription: string | null;
  };
  readonly capabilities: FiscalDocumentCapabilities | null;
};

export type FiscalDocumentDetailWithCapabilities = FiscalDocumentDetail & { readonly capabilities: FiscalDocumentCapabilities };

/** A resposta de atualizar, cancelar ou arquivar: só a situação e o motivo valem (as `capabilities` dela são falsas). */
export type FiscalActionResult = {
  readonly id: string;
  readonly status: FiscalDocumentStatus;
  readonly cancelReason: string | null;
};

export type FiscalApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};
