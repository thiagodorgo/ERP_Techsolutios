import type { PrismaClient } from "@prisma/client";

/** Para o serviço de OS montado à mão no teste: a pessoa vê a empresa inteira. Sem esta referência, com banco, ele responde 503. */
export const ALCANCE_DA_EMPRESA_INTEIRA = async () => ({
  scope: { organizationWide: true, branchIds: new Set<string>(), yardIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() },
  recorded: true,
});

/** Para o serviço montado à mão com leitor de alcance: a pessoa vê a empresa inteira. */
export const LEITOR_DA_EMPRESA_INTEIRA = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };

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
