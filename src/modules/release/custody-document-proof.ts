import type { Prisma } from "@prisma/client";

import {
  CUSTODY_DOCUMENT_ENTITY_TYPE,
  isCustodyDocumentType,
  type Attachment,
  type CustodyDocumentType,
} from "../attachments/attachment.types.js";

// As duas conferências comuns a toda saída autorizada por dentro: o documento guardado da própria passagem e as duas
// pessoas. Moram num lugar só: a autorização da liberação usa hoje, e as outras saídas do pátio usam depois. Aqui fica a régua;
// a leitura é do repositório que chama, na transação e na organização dele.

type CustodyDocumentScope = {
  readonly tenantId: string;
  /** A passagem do veículo pelo pátio: documento de outra passagem do mesmo veículo é de outro processo. */
  readonly processId: string;
  readonly types: readonly CustodyDocumentType[];
};

export type StoredCustodyDocument = {
  readonly id: string;
  readonly documentType: CustodyDocumentType;
  readonly uploadedAt: Date;
  readonly uploadedBy?: string;
  /** Presente quando o chamador seleciona `file_name` (a lista da tela); ausente na conferência da gravação. */
  readonly fileName?: string;
};

/** Quem grava já travou o processo: apagar documento de custódia espera a mesma trava. `documentId` confere um só. */
export function storedCustodyDocumentWhere(input: CustodyDocumentScope & { readonly documentId?: string }): Prisma.AttachmentWhereInput {
  return {
    ...(input.documentId ? { id: input.documentId } : {}),
    tenant_id: input.tenantId,
    entity_type: CUSTODY_DOCUMENT_ENTITY_TYPE,
    entity_id: input.processId, // DOCUMENT_OF_THIS_VEHICLE
    status: "stored", deleted_at: null, purge_requested_at: null, // DOCUMENT_STORED_AND_ALIVE
    authorized_releases: { none: { status: { not: "REVOKED" } } }, // DOCUMENT_NOT_USED_BEFORE
  };
}

function readDocumentType(metadata: unknown): string | undefined {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return undefined;
  const documentType = (metadata as Record<string, unknown>).documentType;
  return typeof documentType === "string" ? documentType : undefined;
}

function acceptedType(metadata: unknown, input: Pick<CustodyDocumentScope, "types">): CustodyDocumentType | undefined {
  const documentType = readDocumentType(metadata);
  if (documentType === undefined || !isCustodyDocumentType(documentType)) return undefined;
  return input.types.includes(documentType) // DOCUMENT_OF_RIGHT_TYPE
    ? documentType
    : undefined;
}

type AttachmentProofRow = {
  readonly id: string;
  readonly metadata: unknown;
  readonly uploaded_at: Date;
  readonly uploaded_by: string | null;
};

export const custodyDocumentProofSelect = { id: true, metadata: true, uploaded_at: true, uploaded_by: true } as const;

/** Mesma régua da gravação, mas com o nome do arquivo para a lista da tela. O `where` é o mesmo. */
export const custodyDocumentListSelect = { id: true, metadata: true, uploaded_at: true, uploaded_by: true, file_name: true } as const;

/**
 * As linhas lidas com `storedCustodyDocumentWhere` que são do tipo pedido. A tela oferece por aqui e a gravação confere por
 * aqui: nunca se oferece um documento que a gravação recusa.
 */
export function acceptedCustodyDocuments(
  rows: readonly AttachmentProofRow[],
  input: Pick<CustodyDocumentScope, "types">,
): readonly StoredCustodyDocument[] {
  return rows.flatMap((row) => {
    const documentType = acceptedType(row.metadata, input);
    return documentType ? [{ id: row.id, documentType, uploadedAt: row.uploaded_at, uploadedBy: row.uploaded_by ?? undefined }] : [];
  });
}

/** A MESMA régua de `acceptedCustodyDocuments`, lendo também o nome do arquivo (para a lista da tela). */
export function acceptedCustodyDocumentsWithName(
  rows: readonly (AttachmentProofRow & { readonly file_name?: string | null })[],
  input: Pick<CustodyDocumentScope, "types">,
): readonly StoredCustodyDocument[] {
  return rows.flatMap((row) => {
    const documentType = acceptedType(row.metadata, input);
    return documentType
      ? [{ id: row.id, documentType, uploadedAt: row.uploaded_at, uploadedBy: row.uploaded_by ?? undefined, fileName: row.file_name ?? undefined }]
      : [];
  });
}

/** Qualquer conferência do sistema antigo registrada pela pessoa neste processo, mesmo já corrigida por outra. */
export function legacyCheckByWhere(
  input: { readonly tenantId: string; readonly processId: string; readonly userId: string },
): Prisma.LegacyBilledPeriodCheckWhereInput {
  return { tenant_id: input.tenantId, impound_process_id: input.processId, checked_by: input.userId };
}

/** A mesma régua sobre a lista em memória (desenvolvimento e teste). `usedIds`: documentos que já sustentam outra autorização. */
export function selectStoredCustodyDocuments(
  attachments: readonly Attachment[],
  input: CustodyDocumentScope,
  usedIds: ReadonlySet<string>,
): readonly StoredCustodyDocument[] {
  return attachments.flatMap((row) => {
    const mine = row.tenantId === input.tenantId && row.entityType === CUSTODY_DOCUMENT_ENTITY_TYPE && row.entityId === input.processId;
    if (!mine || row.status !== "stored" || row.deletedAt || row.purgeRequestedAt || usedIds.has(row.id)) return [];
    const documentType = acceptedType(row.metadata, input);
    return documentType ? [{ id: row.id, documentType, uploadedAt: row.uploadedAt, uploadedBy: row.uploadedBy, fileName: row.fileName }] : [];
  });
}
