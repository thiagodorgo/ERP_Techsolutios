import type { Prisma } from "@prisma/client";

import { ImpoundError } from "./impound.types.js";

/** A transação do chamador já travou o processo antes de verificar a troca aberta. */
export async function assertNoOpenYardTransferTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processId: string,
): Promise<void> {
  const open = await tx.yardTransfer.findFirst({
    where: { tenant_id: tenantId, process_id: processId, status: "IN_TRANSIT" },
    select: { id: true },
  });
  if (open) {
    throw new ImpoundError(409, "IMPOUND_CONFLICT", "yard_transfer_in_transit", "O veículo está em remoção entre pátios; confirme a chegada ou cancele a troca.");
  }
}
