import { randomUUID } from "node:crypto";

import type { PrismaClient } from "@prisma/client";

import { getMemoryYardRepositoryForTests } from "../../src/modules/yard/yard.service.js";

// B-PATIO-FILIAL-OBRIGATORIA — todo pátio tem filial. Sementes de teste:
// - `seedMemoryFilial`: registra uma filial (tipo Filial, ativa por padrão) no repositório de pátio em memória e
//   devolve o id. Chamar DEPOIS de `resetYardRuntimeForTests()`, que zera as filiais registradas.
// - `insertFilialSql`: cria uma filial da MESMA organização no Postgres (superusuário do teste) e devolve o id.
//   Nada de id fixo compartilhado entre organizações.

export function seedMemoryFilial(
  tenantId: string,
  overrides: { readonly kind?: string; readonly status?: string } = {},
): string {
  const id = randomUUID();
  getMemoryYardRepositoryForTests().registerBranchForTests(tenantId, {
    id,
    kind: overrides.kind ?? "FILIAL",
    status: overrides.status ?? "active",
  });
  return id;
}

export async function insertFilialSql(
  client: PrismaClient,
  tenantId: string,
  overrides: { readonly kind?: string; readonly status?: string; readonly name?: string } = {},
): Promise<string> {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
  const branch = await client.branch.create({
    data: {
      tenant_id: tenantId,
      name: overrides.name ?? `Filial ${suffix}`,
      code: `FIL-${suffix}`,
      kind: overrides.kind ?? "FILIAL",
      status: overrides.status ?? "active",
    },
    select: { id: true },
  });
  return branch.id;
}
