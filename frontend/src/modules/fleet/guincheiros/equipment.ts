import { DENSE_LIST_FETCH_LIMIT } from "../../../components/dense-list";
import type { ApiReadOptions } from "../../../services/api/client";
import type { useTowDriverRead } from "../../users/user-as-tow-driver-access";
import { readReboquesCatalog } from "../reboques/reboques.service";
import { getProviderVehicleKindLabel, type ReboqueItem, type ReboquesData } from "../reboques/reboques.types";
import type { GuincheirosApiContext } from "./guincheiros.types";

// Equipamento usual do guincheiro: a lista é a mesma de Reboques (`GET /provider-vehicles`), com os inativos, para o
// detalhe dizer a placa mesmo de um equipamento já parado.
export type TowDriverEquipment = ReturnType<typeof useTowDriverRead<ReboquesData>>;

export const readTowDriverEquipment = (context: GuincheirosApiContext, options: ApiReadOptions): Promise<ReboquesData> =>
  readReboquesCatalog(context, { limit: DENSE_LIST_FETCH_LIMIT }, options);

export function equipmentLabel(vehicle: Pick<ReboqueItem, "plate" | "kind" | "isActive">): string {
  return `${vehicle.plate} · ${getProviderVehicleKindLabel(vehicle.kind)}${vehicle.isActive ? "" : " (inativo)"}`;
}

/** O que o detalhe diz sobre o equipamento, inclusive quando a pessoa não pode consultar ou a lista não veio. */
export function usualEquipmentText(usualVehicleId: string | null | undefined, equipment: TowDriverEquipment): string {
  if (!usualVehicleId) return "Sem equipamento usual";
  if (equipment.status === "denied") return "Seu perfil não consulta equipamentos";
  if (equipment.status === "unavailable") return "Não foi possível carregar";
  if (equipment.status === "loading") return "Carregando…";
  const vehicle = equipment.data.items.find((item) => item.id === usualVehicleId);
  return vehicle ? equipmentLabel(vehicle) : "Fora da lista de equipamentos que você consulta";
}
