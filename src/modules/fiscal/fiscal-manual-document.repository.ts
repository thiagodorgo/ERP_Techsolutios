import { createHash, randomUUID } from "node:crypto";
import { normalizeFiscalManualRegistration, normalizeFiscalManualVoid } from "./fiscal-manual-document.validators.js";
import {
  FiscalManualDocumentError,
  type FiscalManualDocument,
  type FiscalManualDocumentAudit,
  type FiscalManualDocumentAuthorization,
  type FiscalManualDocumentResult,
  type FiscalManualProcessScope,
  type RegisterFiscalManualDocumentInput,
  type VoidFiscalManualDocumentInput,
} from "./fiscal-manual-document.types.js";

export type FiscalManualListScope = {
  readonly actorId: string;
  readonly authorization: FiscalManualDocumentAuthorization;
};

export interface FiscalManualDocumentRepository {
  register(input: RegisterFiscalManualDocumentInput, context: FiscalManualDocumentAuthorization): Promise<FiscalManualDocumentResult>;
  void(input: VoidFiscalManualDocumentInput, context: FiscalManualDocumentAuthorization): Promise<FiscalManualDocumentResult>;
  listByProcess(tenantId: string, processId: string, scope?: FiscalManualListScope): Promise<readonly FiscalManualDocument[]>;
  findById(tenantId: string, processId: string, documentId: string): Promise<FiscalManualDocument | undefined>;
  findAttachmentTarget(tenantId: string, documentId: string): Promise<Pick<FiscalManualDocument, "id" | "processId"> | undefined>;
}

export type ManualFiscalProcess = {
  readonly id: string;
  readonly tenantId: string;
  readonly yardId: string | null;
  readonly status: string;
};

type NormalizedRegistration = ReturnType<typeof normalizeFiscalManualRegistration>;

type MemoryOptions = {
  readonly processes?: readonly ManualFiscalProcess[];
  readonly loadProcess?: (tenantId: string, processId: string) => Promise<ManualFiscalProcess | undefined>;
  readonly issuedUsesAccessKey?: (tenantId: string, key: string) => boolean;
  readonly issuedDocuments?: readonly {
    readonly tenantId: string;
    readonly accessKey: string | null;
    readonly status: string;
  }[];
  readonly writeAudit?: (audit: FiscalManualDocumentAudit) => Promise<void>;
};

