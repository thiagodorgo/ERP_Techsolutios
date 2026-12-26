import type { PrismaClient } from "@prisma/client";

// Irmão de `tipo-de-veiculo.ts` para as suítes com banco. Não importa nada de `src/` no topo: várias delas ajustam o
// ambiente antes de carregar o aplicativo.
const idsByTenant = new Map<string, string>();

/** Semeia o tipo da organização. Quem desmonta a organização apaga `vehicle_types` depois dos processos. */
export async function seedVehicleType(client: Pick<PrismaClient, "vehicleType">, tenantId: string): Promise<string> {
  const known = idsByTenant.get(tenantId);
  if (known) return known;
  const row = await client.vehicleType.create({ data: { tenant_id: tenantId, name: "Automóvel de teste", category: "CAR" } });
  idsByTenant.set(tenantId, row.id);
  // Parte das suítes liga o repositório do banco à mão e deixa CORE_SAAS_PERSISTENCE em memória; aí o serviço lê o
  // cadastro de tipos em memória, e o tipo precisa ser o mesmo nos dois.
  const { getMemoryVehicleTypeRepositoryForTests } = await import("../../src/modules/vehicle-types/vehicle-types.service.js");
  const store = getMemoryVehicleTypeRepositoryForTests() as unknown as { readonly vehicleTypes: Map<string, unknown> };
  store.vehicleTypes.set(row.id, {
    id: row.id, tenantId, name: row.name, category: row.category, isActive: true, createdAt: row.created_at, updatedAt: row.updated_at,
  });
  return row.id;
}

/** Corpo da entrada com o tipo já semeado para a organização do ator. */
export function withSeededVehicleType<T extends object>(
  actor: { readonly tenantId: string },
  body: T,
): T & { readonly vehicle_type_id: string } {
  const id = idsByTenant.get(actor.tenantId);
  if (!id) throw new Error("semeie o tipo de veículo da organização antes de abrir o processo");
  return { vehicle_type_id: id, ...body };
}
