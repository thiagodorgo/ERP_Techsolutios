import { randomUUID } from "node:crypto";

import type { ListReferenceDocumentsInput, ListReferenceDocumentsResult, ReferenceDocument } from "./reference-document.types.js";

export interface ReferenceDocumentRepository {
  list(input: ListReferenceDocumentsInput): Promise<ListReferenceDocumentsResult>;
  findVisible(tenantId: string, documentId: string): Promise<ReferenceDocument | undefined>;
  // Só para testes do bloco: povoar o catálogo estático em memória (a carga real vem do acervo/M14).
  seed?(input: {
    readonly tenantId: string | null;
    readonly title: string;
    readonly version: string;
    readonly documentDate: Date | null;
    readonly archiveRef: string;
    readonly isActive?: boolean;
  }): Promise<ReferenceDocument>;
  reset?(): void;
}

type StoredDocument = {
  id: string;
  tenantId: string | null;
  title: string;
  version: string;
  documentDate: Date | null;
  archiveRef: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export class InMemoryReferenceDocumentRepository implements ReferenceDocumentRepository {
  private readonly items = new Map<string, StoredDocument>();

  async list(input: ListReferenceDocumentsInput): Promise<ListReferenceDocumentsResult> {
    const filtered = [...this.items.values()]
      .filter((item) => item.tenantId === null || item.tenantId === input.tenantId)
      .filter((item) => input.isActive === undefined || item.isActive === input.isActive)
      .filter((item) => matchesSearch(item, input.search))
      .sort((a, b) => a.title.localeCompare(b.title));

    return {
      items: filtered.slice(input.offset, input.offset + input.limit).map((item) => this.toDocument(item)),
      total: filtered.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  async findVisible(tenantId: string, documentId: string): Promise<ReferenceDocument | undefined> {
    const stored = this.items.get(documentId);
    if (!stored) return undefined;
    if (stored.tenantId !== null && stored.tenantId !== tenantId) return undefined;
    return this.toDocument(stored);
  }

  async seed(input: {
    readonly tenantId: string | null;
    readonly title: string;
    readonly version: string;
    readonly documentDate: Date | null;
    readonly archiveRef: string;
    readonly isActive?: boolean;
  }): Promise<ReferenceDocument> {
    const now = new Date();
    const stored: StoredDocument = {
      id: randomUUID(),
      tenantId: input.tenantId,
      title: input.title,
      version: input.version,
      documentDate: input.documentDate,
      archiveRef: input.archiveRef,
      isActive: input.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };
    this.items.set(stored.id, stored);
    return this.toDocument(stored);
  }

  reset(): void {
    this.items.clear();
  }

  private toDocument(stored: StoredDocument): ReferenceDocument {
    return {
      id: stored.id,
      tenantId: stored.tenantId,
      title: stored.title,
      version: stored.version,
      documentDate: stored.documentDate,
      archiveRef: stored.archiveRef,
      isActive: stored.isActive,
      createdAt: stored.createdAt,
      updatedAt: stored.updatedAt,
    };
  }
}

function matchesSearch(item: StoredDocument, search: string | undefined): boolean {
  if (!search) return true;
  const needle = search.toLowerCase();
  return item.title.toLowerCase().includes(needle) || item.version.toLowerCase().includes(needle);
}