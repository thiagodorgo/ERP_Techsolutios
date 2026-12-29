import { randomUUID } from "node:crypto";
import { createMemoryServiceCatalogService } from "../../src/modules/service-catalog/service-catalog.service.js";
import type { ServiceCatalogActorContext } from "../../src/modules/service-catalog/service-catalog.types.js";
import { exigenciasDoServico } from "./service-requirements.js";

export async function seedQuoteServiceCatalog(actor: ServiceCatalogActorContext): Promise<string> {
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
