import { env } from "../../../config/env.js";
import { InMemoryReferenceDocumentRepository, type ReferenceDocumentRepository } from "./reference-document.repository.js";
import type {
  ListReferenceDocumentsInput,
  ListReferenceDocumentsResult,
  ReferenceDocument,
  ReferenceDocumentActorContext,
} from "./reference-document.types.js";
import { ReferenceDocumentError } from "./reference-document.types.js";
import { parseLimit, parseOffset, parseOptionalSearch, parseRequiredUuid, readOptionalBoolean } from "./reference-document.validators.js";

type RawRecord = Record<string, unknown>;

export class ReferenceDocumentService {
  constructor(private readonly repository: ReferenceDocumentRepository) {}

  async list(actor: ReferenceDocumentActorContext, query: RawRecord): Promise<ListReferenceDocumentsResult> {
    const input: ListReferenceDocumentsInput = {
      tenantId: actor.tenantId,
      search: parseOptionalSearch(query.search),
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };
    return this.repository.list(input);
  }

  async get(actor: ReferenceDocumentActorContext, documentId: string): Promise<ReferenceDocument> {
    const document = await this.repository.findVisible(actor.tenantId, parseRequiredUuid(documentId, "documentId"));
    if (!document) {
      throw new ReferenceDocumentError(404, "REFERENCE_DOCUMENT_NOT_FOUND", "not_found", "Reference document was not found.");
    }
    return document;
  }
}

const memoryRepository = new InMemoryReferenceDocumentRepository();
let defaultServicePromise: Promise<ReferenceDocumentService> | undefined;

export function createMemoryReferenceDocumentService(): ReferenceDocumentService {
  return new ReferenceDocumentService(memoryRepository);
}

export function getMemoryReferenceDocumentRepositoryForTests(): InMemoryReferenceDocumentRepository {
  return memoryRepository;
}

export async function createDefaultReferenceDocumentService(): Promise<ReferenceDocumentService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryReferenceDocumentService();
  }
  defaultServicePromise ??= createPrismaReferenceDocumentService();
  return defaultServicePromise;
}

export function resetReferenceDocumentRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaReferenceDocumentService(): Promise<ReferenceDocumentService> {
  const { createPrismaReferenceDocumentRepository } = await import("./reference-document-prisma.repository.js");
  const repository = await createPrismaReferenceDocumentRepository();
  return new ReferenceDocumentService(repository);
}