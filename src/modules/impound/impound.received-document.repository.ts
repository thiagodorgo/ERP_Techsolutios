import { randomUUID } from "node:crypto";

import type { ImpoundRepository } from "./impound.repository.js";
import {
  ReceivedDocumentError,
  type CreateReceivedDocumentInput,
  type ImpoundReceivedDocument,
  type VoidReceivedDocumentInput,
} from "./impound.received-document.types.js";

export interface ReceivedDocumentRepository {
  processExists(tenantId: string, processId: string): Promise<boolean>;
  listForProcess(tenantId: string, processId: string, includeVoided: boolean): Promise<readonly ImpoundReceivedDocument[]>;
  findById(tenantId: string, documentId: string): Promise<ImpoundReceivedDocument | undefined>;
  create(input: CreateReceivedDocumentInput): Promise<ImpoundReceivedDocument>;
  // Anula com motivo. 404 se não existe no processo da organização; 409 se já anulado. Nunca apaga.
  voidDocument(input: VoidReceivedDocumentInput): Promise<ImpoundReceivedDocument>;
  reset?(): void;
}

// Ordem da lista: a data do ofício mais recente primeiro; empate pelo registro mais recente.
export function compareReceivedDocuments(left: ImpoundReceivedDocument, right: ImpoundReceivedDocument): number {
  if (left.receivedOn !== right.receivedOn) return left.receivedOn < right.receivedOn ? 1 : -1;
  return right.createdAt.getTime() - left.createdAt.getTime();
}

// InMemory: compõe o repositório de processos de MEMÓRIA (o processo tem de existir na organização do ator).
export class InMemoryReceivedDocumentRepository implements ReceivedDocumentRepository {
  private readonly rows: ImpoundReceivedDocument[] = [];

  constructor(private readonly impound: Pick<ImpoundRepository, "findProcessById">) {}

  async processExists(tenantId: string, processId: string): Promise<boolean> {
    return (await this.impound.findProcessById(tenantId, processId)) !== undefined;
  }

  async listForProcess(tenantId: string, processId: string, includeVoided: boolean): Promise<readonly ImpoundReceivedDocument[]> {
    return this.rows
      .filter((row) => row.tenantId === tenantId && row.processId === processId && (includeVoided || !row.voidedAt))
      .sort(compareReceivedDocuments);
  }

  async findById(tenantId: string, documentId: string): Promise<ImpoundReceivedDocument | undefined> {
    return this.rows.find((row) => row.tenantId === tenantId && row.id === documentId);
  }

  async create(input: CreateReceivedDocumentInput): Promise<ImpoundReceivedDocument> {
    const row: ImpoundReceivedDocument = {
      id: randomUUID(),
      tenantId: input.tenantId,
      processId: input.processId,
      receivedOn: input.receivedOn,
      description: input.description,
      sender: input.sender,
      responseDueOn: input.responseDueOn,
      createdBy: input.createdBy,
      createdAt: new Date(),
    };
    this.rows.push(row);
    return row;
  }

  async voidDocument(input: VoidReceivedDocumentInput): Promise<ImpoundReceivedDocument> {
    const index = this.rows.findIndex(
      (row) => row.tenantId === input.tenantId && row.processId === input.processId && row.id === input.documentId,
    );
    if (index < 0) {
      throw new ReceivedDocumentError(404, "RECEIVED_DOCUMENT_NOT_FOUND", "received_document_not_found", "Received document was not found for this process.");
    }
    if (this.rows[index].voidedAt) {
      throw new ReceivedDocumentError(409, "RECEIVED_DOCUMENT_CONFLICT", "already_voided", "Received document is already voided.");
    }
    const updated: ImpoundReceivedDocument = {
      ...this.rows[index],
      voidedAt: input.voidedAt,
      voidedBy: input.voidedBy,
      voidReason: input.reason,
    };
    this.rows[index] = updated;
    return updated;
  }

  reset(): void {
    this.rows.length = 0;
  }
}
