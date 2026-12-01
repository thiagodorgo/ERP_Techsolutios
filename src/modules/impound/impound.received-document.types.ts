// B-LEG-M01-08 — Ofícios e documentos RECEBIDOS pelo processo de custódia (paridade com "Ofícios recebidos" do
// sistema anterior: data, descrição e arquivo, com inclusão, visualização e exclusão). Tabela NOVA e aditiva
// "impound_received_documents" (migration 20261201000000). Excluir NÃO apaga: a linha é ANULADA com motivo, quem e
// quando, e some da lista padrão — continua consultável (trilha). O arquivo do ofício (PDF/imagem) entra pelo módulo de
// anexos do sistema (entity_type "impound_received_document"), que verifica o conteúdo antes de gravar e nunca expõe
// o local de armazenamento.
//
// Datas de negócio (data do ofício e prazo de resposta) são dias do calendário de São Paulo, no formato AAAA-MM-DD.

export type ReceivedDocumentResponseState = "NONE" | "OPEN" | "DUE_TODAY" | "OVERDUE";

export type ImpoundReceivedDocument = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly receivedOn: string; // AAAA-MM-DD
  readonly description: string;
  readonly sender?: string; // órgão que enviou (texto curto)
  readonly responseDueOn?: string; // AAAA-MM-DD
  readonly createdBy?: string;
  readonly createdAt: Date;
  readonly voidedAt?: Date;
  readonly voidedBy?: string;
  readonly voidReason?: string;
};

export type CreateReceivedDocumentInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly receivedOn: string;
  readonly description: string;
  readonly sender?: string;
  readonly responseDueOn?: string;
  readonly createdBy?: string;
};

export type VoidReceivedDocumentInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly documentId: string;
  readonly reason: string;
  readonly voidedBy?: string;
  readonly voidedAt: Date;
};

export class ReceivedDocumentError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "ReceivedDocumentError";
  }
}

// Situação do prazo de resposta no dia de negócio `today` (AAAA-MM-DD, São Paulo). Comparação lexicográfica de datas
// ISO é cronológica. Anulado ou sem prazo = NONE.
export function receivedDocumentResponseState(document: ImpoundReceivedDocument, today: string): ReceivedDocumentResponseState {
  if (!document.responseDueOn || document.voidedAt) return "NONE";
  if (document.responseDueOn < today) return "OVERDUE";
  if (document.responseDueOn === today) return "DUE_TODAY";
  return "OPEN";
}
