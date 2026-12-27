import { randomUUID } from "node:crypto";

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
