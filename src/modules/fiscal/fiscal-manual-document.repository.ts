import { createHash, randomUUID } from "node:crypto";
import { fiscalMembershipDay } from "./fiscal-prisma.repository.js";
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

export interface FiscalManualDocumentRepository {
  register(input: RegisterFiscalManualDocumentInput, context: FiscalManualDocumentAuthorization): Promise<FiscalManualDocumentResult>;
  void(input: VoidFiscalManualDocumentInput, context: FiscalManualDocumentAuthorization): Promise<FiscalManualDocumentResult>;
  listByProcess(tenantId: string, processId: string): Promise<readonly FiscalManualDocument[]>;
  findById(tenantId: string, processId: string, documentId: string): Promise<FiscalManualDocument | undefined>;
}

export type ManualFiscalProcess = {
  readonly id: string;
  readonly tenantId: string;
  readonly yardId: string | null;
  readonly status: string;
};

type NormalizedRegistration = RegisterFiscalManualDocumentInput & {
  readonly accessKey: string | null;
  readonly documentUrl: string | null;
  readonly notes: string | null;
};

type MemoryOptions = {
  readonly processes: readonly ManualFiscalProcess[];
  readonly issuedDocuments?: readonly {
    readonly tenantId: string;
    readonly accessKey: string | null;
    readonly status: string;
  }[];
  readonly writeAudit?: (audit: FiscalManualDocumentAudit) => Promise<void>;
};

const control = /\p{Cc}|\p{Cf}/u;
const credentialQueryName = /^(token|key|senha|secret|api_key|authorization|credential)$/i;

function auditText(raw: string, minimum: number, maximum: number, missing: string): string {
  const value = raw?.trim() ?? "";
  const length = Array.from(value).length;
  if (length < minimum || length > maximum || control.test(value)) {
    throw new FiscalManualDocumentError(422, missing);
  }
  if (/\p{Nd}{11}/u.test(value.replace(/[.\-/\p{Zs}]/gu, "")) || /@|http|www\./i.test(value)) {
    throw new FiscalManualDocumentError(422, "justification_sensitive");
  }
  return value;
}

function normalizeClientActionId(raw: string): string {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (value.length < 8 || value.length > 128 || control.test(value)) {
    throw new FiscalManualDocumentError(400, "client_action_id_required");
  }
  return value;
}

function validateAccessKey(accessKey: string): void {
  if (!/^[0-9]{44}$/.test(accessKey)) throw new FiscalManualDocumentError(422, "access_key_invalid");
  let sum = 0;
  for (let offset = 0; offset < 43; offset += 1) {
    sum += Number(accessKey[42 - offset]) * (2 + (offset % 8));
  }
  const remainder = sum % 11;
  if (Number(accessKey[43]) !== (remainder < 2 ? 0 : 11 - remainder)) {
    throw new FiscalManualDocumentError(422, "access_key_check_digit");
  }
}

function validateDocumentUrl(documentUrl: string): void {
  const url = URL.canParse(documentUrl) ? new URL(documentUrl) : undefined;
  if (!url || !documentUrl.startsWith("https://") || documentUrl.length > 2048 ||
      !url.hostname.endsWith(".gov.br") || control.test(documentUrl) || documentUrl.includes("\\")) {
    throw new FiscalManualDocumentError(422, "url_not_allowed");
  }
  const authority = documentUrl.slice("https://".length).split(/[/?#]/, 1)[0];
  if (authority.includes("@") || [...url.searchParams.keys()].some((key) => credentialQueryName.test(key))) {
    throw new FiscalManualDocumentError(422, "credential_in_url");
  }
}

export function normalizeFiscalManualRegistration(input: RegisterFiscalManualDocumentInput): NormalizedRegistration {
  const clientActionId = normalizeClientActionId(input.clientActionId);
  const justification = auditText(input.justification, 10, 500, "justification_required");
  if (input.documentType !== "NFSE" && input.documentType !== "CTE") {
    throw new FiscalManualDocumentError(400, "invalid_enum");
  }
  const documentNumber = input.documentNumber?.trim();
  if (!/^[0-9]{1,20}$/.test(documentNumber ?? "")) {
    throw new FiscalManualDocumentError(422, "document_number_invalid");
  }
  const issueDate = new Date(input.issueDate + "T00:00:00.000Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.issueDate) || !Number.isFinite(issueDate.getTime()) ||
      issueDate.toISOString().slice(0, 10) !== input.issueDate || input.issueDate < "2000-01-01") {
    throw new FiscalManualDocumentError(422, "issue_date_invalid");
  }
  if (issueDate > fiscalMembershipDay(input.now)) {
    throw new FiscalManualDocumentError(422, "issue_date_future");
  }
  const accessKey = input.accessKey?.replace(/[. ]/g, "") || null;
  const documentUrl = input.documentUrl?.trim() || null;
  if ((accessKey === null) === (documentUrl === null)) {
    throw new FiscalManualDocumentError(422, "key_or_url_required");
  }
  if (accessKey !== null) validateAccessKey(accessKey);
  if (documentUrl !== null) validateDocumentUrl(documentUrl);
  const notes = input.notes?.trim() || null;
  if (notes !== null && (Array.from(notes).length > 200 || control.test(notes))) {
    throw new FiscalManualDocumentError(422, "notes_too_long");
  }
  return { ...input, clientActionId, documentNumber, accessKey, documentUrl, notes, justification };
}

export function normalizeFiscalManualVoid(input: VoidFiscalManualDocumentInput): { clientActionId: string; reason: string } {
  return {
    clientActionId: normalizeClientActionId(input.clientActionId),
    reason: auditText(input.reason, 5, 200, "void_reason_required"),
  };
}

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

  private findProcess(tenantId: string, processId: string): ManualFiscalProcess | undefined {
    return this.options.processes.find((process) => process.tenantId === tenantId && process.id === processId);
  }

  async register(raw: RegisterFiscalManualDocumentInput, context: FiscalManualDocumentAuthorization): Promise<FiscalManualDocumentResult> {
    return this.serialize(async () => {
      const input = normalizeFiscalManualRegistration(raw);
      const process = this.findProcess(input.tenantId, input.processId);
      const yardId = await authorizeFiscalManualProcess(input, process, context, "process_not_found");
      const digest = manualFiscalPayloadDigest(input);
      const rows = [...this.documents.values()].filter((row) => row.tenantId === input.tenantId);
      const existing = rows.find((row) => row.actorId === input.actorId && row.clientActionId === input.clientActionId);
      if (existing) return replayFiscalManualRegistration(structuredClone(existing), digest);
      const active = rows.filter((row) => row.status === "REGISTERED");
      const accessKey = input.accessKey;
      const issuedUsesAccessKey = accessKey !== null && this.options.issuedDocuments?.some((row) =>
        row.tenantId === input.tenantId && row.accessKey === accessKey && row.status !== "CANCELLED");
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
      const process = this.findProcess(input.tenantId, input.processId);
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

  async listByProcess(tenantId: string, processId: string): Promise<readonly FiscalManualDocument[]> {
    return [...this.documents.values()]
      .filter((document) => document.tenantId === tenantId && document.processId === processId)
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime() || right.id.localeCompare(left.id))
      .map((document) => structuredClone(document));
  }

  async findById(tenantId: string, processId: string, documentId: string): Promise<FiscalManualDocument | undefined> {
    const document = this.documents.get(documentId);
    return document?.tenantId === tenantId && document.processId === processId ? structuredClone(document) : undefined;
  }
}
