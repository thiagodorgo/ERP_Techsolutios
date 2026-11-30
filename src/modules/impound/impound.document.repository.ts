import { randomUUID } from "node:crypto";

import type { CreateImpoundDocumentInput, CreateImpoundDocumentVersionInput, ImpoundProcessDocument } from "./impound.document.types.js";

export interface ImpoundDocumentRepository {
  processExists(tenantId: string, processId: string): Promise<boolean>;
  listDocumentsForProcess(tenantId: string, processId: string): Promise<readonly ImpoundProcessDocument[]>;
  findLatestByDocumentId(tenantId: string, processId: string, documentId: string): Promise<ImpoundProcessDocument | undefined>;
  listVersionsByDocumentId(tenantId: string, processId: string, documentId: string): Promise<readonly ImpoundProcessDocument[]>;
  createDocument(input: CreateImpoundDocumentInput): Promise<ImpoundProcessDocument>;
  createDocumentVersion(input: CreateImpoundDocumentVersionInput, nextVersion: number): Promise<ImpoundProcessDocument>;

  reset?(): void;
}

export class InMemoryImpoundDocumentRepository implements ImpoundDocumentRepository {
  private readonly processes = new Set<string>(); // `${tenantId}:${processId}`
  private readonly rows: ImpoundProcessDocument[] = [];

  async processExists(tenantId: string, processId: string): Promise<boolean> {
    return this.processes.has(`${tenantId}:${processId}`);
  }

  async listDocumentsForProcess(tenantId: string, processId: string): Promise<readonly ImpoundProcessDocument[]> {
    return this.rows
      .filter((row) => row.tenantId === tenantId && row.processId === processId)
      .sort((left, right) => right.version - left.version);
  }

  async findLatestByDocumentId(tenantId: string, processId: string, documentId: string): Promise<ImpoundProcessDocument | undefined> {
    const versions = await this.listVersionsByDocumentId(tenantId, processId, documentId);
    return versions[0];
  }

  async listVersionsByDocumentId(tenantId: string, processId: string, documentId: string): Promise<readonly ImpoundProcessDocument[]> {
    return this.rows
      .filter((row) => row.tenantId === tenantId && row.processId === processId && row.documentId === documentId)
      .sort((left, right) => right.version - left.version);
  }

  async createDocument(input: CreateImpoundDocumentInput): Promise<ImpoundProcessDocument> {
    const row: ImpoundProcessDocument = {
      id: randomUUID(),
      tenantId: input.tenantId,
      documentId: randomUUID(),
      processId: input.processId,
      documentType: input.documentType,
      title: input.title,
      version: 1,
      reason: undefined,
      payload: input.payload,
      issuedBy: input.issuedBy,
      issuedAt: new Date(),
    };
    this.rows.push(row);
    return row;
  }

  async createDocumentVersion(input: CreateImpoundDocumentVersionInput, nextVersion: number): Promise<ImpoundProcessDocument> {
    const row: ImpoundProcessDocument = {
      id: randomUUID(),
      tenantId: input.tenantId,
      documentId: input.documentId,
      processId: input.processId,
      documentType: input.documentType,
      title: input.title,
      version: nextVersion,
      reason: input.reason,
      payload: input.payload,
      issuedBy: input.issuedBy,
      issuedAt: new Date(),
    };
    this.rows.push(row);
    return row;
  }

  registerProcessForTests(tenantId: string, processId: string): void {
    this.processes.add(`${tenantId}:${processId}`);
  }

  reset(): void {
    this.processes.clear();
    this.rows.length = 0;
  }
}
