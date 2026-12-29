// Nota fiscal lançada à mão (B-LEG-M07-05, fatia 05c). Contrato do servidor: `/impound-processes/:processId/manual-fiscal-documents`.
// O servidor não devolve valor, chave de acesso nem observação. A justificativa vem só na LISTA, para quem pode ler as notas.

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
  /** `null` quando a resposta não a traz (lançamento e anulação). */
  readonly justification: string | null;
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
