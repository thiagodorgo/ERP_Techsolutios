import { randomUUID } from "node:crypto";

import type {
  AuctionDocumentSubject,
  CreateImpoundDocumentInput,
  CreateImpoundDocumentVersionInput,
  ImpoundProcessDocument,
  JudicialReleaseDocumentSubject,
  ReleaseDocumentSubject,
  RepairPresentationDocumentSubject,
} from "./impound.document.types.js";

export interface ImpoundDocumentRepository {
  processExists(tenantId: string, processId: string): Promise<boolean>;
  listDocumentsForProcess(tenantId: string, processId: string): Promise<readonly ImpoundProcessDocument[]>;
  findLatestByDocumentId(tenantId: string, processId: string, documentId: string): Promise<ImpoundProcessDocument | undefined>;
  listVersionsByDocumentId(tenantId: string, processId: string, documentId: string): Promise<readonly ImpoundProcessDocument[]>;
  createDocument(input: CreateImpoundDocumentInput): Promise<ImpoundProcessDocument>;
  createDocumentVersion(input: CreateImpoundDocumentVersionInput, nextVersion: number): Promise<ImpoundProcessDocument>;
  findCompletedReleaseSubject(tenantId: string, processId: string): Promise<ReleaseDocumentSubject | undefined>;
  findEffectiveSaleSubject(tenantId: string, processId: string): Promise<AuctionDocumentSubject | undefined>;
  findRepairPresentationSubject(tenantId: string, processId: string): Promise<RepairPresentationDocumentSubject | undefined>;
  findJudicialReleaseSubject(tenantId: string, processId: string): Promise<JudicialReleaseDocumentSubject | undefined>;

  reset?(): void;
}

export class InMemoryImpoundDocumentRepository implements ImpoundDocumentRepository {
  private readonly processes = new Set<string>(); // `${tenantId}:${processId}`
  private readonly rows: ImpoundProcessDocument[] = [];
  private readonly releaseSubjects = new Map<string, ReleaseDocumentSubject>();
  private readonly saleSubjects = new Map<string, AuctionDocumentSubject>();
  private readonly presentationSubjects = new Map<string, RepairPresentationDocumentSubject>();
  private readonly judicialSubjects = new Map<string, JudicialReleaseDocumentSubject>();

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

  async findCompletedReleaseSubject(tenantId: string, processId: string): Promise<ReleaseDocumentSubject | undefined> {
    return this.releaseSubjects.get(`${tenantId}:${processId}`);
  }

  async findEffectiveSaleSubject(tenantId: string, processId: string): Promise<AuctionDocumentSubject | undefined> {
    return this.saleSubjects.get(`${tenantId}:${processId}`);
  }

  async findRepairPresentationSubject(tenantId: string, processId: string): Promise<RepairPresentationDocumentSubject | undefined> {
    return this.presentationSubjects.get(`${tenantId}:${processId}`);
  }

  async findJudicialReleaseSubject(tenantId: string, processId: string): Promise<JudicialReleaseDocumentSubject | undefined> {
    return this.judicialSubjects.get(`${tenantId}:${processId}`);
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

  registerCompletedReleaseForTests(tenantId: string, processId: string, subject: ReleaseDocumentSubject): void {
    this.releaseSubjects.set(`${tenantId}:${processId}`, subject);
  }

  registerEffectiveSaleForTests(tenantId: string, processId: string, subject: AuctionDocumentSubject): void {
    this.saleSubjects.set(`${tenantId}:${processId}`, subject);
  }

  registerRepairPresentationForTests(tenantId: string, processId: string, subject: RepairPresentationDocumentSubject): void {
    this.presentationSubjects.set(`${tenantId}:${processId}`, subject);
  }

  registerJudicialReleaseForTests(tenantId: string, processId: string, subject: JudicialReleaseDocumentSubject): void {
    this.judicialSubjects.set(`${tenantId}:${processId}`, subject);
  }

  reset(): void {
    this.processes.clear();
    this.rows.length = 0;
    this.releaseSubjects.clear();
    this.saleSubjects.clear();
    this.presentationSubjects.clear();
    this.judicialSubjects.clear();
  }
}