export function manualFiscalPayloadDigest(input: NormalizedRegistration): string {
  const canonical = JSON.stringify({
    v: 1,
    processId: input.processId,
    documentType: input.documentType,
    documentNumber: input.documentNumber,
    issueDate: input.issueDate,
    accessKey: input.accessKey,
    documentUrl: input.documentUrl,
    notes: input.notes,
    justification: input.justification,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

export async function authorizeFiscalManualProcess(
  input: Pick<RegisterFiscalManualDocumentInput, "tenantId" | "processId" | "actorId">,
  process: ManualFiscalProcess | undefined,
  context: FiscalManualDocumentAuthorization,
  missing: "process_not_found" | "document_not_found",
  tx?: Parameters<FiscalManualDocumentAuthorization["authorize"]>[1],
): Promise<string> {
  if (!process) throw new FiscalManualDocumentError(404, missing);
  const scope: FiscalManualProcessScope = {
    tenantId: input.tenantId, processId: input.processId, actorId: input.actorId, yardId: process.yardId,
  };
  try {
    await context.authorize(scope, tx);
  } catch (error) {
    const refusal = error as { statusCode?: number } | null;
    if (refusal?.statusCode === 403 || refusal?.statusCode === 404) {
      throw new FiscalManualDocumentError(404, missing);
    }
    throw error;
  }
  if (process.yardId === null) throw new FiscalManualDocumentError(422, "yard_required");
  if (process.status === "IN_REMOVAL") throw new FiscalManualDocumentError(409, "process_not_eligible");
  return process.yardId;
}

export function replayFiscalManualRegistration(document: FiscalManualDocument, digest: string): FiscalManualDocumentResult {
  if (document.payloadDigest !== digest) throw new FiscalManualDocumentError(409, "idempotency_conflict");
  return { document, replayed: true };
}

export function replayFiscalManualVoid(document: FiscalManualDocument, reason: string): FiscalManualDocumentResult {
  if (document.voidReason !== reason) throw new FiscalManualDocumentError(409, "void_reason_conflict");
  return { document, replayed: true };
}

export function registrationAudit(document: FiscalManualDocument): FiscalManualDocumentAudit {
  return {
    tenantId: document.tenantId,
    actorId: document.actorId,
    entityId: document.id,
    action: "fiscal.manual_document.registered",
    metadata: { status: "REGISTERED", documentType: document.documentType, justification: document.justification },
  };
}

export function voidAudit(input: VoidFiscalManualDocumentInput, reason: string): FiscalManualDocumentAudit {
  return {
    tenantId: input.tenantId,
    actorId: input.actorId,
    entityId: input.documentId,
    action: "fiscal.manual_document.voided",
    metadata: { status: "VOIDED", justification: reason },
  };
}

export class InMemoryFiscalManualDocumentRepository implements FiscalManualDocumentRepository {
  private readonly documents = new Map<string, FiscalManualDocument>();
  private readonly audit: FiscalManualDocumentAudit[] = [];
  private pending: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: MemoryOptions) {}

  private serialize<T>(write: () => Promise<T>): Promise<T> {
    const result = this.pending.then(write);
    this.pending = result.catch(() => undefined);
    return result;
  }

  private async findProcess(tenantId: string, processId: string): Promise<ManualFiscalProcess | undefined> {
    return this.options.loadProcess
      ? this.options.loadProcess(tenantId, processId)
      : this.options.processes?.find((process) => process.tenantId === tenantId && process.id === processId);
  }

  async register(raw: RegisterFiscalManualDocumentInput, context: FiscalManualDocumentAuthorization): Promise<FiscalManualDocumentResult> {
    return this.serialize(async () => {
      const input = normalizeFiscalManualRegistration(raw);
      const process = await this.findProcess(input.tenantId, input.processId);
      const yardId = await authorizeFiscalManualProcess(input, process, context, "process_not_found");
      const digest = manualFiscalPayloadDigest(input);
      const rows = [...this.documents.values()].filter((row) => row.tenantId === input.tenantId);
      const existing = rows.find((row) => row.actorId === input.actorId && row.clientActionId === input.clientActionId);
      if (existing) return replayFiscalManualRegistration(structuredClone(existing), digest);
      const active = rows.filter((row) => row.status === "REGISTERED");
      const accessKey = input.accessKey;
      const issuedUsesAccessKey = accessKey !== null && (
        this.options.issuedUsesAccessKey?.(input.tenantId, accessKey) || this.options.issuedDocuments?.some((row) =>
          row.tenantId === input.tenantId && row.accessKey === accessKey && row.status !== "CANCELLED")
      );
      if (accessKey !== null && (issuedUsesAccessKey || active.some((row) => row.accessKey === accessKey))) {
        throw new FiscalManualDocumentError(409, "duplicate_access_key");
      }
      if (active.some((row) => row.processId === input.processId && row.documentType === input.documentType &&
        row.documentNumber === input.documentNumber && row.issueDate === input.issueDate)) {
        throw new FiscalManualDocumentError(409, "duplicate_document_number");
      }
      const document: FiscalManualDocument = {
        id: randomUUID(), tenantId: input.tenantId, processId: input.processId, yardId,
        documentType: input.documentType, documentNumber: input.documentNumber, issueDate: input.issueDate,
        accessKey, documentUrl: input.documentUrl, notes: input.notes, justification: input.justification,
        origin: "MANUAL", status: "REGISTERED", voidReason: null, voidedAt: null, voidedBy: null, voidClientActionId: null,
        actorId: input.actorId, clientActionId: input.clientActionId, payloadDigest: digest,
        createdBy: input.actorId, updatedBy: input.actorId, createdAt: new Date(input.now), updatedAt: new Date(input.now),
      };
      const entry = registrationAudit(document);
      await this.options.writeAudit?.(entry);
      this.audit.push(entry);
      this.documents.set(document.id, document);
      return { document: structuredClone(document), replayed: false };
    });
  }

  async void(input: VoidFiscalManualDocumentInput, context: FiscalManualDocumentAuthorization): Promise<FiscalManualDocumentResult> {
    return this.serialize(async () => {
      const { reason, clientActionId } = normalizeFiscalManualVoid(input);
      const process = await this.findProcess(input.tenantId, input.processId);
      await authorizeFiscalManualProcess(input, process, context, "document_not_found");
      const current = await this.findById(input.tenantId, input.processId, input.documentId);
      if (!current) throw new FiscalManualDocumentError(404, "document_not_found");
      if (current.status === "VOIDED") return replayFiscalManualVoid(current, reason);
      const document: FiscalManualDocument = {
        ...current, status: "VOIDED", voidReason: reason, voidClientActionId: clientActionId,
        voidedAt: new Date(input.now), voidedBy: input.actorId, updatedBy: input.actorId, updatedAt: new Date(input.now),
      };
      const entry = voidAudit(input, reason);
      await this.options.writeAudit?.(entry);
      this.audit.push(entry);
      this.documents.set(document.id, document);
      return { document: structuredClone(document), replayed: false };
    });
  }

  async listByProcess(tenantId: string, processId: string, scope?: FiscalManualListScope): Promise<readonly FiscalManualDocument[]> {
    if (scope) {
      await authorizeFiscalManualProcess(
        { tenantId, processId, actorId: scope.actorId }, await this.findProcess(tenantId, processId),
        scope.authorization, "process_not_found",
      );
    }
    return [...this.documents.values()]
      .filter((document) => document.tenantId === tenantId && document.processId === processId)
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime() || right.id.localeCompare(left.id))
      .map((document) => structuredClone(document));
  }

  async findAttachmentTarget(tenantId: string, documentId: string) {
    const note = this.documents.get(documentId);
    return note?.tenantId === tenantId ? { id: note.id, processId: note.processId, status: note.status } : undefined;
  }

  // Compartilha a fila de escrita com a anulação para conferir estado e gravar o arquivo em memória.
  withAttachmentTarget<T>(tenantId: string, documentId: string, write: (status: FiscalManualDocument["status"] | undefined) => Promise<T>) {
    return this.serialize(async () => write((await this.findAttachmentTarget(tenantId, documentId))?.status));
  }

  async findById(tenantId: string, processId: string, documentId: string): Promise<FiscalManualDocument | undefined> {
    const document = this.documents.get(documentId);
    return document?.tenantId === tenantId && document.processId === processId ? structuredClone(document) : undefined;
  }
}
