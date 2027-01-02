import { isMockMode } from "../../config/env";
import { ApiError, apiRequest } from "../../services/api/client";
import { readAllPages } from "../../services/api/read-all-pages";
import { listServiceCatalogFromApi } from "../registry/service-catalog/service-catalog.service";
import type { ServiceItem } from "../registry/service-catalog/service-catalog.types";

// Os serviços que o formulário da OS oferece: só os ativos, sem preço. Quem cria OS não precisa da tela do cadastro
// de Serviços, e por isso a lista vem da rota de opções.
export type WorkOrderServiceOption = {
  readonly id: string;
  readonly name: string;
  readonly serviceType: string | null;
  readonly requiresDestination: boolean;
  readonly isVehicleService: boolean | null;
  readonly opensCustody: boolean;
};

export type WorkOrderServiceOptionsData = {
  readonly items: WorkOrderServiceOption[];
  /** Falha, recusa e lista vazia são avisos diferentes. */
  readonly status: "ready" | "error" | "denied";
};

type ServiceOptionsContext = NonNullable<Parameters<typeof apiRequest>[1]>;

/** O Financeiro lança itens na OS mas não cria OS: a rota de opções o recusa, e ele abre o cadastro. */
export function usesServiceOptions(context: ServiceOptionsContext): boolean {
  return !context.permissions || context.permissions.includes("work_orders:create");
}

export function toWorkOrderServiceOption(item: ServiceItem): WorkOrderServiceOption {
  const { id, name, serviceType, requiresDestination, isVehicleService, custodyProfileId } = item;
  return { id, name, serviceType, requiresDestination, isVehicleService, opensCustody: Boolean(custodyProfileId) };
}

export async function listWorkOrderServiceOptions(context: ServiceOptionsContext): Promise<WorkOrderServiceOptionsData> {
  if (isMockMode()) return { items: [], status: "ready" };

  if (!usesServiceOptions(context)) {
    const catalog = await readAllPages((page) => listServiceCatalogFromApi(context, { isActive: "active", ...page }));
    if (catalog.source === "fallback") return { items: [], status: catalog.refused ? "denied" : "error" };
    return { items: catalog.items.map(toWorkOrderServiceOption), status: "ready" };
  }

  try {
    const { items } = await readAllPages(async ({ limit, offset }) => {
      const page = await apiRequest<{ readonly items: WorkOrderServiceOption[]; readonly pagination: { readonly total: number } }>(
        `/work-orders/options/services?limit=${limit}&offset=${offset}`,
        context,
      );
      return { ...page, source: "api" };
    });
    return { items, status: "ready" };
  } catch (error) {
    return { items: [], status: error instanceof ApiError && error.status === 403 ? "denied" : "error" };
  }
}
