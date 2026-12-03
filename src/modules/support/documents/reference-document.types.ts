import type { Permission, Role } from "../../core-saas/permissions/catalog.js";

export type ReferenceDocumentActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

export type ReferenceDocument = {
  readonly id: string;
  // null = documento global (o mesmo manual vale para todas as organizações).
  readonly tenantId: string | null;
  readonly title: string;
  readonly version: string;
  readonly documentDate: Date | null;
  // Aponta o documento/registro no ACERVO (M14), nunca uma storage key.
  readonly archiveRef: string;
  readonly isActive: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type ListReferenceDocumentsInput = {
  readonly tenantId: string;
  readonly search?: string;
  readonly isActive?: boolean;
  readonly limit: number;
  readonly offset: number;
};

export type ListReferenceDocumentsResult = {
  readonly items: readonly ReferenceDocument[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export class ReferenceDocumentError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "ReferenceDocumentError";
  }
}