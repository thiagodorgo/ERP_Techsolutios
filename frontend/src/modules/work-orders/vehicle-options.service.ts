import { isMockMode } from "../../config/env";
import { ApiError, apiRequest } from "../../services/api/client";

// B-DEPLOY-ACESSOS-INICIAIS F3 (CA-09) — a lista mínima de viaturas para quem aloca OS: não pede o cadastro de viaturas nem
// o módulo Frota. O servidor decide quem vê (`work_orders:create|assign` ou `field_dispatch:create`), só devolve as ativas,
// no máximo 100 por pedido e com o total: passando disso, busca-se pela placa.
export type VehicleOption = {
  readonly id: string;
  readonly plate: string;
  readonly model: string;
  readonly type: string | null;
};

export type VehicleOptionsData = {
  readonly items: VehicleOption[];
  readonly total: number;
  /** Falha de busca nunca vira lista vazia: são avisos diferentes. */
  readonly failed: boolean;
  readonly denied?: boolean;
};

type VehicleOptionsContext = Parameters<typeof apiRequest>[1];

export async function listVehicleOptionsFromApi(context: VehicleOptionsContext, search = ""): Promise<VehicleOptionsData> {
  if (isMockMode()) return { items: [], total: 0, failed: false };
  const term = search.trim();
  try {
    const response = await apiRequest<{ readonly items: VehicleOption[]; readonly pagination: { readonly total: number } }>(
      `/work-orders/vehicle-options${term ? `?search=${encodeURIComponent(term)}` : ""}`,
      context,
    );
    return { items: response.items, total: response.pagination.total, failed: false };
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return { items: [], total: 0, failed: false, denied: true };
    return { items: [], total: 0, failed: true };
  }
}
