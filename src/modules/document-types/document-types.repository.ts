import { randomUUID } from "node:crypto";

import type {
  DocumentType,
  CreateDocumentTypeInput,
  ListDocumentTypeInput,
  ListDocumentTypeResult,
  UpdateDocumentTypeInput,
} from "./document-types.types.js";
import { DocumentTypeError } from "./document-types.types.js";

export interface DocumentTypeRepository {
  create(input: CreateDocumentTypeInput): Promise<DocumentType>;
  list(input: ListDocumentTypeInput): Promise<ListDocumentTypeResult>;
  findById(tenantId: string, documentTypeId: string): Promise<DocumentType | undefined>;
  update(input: UpdateDocumentTypeInput): Promise<DocumentType | undefined>;
  reset?(): void;
}

export class InMemoryDocumentTypeRepository implements DocumentTypeRepository {
  private readonly documentTypes = new Map<string, DocumentType>();

  async create(input: CreateDocumentTypeInput): Promise<DocumentType> {
    if (this.hasShortName(input.tenantId, input.shortName)) {
      throw new DocumentTypeError(409, "DOCUMENT_TYPE_CONFLICT", "duplicate_short_name", "A document type with this short name already exists.");
    }

    const now = new Date();
    const documentType: DocumentType = {
      ...input,
      id: randomUUID(),
      isActive: input.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };

    this.documentTypes.set(documentType.id, documentType);
    return documentType;
  }

  async list(input: ListDocumentTypeInput): Promise<ListDocumentTypeResult> {
    const filtered = this.sorted()
      .filter((item) => item.tenantId === input.tenantId)
      .filter((item) => input.isActive === undefined || item.isActive === input.isActive)
      .filter((item) => input.paymentMethod === undefined || item.paymentMethod === input.paymentMethod)
      .filter((item) => matchesSearch(item, input.search));

    return {
      items: filtered.slice(input.offset, input.offset + input.limit),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findById(tenantId: string, documentTypeId: string): Promise<DocumentType | undefined> {
    const documentType = this.documentTypes.get(documentTypeId);
    return documentType?.tenantId === tenantId ? documentType : undefined;
  }

  async update(input: UpdateDocumentTypeInput): Promise<DocumentType | undefined> {
    const current = await this.findById(input.tenantId, input.documentTypeId);
    if (!current) return undefined;

    if (input.shortName !== undefined && input.shortName !== current.shortName && this.hasShortName(input.tenantId, input.shortName)) {
      throw new DocumentTypeError(409, "DOCUMENT_TYPE_CONFLICT", "duplicate_short_name", "A document type with this short name already exists.");
    }

    const updated: DocumentType = {
      ...current,
      ...definedFields(input),
      updatedAt: new Date(),
    };
    this.documentTypes.set(updated.id, updated);
    return updated;
  }

  reset(): void {
    this.documentTypes.clear();
  }

  private hasShortName(tenantId: string, shortName: string): boolean {
    return [...this.documentTypes.values()].some((item) => item.tenantId === tenantId && item.shortName === shortName);
  }

  private sorted(): DocumentType[] {
    return [...this.documentTypes.values()].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
  }
}

function matchesSearch(item: DocumentType, search: string | undefined): boolean {
  if (!search) return true;
  const normalized = search.toLowerCase();
  return [item.name, item.shortName]
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(normalized));
}

function definedFields<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
