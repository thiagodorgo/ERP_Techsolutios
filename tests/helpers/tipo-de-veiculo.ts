import { randomUUID } from "node:crypto";

import type { PrismaClient } from "@prisma/client";

import { getMemoryVehicleTypeRepositoryForTests } from "../../src/modules/vehicle-types/vehicle-types.service.js";
import type { VehicleType } from "../../src/modules/vehicle-types/vehicle-types.types.js";

// O processo de custódia aberto à mão só nasce com o tipo de veículo do cadastro da organização
// (422 `vehicle_type_required`). Os testes que tratam de outro assunto usam estes auxiliares para nascer
// completos; quem testa o tipo cria o seu próprio.
const NAME = "Automóvel de teste";
const idsByTenant = new Map<string, string>();

/** Corpo da entrada com um tipo cadastrado na organização do ator. O tipo que o próprio corpo trouxer vence. */
export function withVehicleType<T extends object>(
  actor: { readonly tenantId: string },
  body: T,
): T & { readonly vehicle_type_id: string } {
  return { vehicle_type_id: memoryVehicleTypeId(actor.tenantId), ...body };
}

export function memoryVehicleTypeId(tenantId: string): string {
  const id = idsByTenant.get(tenantId) ?? randomUUID();
  idsByTenant.set(tenantId, id);
  const now = new Date();
  // Síncrono de propósito: os corpos dos testes são montados por funções síncronas. Regravar a mesma linha a
  // cada uso mantém o tipo depois de um reset dos repositórios.
  const store = getMemoryVehicleTypeRepositoryForTests() as unknown as { readonly vehicleTypes: Map<string, VehicleType> };
  store.vehicleTypes.set(id, { id, tenantId, name: NAME, category: "CAR", isActive: true, createdAt: now, updatedAt: now });
  return id;
}

/** O mesmo no banco. Quem desmonta a organização apaga `vehicleType` depois dos processos e antes da organização. */
export async function dbVehicleTypeId(client: Pick<PrismaClient, "vehicleType">, tenantId: string): Promise<string> {
  const row = await client.vehicleType.upsert({
    where: { tenant_id_name: { tenant_id: tenantId, name: NAME } },
    create: { tenant_id: tenantId, name: NAME, category: "CAR" },
    update: {},
  });
  return row.id;
}
