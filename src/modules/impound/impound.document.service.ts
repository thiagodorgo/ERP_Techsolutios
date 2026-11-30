import { env } from "../../config/env.js";
import { InMemoryImpoundDocumentRepository, type ImpoundDocumentRepository } from "./impound.document.repository.js";
import { ImpoundDocumentError, assertSafeDocumentPayload, isImpoundDocumentType, type ImpoundProcessDocument } from "./impound.document.types.js";
import { deriveImpoundQrKey, signImpoundQrCode, verifyImpoundQrCode } from "./impound.qr-code.js";
import type { ImpoundActorContext } from "./impound.types.js";
import { assertNonEmptyString, parseRequiredUuid } from "./impound.validators.js";

type RawRecord = Record<string, unknown>;

export class ImpoundDocumentService {
  constructor(private readonly repository: ImpoundDocumentRepository) {}

  // ── Documentos versionados ────────────────────────────────────────────────────────────────────────────────
  async listDocuments(actor: ImpoundActorContext, processId: string): Promise<readonly ImpoundProcessDocument[]> {
    const validProcessId = await this.requireProcess(actor, processId);
    return this.repository.listDocumentsForProcess(actor.tenantId, validProcessId);
  }

  async getDocument(actor: ImpoundActorContext, processId: string, documentId: string): Promise<ImpoundProcessDocument> {
    const validProcessId = await this.requireProcess(actor, processId);
    const validDocumentId = parseRequiredUuid(documentId, "documentId");
    const document = await this.repository.findLatestByDocumentId(actor.tenantId, validProcessId, validDocumentId);
    if (!document) {
      throw new ImpoundDocumentError(404, "IMPOUND_DOCUMENT_NOT_FOUND", "document_not_found", "Document was not found for this process.");
    }
    return document;
  }

  async listDocumentVersions(actor: ImpoundActorContext, processId: string, documentId: string): Promise<readonly ImpoundProcessDocument[]> {
    const validProcessId = await this.requireProcess(actor, processId);
    const validDocumentId = parseRequiredUuid(documentId, "documentId");
    return this.repository.listVersionsByDocumentId(actor.tenantId, validProcessId, validDocumentId);
  }

  async createDocument(actor: ImpoundActorContext, processId: string, body: RawRecord): Promise<ImpoundProcessDocument> {
    const validProcessId = await this.requireProcess(actor, processId);
    const documentType = parseDocumentType(body.documentType);
    const title = assertNonEmptyString(body.title, "title", 200);
    const payload = assertSafeDocumentPayload(body.payload);

    return this.repository.createDocument({
      tenantId: actor.tenantId,
      processId: validProcessId,
      documentType,
      title,
      payload,
      issuedBy: actor.userId,
    });
  }

  async createDocumentVersion(actor: ImpoundActorContext, processId: string, documentId: string, body: RawRecord): Promise<ImpoundProcessDocument> {
    const validProcessId = await this.requireProcess(actor, processId);
    const validDocumentId = parseRequiredUuid(documentId, "documentId");

    const head = await this.repository.findLatestByDocumentId(actor.tenantId, validProcessId, validDocumentId);
    if (!head) {
      throw new ImpoundDocumentError(404, "IMPOUND_DOCUMENT_NOT_FOUND", "document_not_found", "Document was not found for this process.");
    }

    // Imutabilidade na prática: nunca UPDATE — correção é uma NOVA versão com motivo escrito obrigatório.
    const reason = assertNonEmptyString(body.reason, "reason", 500);
    const payload = assertSafeDocumentPayload(body.payload);

    return this.repository.createDocumentVersion(
      {
        tenantId: actor.tenantId,
        processId: validProcessId,
        documentId: validDocumentId,
        documentType: head.documentType,
        title: head.title,
        payload,
        reason,
        issuedBy: actor.userId,
      },
      head.version + 1,
    );
  }

  // ── Etiqueta QR assinada e opaca ───────────────────────────────────────────────────────────────────────────
  async issueQrCode(actor: ImpoundActorContext, processId: string): Promise<string> {
    const validProcessId = await this.requireProcess(actor, processId);
    return signImpoundQrCode(deriveImpoundQrKey(env.PORTAL_LOG_SECRET), validProcessId);
  }

  async resolveQrCode(actor: ImpoundActorContext, code: string): Promise<string> {
    const processId = verifyImpoundQrCode(deriveImpoundQrKey(env.PORTAL_LOG_SECRET), code);
    if (!processId) {
      throw new ImpoundDocumentError(404, "IMPOUND_QR_INVALID", "qr_invalid", "QR code is invalid or was not issued by this server.");
    }
    // O processId decodificado pertence ao tenant do ator? Fora dele → 404 (nunca vaza existência cross-tenant).
    const exists = await this.repository.processExists(actor.tenantId, processId);
    if (!exists) {
      throw new ImpoundDocumentError(404, "IMPOUND_QR_NOT_FOUND", "qr_process_not_found", "QR code does not match any custody process in this organization.");
    }
    return processId;
  }

  private async requireProcess(actor: ImpoundActorContext, processId: string): Promise<string> {
    const validProcessId = parseRequiredUuid(processId, "processId");
    const exists = await this.repository.processExists(actor.tenantId, validProcessId);
    if (!exists) {
      throw new ImpoundDocumentError(404, "IMPOUND_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    return validProcessId;
  }
}

function parseDocumentType(value: unknown) {
  if (!isImpoundDocumentType(value)) {
    throw new ImpoundDocumentError(400, "IMPOUND_DOCUMENT_INVALID", "invalid_document_type", "documentType is not allowed.");
  }
  return value;
}

const memoryRepository = new InMemoryImpoundDocumentRepository();
let defaultServicePromise: Promise<ImpoundDocumentService> | undefined;

export function createMemoryImpoundDocumentService(): ImpoundDocumentService {
  return new ImpoundDocumentService(memoryRepository);
}

export function getMemoryImpoundDocumentRepositoryForTests(): InMemoryImpoundDocumentRepository {
  return memoryRepository;
}

export async function createDefaultImpoundDocumentService(): Promise<ImpoundDocumentService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryImpoundDocumentService();
  }
  defaultServicePromise ??= createPrismaImpoundDocumentService();
  return defaultServicePromise;
}

export function resetImpoundDocumentRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaImpoundDocumentService(): Promise<ImpoundDocumentService> {
  const { createPrismaImpoundDocumentRepository } = await import("./impound.document-prisma.repository.js");
  return new ImpoundDocumentService(await createPrismaImpoundDocumentRepository());
}
