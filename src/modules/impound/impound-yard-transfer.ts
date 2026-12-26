import { Prisma } from "@prisma/client";

import { ImpoundError } from "./impound.types.js";

// Fragmento correlacionado: o processo chamador precisa usar o alias ip.
// Somente uma troca recebida comprova a entrada em outro pátio; reservas e cancelamentos não contam.
export const ENTRY_YARD_ID_SQL = Prisma.sql`COALESCE((
  SELECT yt.from_yard_id FROM yard_transfers yt
  WHERE yt.tenant_id = ip.tenant_id AND yt.process_id = ip.id AND yt.status = 'RECEIVED'
  ORDER BY yt.closed_at ASC, yt.id ASC LIMIT 1
), ip.yard_id)`;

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
