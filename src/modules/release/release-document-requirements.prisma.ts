import type { Prisma, PrismaClient } from "@prisma/client";

import {
  custodyDocumentRequirementRule,
} from "./release-document-requirements.js";
import {
  CUSTODY_DOCUMENT_ENTITY_TYPE,
  CUSTODY_DOCUMENT_TYPES,
  type CustodyDocumentType,
} from "../attachments/attachment.types.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

type SyncInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly releaseId?: string;
  readonly documentTypes?: readonly CustodyDocumentType[];
};

export async function syncCustodyDocumentReleaseRequirements(
  client: PrismaExecutor,
  input: SyncInput,
): Promise<void> {
  const releaseId = input.releaseId ?? (await findActiveReleaseId(client, input.tenantId, input.processId));
  if (!releaseId) return;

  for (const documentType of input.documentTypes ?? CUSTODY_DOCUMENT_TYPES) {
    const rule = custodyDocumentRequirementRule(documentType);
    if (rule.mode === "none") continue;

    const activeDocument = await client.attachment.findFirst({
      where: {
        tenant_id: input.tenantId,
        entity_type: CUSTODY_DOCUMENT_ENTITY_TYPE,
        entity_id: input.processId,
        deleted_at: null,
        purge_requested_at: null,
        status: "stored",
        metadata: { path: ["documentType"], equals: documentType },
      },
      orderBy: [{ created_at: "desc" }, { id: "desc" }],
      select: { id: true, uploaded_by: true, uploaded_at: true },
    });

    if (rule.mode === "satisfies") {
      await client.releaseRequirementCheck.updateMany({
        where: {
          tenant_id: input.tenantId,
          release_id: releaseId,
          code: rule.requirementCode,
        },
        data: activeDocument
          ? {
              satisfied: true,
              attachment_id: activeDocument.id,
              checked_by: activeDocument.uploaded_by,
              checked_at: activeDocument.uploaded_at,
            }
          : {
              satisfied: false,
              attachment_id: null,
              checked_by: null,
              checked_at: null,
            },
      });
      continue;
    }

    // Procuração complementa a identificação de quem retira, mas nunca satisfaz OWNER_ID sozinha.
    // Só substitui evidência que este sincronizador vinculou ou preenche um requisito sem documento.
    await client.releaseRequirementCheck.updateMany({
      where: {
        tenant_id: input.tenantId,
        release_id: releaseId,
        code: rule.requirementCode,
        satisfied: false,
        OR: [{ attachment_id: null }, { owner_id_attachment_automatic: true }],
      },
      data: {
        attachment_id: activeDocument?.id ?? null,
        owner_id_attachment_automatic: activeDocument ? true : null,
      },
    });
  }
}

async function findActiveReleaseId(
  client: PrismaExecutor,
  tenantId: string,
  processId: string,
): Promise<string | undefined> {
  const release = await client.impoundRelease.findFirst({
    where: {
      tenant_id: tenantId,
      process_id: processId,
      status: { in: ["IN_PROGRESS", "AUTHORIZED"] },
    },
    orderBy: [{ created_at: "desc" }],
    select: { id: true },
  });
  return release?.id;
}
