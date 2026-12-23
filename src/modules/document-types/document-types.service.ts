import { env } from "../../config/env.js";
import {
  InMemoryDocumentTypeRepository,
  type DocumentTypeRepository,
} from "./document-types.repository.js";
import type {
  DocumentType,
  DocumentTypeActorContext,
  ListDocumentTypeInput,
  ListDocumentTypeResult,
  UpdateDocumentTypeInput,
} from "./document-types.types.js";
import { DocumentTypeError } from "./document-types.types.js";
import {
  parseLimit,
  parseName,
  parseOffset,
  parseOptionalCode,
  parseOptionalPaymentMethod,
  parseOptionalSearch,
  parsePaymentMethod,
  parseRequiredUuid,
  parseShortName,
  readOptionalBoolean,
} from "./document-types.validators.js";

type RawRecord = Record<string, unknown>;

export class DocumentTypeService {
  constructor(private readonly repository: DocumentTypeRepository) {}

  async list(actor: DocumentTypeActorContext, query: RawRecord): Promise<ListDocumentTypeResult> {
    const input: ListDocumentTypeInput = {
      tenantId: actor.tenantId,
      isActive: readOptionalBoolean(query.is_active ?? query.isActive),
      paymentMethod: parseOptionalPaymentMethod(query.payment_method ?? query.paymentMethod),
      search: parseOptionalSearch(query.search),
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };
    return this.repository.list(input);
  }

  async create(actor: DocumentTypeActorContext, body: RawRecord): Promise<DocumentType> {
    // Tenant vem SEMPRE do ator autenticado; tenant_id no body é ignorado.
    return this.repository.create({
      tenantId: actor.tenantId,
      code: parseOptionalCode(body.code),
      name: parseName(body.name),
      shortName: parseShortName(body.short_name ?? body.shortName),
      paymentMethod: parsePaymentMethod(body.payment_method ?? body.paymentMethod),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive) ?? true,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });
  }

  async get(actor: DocumentTypeActorContext, documentTypeId: string): Promise<DocumentType> {
    const item = await this.repository.findById(actor.tenantId, parseRequiredUuid(documentTypeId, "documentTypeId"));
    if (!item) {
      throw new DocumentTypeError(404, "DOCUMENT_TYPE_NOT_FOUND", "not_found", "Document type was not found.");
    }
    return item;
  }

  async update(actor: DocumentTypeActorContext, documentTypeId: string, body: RawRecord): Promise<DocumentType> {
    const input: UpdateDocumentTypeInput = {
      tenantId: actor.tenantId,
      documentTypeId: parseRequiredUuid(documentTypeId, "documentTypeId"),
      code: parseOptionalCode(body.code),
      name: body.name === undefined ? undefined : parseName(body.name),
      shortName: body.short_name === undefined && body.shortName === undefined ? undefined : parseShortName(body.short_name ?? body.shortName),
      paymentMethod: parseOptionalPaymentMethod(body.payment_method ?? body.paymentMethod),
      isActive: readOptionalBoolean(body.is_active ?? body.isActive),
      updatedBy: actor.userId,
    };
    const updated = await this.repository.update(input);
    if (!updated) {
      throw new DocumentTypeError(404, "DOCUMENT_TYPE_NOT_FOUND", "not_found", "Document type was not found.");
    }
    return updated;
  }
}

const memoryRepository = new InMemoryDocumentTypeRepository();
let defaultServicePromise: Promise<DocumentTypeService> | undefined;

export function createMemoryDocumentTypeService(): DocumentTypeService {
  return new DocumentTypeService(memoryRepository);
}

export function getMemoryDocumentTypeRepositoryForTests(): InMemoryDocumentTypeRepository {
  return memoryRepository;
}

export async function createDefaultDocumentTypeService(): Promise<DocumentTypeService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryDocumentTypeService();
  }
  defaultServicePromise ??= createPrismaDocumentTypeService();
  return defaultServicePromise;
}

export function resetDocumentTypeRuntimeForTests(): void {
  memoryRepository.reset();
  defaultServicePromise = undefined;
}

async function createPrismaDocumentTypeService(): Promise<DocumentTypeService> {
  const { createPrismaDocumentTypeRepository } = await import("./document-types-prisma.repository.js");
  const repository = await createPrismaDocumentTypeRepository();
  return new DocumentTypeService(repository);
}
