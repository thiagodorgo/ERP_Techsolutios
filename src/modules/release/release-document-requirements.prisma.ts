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

    // Atualiza apenas projeções anteriores ou requisitos que ainda não têm anexo.
    const where = {
      tenant_id: input.tenantId,
      release_id: releaseId,
      code: rule.requirementCode,
      OR: [{ attachment_id: null }, { attachment_automatic: true }],
    };
    const link = {
      attachment_id: activeDocument?.id ?? null,
      attachment_automatic: activeDocument ? true : null,
    };

    if (rule.mode === "satisfies") {
      await client.releaseRequirementCheck.updateMany({
        where,
        data: {
          ...link,
          satisfied: activeDocument !== null,
          checked_by: activeDocument?.uploaded_by ?? null,
          checked_at: activeDocument?.uploaded_at ?? null,
        },
      });
      continue;
    }

    // Procuração complementa a identificação de quem retira, mas nunca satisfaz OWNER_ID sozinha.
    await client.releaseRequirementCheck.updateMany({
      where: { ...where, satisfied: false },
      data: link,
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
