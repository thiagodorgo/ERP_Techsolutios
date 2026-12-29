import { randomUUID } from "node:crypto";

import type { PrismaClient } from "@prisma/client";

// Este auxiliar pode ser importado antes de os testes de banco configurarem o ambiente.
// A filial pertence à organização informada e recebe um código único para cada teste.
export async function insertFilialSql(
  client: Pick<PrismaClient, "branch">,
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

/**
 * F16 — grupo, conta, município, CEP e fuso que todo pátio novo exige (422 `yard_incomplete`), para os testes que tratam
 * de outro assunto. Em camelCase de propósito: o que o corpo do teste trouxer, nas duas grafias, vence.
 */
export function exigenciasDoPatio() {
  return { yardGroupId: randomUUID(), financialAccountId: randomUUID(), cityIbgeCode: "3550308", zipCode: "01001000", timezone: "America/Sao_Paulo" };
}
