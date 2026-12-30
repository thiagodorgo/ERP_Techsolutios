// Nota fiscal lançada à mão (B-LEG-M07-05, fatia 05c). Contrato do servidor: `/impound-processes/:processId/manual-fiscal-documents`.
// A leitura autorizada traz os campos do detalhe. Valor e chave de acesso ficam fora desse retorno.

export const MANUAL_NOTE_TYPES = ["NFSE", "CTE"] as const;
export type ManualNoteType = (typeof MANUAL_NOTE_TYPES)[number];

export const MANUAL_NOTE_STATUSES = ["REGISTERED", "VOIDED"] as const;
export type ManualNoteStatus = (typeof MANUAL_NOTE_STATUSES)[number];

export type ManualNote = {
  readonly id: string;
  readonly documentType: ManualNoteType;
  readonly documentNumber: string;
  /** Data civil "AAAA-MM-DD". */
  readonly issueDate: string;
  /** `null` = a nota foi identificada pela chave de acesso (uma exclui a outra no servidor). */
  readonly documentUrl: string | null;
  readonly status: ManualNoteStatus;
  readonly voidedAt: string | null;
  readonly createdAt: string;
  /** Dados da leitura. As respostas de lançamento e anulação podem omiti-los. */
  readonly justification: string | null;
  readonly notes: string | null;
  readonly voidReason: string | null;
};

export type ManualNoteFile = {
  readonly id: string;
  readonly fileName: string;
  readonly sizeBytes: number | null;
  readonly status: string;
  readonly uploadedAt: string | null;
};

export type ManualNoteInput = {
  readonly documentType: ManualNoteType;
  readonly documentNumber: string;
  readonly issueDate: string;
  readonly accessKey?: string;
  readonly documentUrl?: string;
  readonly notes?: string;
  readonly justification: string;
};
