import { randomUUID } from "node:crypto";

import { getMemoryYardRepositoryForTests } from "../../src/modules/yard/yard.service.js";
import { exigenciasDoPatio } from "./yard-branch-seed.js";

export { exigenciasDoPatio };

// Semeia a filial após resetYardRuntimeForTests(), que zera o repositório em memória.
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

type YardCreator = { create(actor: { readonly tenantId: string }, body: Record<string, unknown>): Promise<{ readonly id: string }> };

/** Cria o pátio pelo serviço em memória já completo e com uma filial semeada da MESMA organização do ator. */
export function criarPatioComFilial<S extends YardCreator>(
  service: S,
  actor: Parameters<S["create"]>[0],
  body: Record<string, unknown>,
): ReturnType<S["create"]> {
  return service.create(actor, { branch_id: seedMemoryFilial(actor.tenantId), ...exigenciasDoPatio(), ...body }) as ReturnType<S["create"]>;
}
