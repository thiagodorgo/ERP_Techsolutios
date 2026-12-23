import type { PrismaClient } from "@prisma/client";

/**
 * B-SEG-OS-PATIO — a pessoa passa a ver a empresa inteira, se ainda não tiver acesso gravado. Para as suítes que mexem em OS
 * sem pátio: só quem vê a empresa inteira a lê e a altera.
 */
export async function concederEmpresaInteira(client: PrismaClient, tenantId: string, ...userIds: readonly string[]): Promise<void> {
  for (const id of userIds) {
    if ((await client.userAccessScope.count({ where: { tenant_id: tenantId, user_id: id } })) > 0) continue;
    await client.userAccessScope.create({ data: { tenant_id: tenantId, user_id: id, scope_type: "ORGANIZATION", created_by: id, updated_by: id } });
  }
}
