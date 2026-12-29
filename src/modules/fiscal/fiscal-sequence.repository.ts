import type { Prisma } from "@prisma/client";

import { FiscalDocumentError } from "./fiscal-document.types.js";

export type CteSequenceKey = {
  tenantId: string;
  issuerDocument: string;
  series: string;
  environment: string;
};

export async function reserveCteNumberInTx(
  tx: Pick<Prisma.TransactionClient, "$queryRaw">,
  key: CteSequenceKey,
): Promise<number> {
  const [updated] = await tx.$queryRaw<Array<{ next_number: number }>>`
    UPDATE fiscal_sequences
    SET next_number = next_number + 1
    WHERE tenant_id = ${key.tenantId}::uuid AND issuer_document = ${key.issuerDocument}
      AND document_type = 'CTE' AND model = 57
      AND series = ${key.series} AND environment = ${key.environment}
    RETURNING next_number
  `;
  if (!updated) {
    throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_PENDING", "sequence_not_initialized",
      "Confirme a última autorização antes de emitir CT-e.");
  }
  return updated.next_number - 1;
}
