// B-NFSE-TELA (F2) — documentos fiscais (notas fiscais de serviço) na web. Contrato do servidor:
// `GET /api/v1/fiscal/documents` (F1, PR 917) devolve `{ items, summary, pagination }` sob o escopo de pátio do ator; o
// resumo e as contagens vêm do servidor (nunca somados no navegador) e o dinheiro é string decimal canônica ("150.00").
// "Parada na prefeitura" (`isStuck`) é derivada NO SERVIDOR (2 dias ou mais em processamento), nunca pelo relógio do
// navegador. Emitir: `POST /impound-processes/:processId/charges/:chargeId/nfse` com `recipientRole` e `client_action_id`
// (repetir com a mesma chave devolve a mesma nota). Cancelar, arquivar e reconsultar NÃO são desta tela.

export const FISCAL_DOCUMENT_STATUSES = ["DRAFT", "PROCESSING", "UNKNOWN", "CONFIRMED", "REJECTED", "CANCELLING", "CANCELLED"] as const;
export type FiscalDocumentStatus = (typeof FISCAL_DOCUMENT_STATUSES)[number];

export const FISCAL_RECIPIENT_ROLES = ["OWNER", "ATTORNEY", "DRIVER"] as const;
export type FiscalRecipientRole = (typeof FISCAL_RECIPIENT_ROLES)[number];

/** Um item da lista global (allowlist de 12 chaves do servidor). */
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
  readonly pagination: FiscalDocumentsPagination;
};

export type FiscalDocumentsQuery = {
  readonly page: number;
  readonly pageSize: number;
  readonly status?: FiscalDocumentStatus | null;
  readonly yardId?: string | null;
  readonly processId?: string | null;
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
};

export type FiscalApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};
