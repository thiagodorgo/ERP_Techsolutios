import type { Prisma } from "@prisma/client";

// Serializa os escritores de contato vigente da mesma pessoa sob o contexto do tenant.
export async function lockPartyTx(tx: Prisma.TransactionClient, tenantId: string, partyId: string): Promise<void> {
  await tx.$queryRaw`SELECT p.id FROM parties p WHERE p.tenant_id = ${tenantId}::uuid AND p.id = ${partyId}::uuid FOR UPDATE`;
}
