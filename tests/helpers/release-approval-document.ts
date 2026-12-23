import type { PrismaClient } from "@prisma/client";

import type { CustodyDocumentType } from "../../src/modules/attachments/attachment.types.js";

/**
 * Arranjo de toda suíte que autoriza a saída por dentro: guarda o documento desta passagem e devolve o campo do pedido.
 * Sem `client`, no repositório de anexos em memória do runtime; com `client`, no banco dele.
 */
export async function attachReleaseDocument(
  actor: { readonly tenantId: string },
  processId: string,
  client?: Pick<PrismaClient, "attachment">,
  documentType: CustodyDocumentType = "oficio",
): Promise<{ readonly document_id: string }> {
  if (client) {
    const row = await client.attachment.create({
      data: {
        tenant_id: actor.tenantId, entity_type: "custody_document", entity_id: processId,
        file_url: "local://documento-de-liberacao", status: "stored", metadata: { documentType },
      },
      select: { id: true },
    });
    return { document_id: row.id };
  }
  const { getMemoryAttachmentRepositoryForTests } = await import("../../src/modules/attachments/attachment.service.js");
  const attachment = await getMemoryAttachmentRepositoryForTests().createAttachment({
    tenantId: actor.tenantId, entityType: "custody_document", entityId: processId,
    fileUrl: "local://documento-de-liberacao", status: "stored", metadata: { documentType },
  });
  return { document_id: attachment!.id };
}
