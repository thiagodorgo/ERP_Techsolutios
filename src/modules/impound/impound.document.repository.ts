import { randomUUID } from "node:crypto";

import type {
  AuctionDocumentSubject,
  CreateDocumentPrintInput,
  CreateImpoundDocumentInput,
  CreateImpoundDocumentVersionInput,
  CreatePersonalDataAccessLogInput,
  ImpoundProcessDocument,
  ImpoundDocumentProcessScope,
  ImpoundDocumentTransaction,
  JudicialReleaseDocumentSubject,
  ProcessDocumentPrintRecord,
  ReleaseDocumentSubject,
  RepairPresentationDocumentSubject,
} from "./impound.document.types.js";

export interface ImpoundDocumentRepository {
  processExists(tenantId: string, processId: string): Promise<boolean>;
  findProcessScope(tenantId: string, processId: string): Promise<ImpoundDocumentProcessScope | undefined>;
  listDocumentsForProcess(tenantId: string, processId: string): Promise<readonly ImpoundProcessDocument[]>;
  findLatestByDocumentId(tenantId: string, processId: string, documentId: string): Promise<ImpoundProcessDocument | undefined>;
  listVersionsByDocumentId(tenantId: string, processId: string, documentId: string): Promise<readonly ImpoundProcessDocument[]>;
  createDocument(input: CreateImpoundDocumentInput): Promise<ImpoundProcessDocument>;
  createDocumentVersion(input: CreateImpoundDocumentVersionInput, nextVersion: number): Promise<ImpoundProcessDocument>;
  findCompletedReleaseSubject(tenantId: string, processId: string): Promise<ReleaseDocumentSubject | undefined>;
  findEffectiveSaleSubject(tenantId: string, processId: string): Promise<AuctionDocumentSubject | undefined>;
  findRepairPresentationSubject(tenantId: string, processId: string): Promise<RepairPresentationDocumentSubject | undefined>;
  findJudicialReleaseSubject(tenantId: string, processId: string): Promise<JudicialReleaseDocumentSubject | undefined>;
  // B-LEG-M02-12 (12a) — transação única snapshot + impressão + log de PII. O repositório é quem abre a
  // unidade (em memória: objeto delegando aos mesmos arrays; em Prisma: withTenantRls sobre um único $transaction).
  runInTransaction<T>(tenantId: string, work: (tx: ImpoundDocumentTransaction) => Promise<T>): Promise<T>;

  reset?(): void;
}

export class InMemoryImpoundDocumentRepository implements ImpoundDocumentRepository {
  private readonly processes = new Set<string>(); // `${tenantId}:${processId}`
  private readonly processScopes = new Map<string, ImpoundDocumentProcessScope>();
  private readonly rows: ImpoundProcessDocument[] = [];
  private readonly releaseSubjects = new Map<string, ReleaseDocumentSubject>();
  private readonly saleSubjects = new Map<string, AuctionDocumentSubject>();
  private readonly presentationSubjects = new Map<string, RepairPresentationDocumentSubject>();
  private readonly judicialSubjects = new Map<string, JudicialReleaseDocumentSubject>();
  private readonly prints: ProcessDocumentPrintRecord[] = [];
  private readonly dataAccessLogs: CreatePersonalDataAccessLogInput[] = [];

  async processExists(tenantId: string, processId: string): Promise<boolean> {
    return this.processes.has(`${tenantId}:${processId}`);
  }

  async findProcessScope(tenantId: string, processId: string): Promise<ImpoundDocumentProcessScope | undefined> {
    return this.processScopes.get(`${tenantId}:${processId}`);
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

  async createPrint(input: CreateDocumentPrintInput): Promise<ProcessDocumentPrintRecord> {
    const row: ProcessDocumentPrintRecord = {
      id: randomUUID(),
      tenantId: input.tenantId,
      processId: input.processId,
      documentType: input.documentType,
      partyId: input.partyId,
      partyRole: input.partyRole,
      partyRoleId: input.partyRoleId,
      withPersonalData: input.withPersonalData,
      printedBy: input.printedBy,
      printedAt: new Date(),
      versionedDocumentId: input.versionedDocumentId,
    };
    this.prints.push(row);
    return row;
  }

  async createPersonalDataAccessLog(input: CreatePersonalDataAccessLogInput): Promise<void> {
    this.dataAccessLogs.push(input);
  }

  async runInTransaction<T>(_tenantId: string, work: (tx: ImpoundDocumentTransaction) => Promise<T>): Promise<T> {
    // Memória: os arrays são os mesmos da instância — não há commit parcial; delegar é fiel à semântica.
    return work({
      createVersionedDocument: (input) => this.createDocument(input),
      createPrint: (input) => this.createPrint(input),
      createPersonalDataAccessLog: (input) => this.createPersonalDataAccessLog(input),
    });
  }

  countDocumentVersionsForTests(): number {
    return this.rows.length;
  }

  countPrintsForTests(): number {
    return this.prints.length;
  }

  countDataAccessLogsForTests(): number {
    return this.dataAccessLogs.length;
  }

  registerProcessForTests(
    tenantId: string,
    processId: string,
    scope: { readonly yardId?: string | null; readonly authorityId?: string | null } = {},
  ): void {
    const key = `${tenantId}:${processId}`;
    this.processes.add(key);
    this.processScopes.set(key, {
      id: processId,
      yardId: scope.yardId ?? null,
      authorityId: scope.authorityId ?? null,
    });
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
    this.processScopes.clear();
    this.rows.length = 0;
    this.releaseSubjects.clear();
    this.saleSubjects.clear();
    this.presentationSubjects.clear();
    this.judicialSubjects.clear();
    this.prints.length = 0;
    this.dataAccessLogs.length = 0;
  }
}
