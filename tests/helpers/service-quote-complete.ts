import { randomUUID } from "node:crypto";
import type { ServiceCatalogActorContext } from "../../src/modules/service-catalog/service-catalog.types.js";
import { exigenciasDoServico } from "./service-requirements.js";

export async function seedQuoteServiceCatalog(actor: ServiceCatalogActorContext): Promise<string> {
  // Import tardio: o serviço carrega o env, e quem usa só os campos ainda vai forçar CORE_SAAS_PERSISTENCE=prisma.
  const { createMemoryServiceCatalogService } = await import("../../src/modules/service-catalog/service-catalog.service.js");
  const service = await createMemoryServiceCatalogService().create(actor,
    exigenciasDoServico({ name: `Serviço ${randomUUID()}`, is_vehicle_service: true }));
  return service.id;
}

export function completeQuoteFields(yardId: string = randomUUID()) {
  return {
    vehicle_plate: "ABC1D23",
    vehicle_model: "Modelo de teste",
    vehicle_color: "Cinza",
    owner_name: "Proprietário de teste",
    yard_id: yardId,
    service_address: "Rua da coleta, 10",
    destination_address: "Rua da entrega, 20",
  };
}
