// B-LEG-M12-10 — Manuais. Documentos ESTÁTICOS do acervo (decisão 4 = C): somente leitura,
// sem biblioteca gerenciável. A tela lista título, versão e data do documento.

export type ReferenceDocumentItem = {
  readonly id: string;
  readonly title: string;
  readonly version: string;
  readonly documentDate: string | null;
  // Referência do documento no acervo (M14); nunca exposta como storage key/bucket/path.
  readonly archiveRef: string;
  readonly isGlobal: boolean;
  readonly isActive: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type ReferenceDocumentPagination = {
  readonly limit: number;
  readonly offset: number;
  readonly total: number;
};

export type ReferenceDocumentSource = "api" | "mock" | "fallback";

export type ReferenceDocumentData = {
  readonly items: ReferenceDocumentItem[];
  readonly pagination: ReferenceDocumentPagination;
  readonly source: ReferenceDocumentSource;
  readonly fallbackReason?: string;
};

export type ReferenceDocumentActiveFilter = "all" | "active" | "inactive";

export type ReferenceDocumentFilters = {
  readonly search: string;
  readonly isActive: ReferenceDocumentActiveFilter;
  readonly limit?: number;
};

export type ReferenceDocumentApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};
