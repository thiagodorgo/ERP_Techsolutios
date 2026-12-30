import type { Prisma } from "@prisma/client";
import type { AfterOpenFact } from "./rollback.service.js";

/** Usa somente a confirmação durável. Uma linha SENT histórica sem horário
 * entra na leitura para que a captura recuse a volta, mesmo se criada antes de T0.
 */
export async function readConfirmedImpoundDispatches(
  tx: Prisma.TransactionClient,
  tenantId: string,
  t0: string,
): Promise<readonly AfterOpenFact[]> {
  const rows = await tx.impoundOutboxEvent.findMany({
    where: {
      tenant_id: tenantId,
      status: "SENT",
      OR: [{ confirmed_at: null }, { confirmed_at: { gte: new Date(t0) } }],
    },
    select: { id: true, confirmed_at: true },
  });
  return rows.map(({ id, confirmed_at }) => ({
    kind: "dispatch",
    sourceRef: id,
    confirmedAt: confirmed_at?.toISOString() ?? null,
    confirmed: true,
    cents: 0,
    decision: "KEEP_ERP_CONFIRMED",
  }));
}
