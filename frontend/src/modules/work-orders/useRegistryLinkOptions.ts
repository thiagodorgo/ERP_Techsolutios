import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { readAllPages } from "../../services/api/read-all-pages";
import { createLatestRequestGate } from "../../hooks/latestRequestGate";
import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { listCustomersFromApi } from "../registry/customers/customers.service";
import type { Customer } from "../registry/customers/customers.types";
import type { ServiceItem } from "../registry/service-catalog/service-catalog.types";
import { listTeamsFromApi, listTenantUsers } from "../registry/teams/teams.service";
import type { Team, TenantUser } from "../registry/teams/teams.types";
import type { Vehicle } from "../registry/vehicles/vehicles.types";
import { listWorkOrderServiceOptions, toWorkOrderServiceOption, type WorkOrderServiceOption } from "./service-options.service";
import { listVehicleOptionsFromApi, type VehicleOption, type VehicleOptionsData } from "./vehicle-options.service";

// B1 (OS integrada): carrega, uma vez, os cadastros mesclados (A1-A4) para popular os
// seletores de vínculo do formulário de OS. D-007: nunca fabrica linhas — se uma lista
// falhar ou vier vazia, o seletor correspondente exibe só a opção "Sem ...".
//
// B2 (cadastro rápido): expõe o `context` compartilhado (mesmos claims usados nas listas),
// a lista de usuários da organização (necessária ao modal de Equipe) e `addOption`, que
// injeta na hora um cadastro recém-criado no seletor correspondente sem novo fetch.

// Contexto de API compartilhado pelos quatro cadastros (estruturalmente igual a
// CustomersApiContext / VehiclesApiContext / TeamsApiContext / ServiceCatalogApiContext).
export type RegistryLinkContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

export type RegistryLinkKind = "customer" | "vehicle" | "team" | "service";

export type RegistryLinkEntity = Customer | Vehicle | Team | ServiceItem;

export type RegistryLinkOptions = {
  readonly customers: Customer[];
  readonly vehicles: VehicleOption[];
  /** Quantas viaturas o servidor tem para a busca atual; maior que `vehicles.length` pede a busca pela placa. */
  readonly vehiclesTotal: number;
  readonly vehiclesStatus: "loading" | "ready" | "error" | "denied";
  readonly searchVehicles: (term: string) => Promise<void>;
  readonly teams: Team[];
  readonly services: WorkOrderServiceOption[];
  readonly servicesStatus: "loading" | "ready" | "error" | "denied";
  readonly reloadServices: () => Promise<void>;
  readonly users: TenantUser[];
  readonly loading: boolean;
  readonly context: RegistryLinkContext;
  readonly addOption: (kind: RegistryLinkKind, entity: RegistryLinkEntity) => void;
};

// Prepende um cadastro recém-criado e remove duplicata pelo id (o novo vence).
// Puro e testável em isolamento — base do "append+select" do cadastro rápido (B2).
export function prependRegistryOption<T extends { readonly id: string }>(list: readonly T[], entity: T): T[] {
  return [entity, ...list.filter((item) => item.id !== entity.id)];
}

export function useRegistryLinkOptions(): RegistryLinkOptions {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [vehicles, setVehicles] = useState<VehicleOption[]>([]);
  const [vehiclesTotal, setVehiclesTotal] = useState(0);
  const [vehiclesStatus, setVehiclesStatus] = useState<RegistryLinkOptions["vehiclesStatus"]>("loading");
  // Só a busca mais nova vale: resposta atrasada (outra placa, outra organização) é descartada.
  const vehiclesGate = useRef(createLatestRequestGate()).current;
  const [teams, setTeams] = useState<Team[]>([]);
  const [services, setServices] = useState<WorkOrderServiceOption[]>([]);
  const [servicesStatus, setServicesStatus] = useState<RegistryLinkOptions["servicesStatus"]>("loading");
  const servicesGate = useRef(createLatestRequestGate()).current;
  const [users, setUsers] = useState<TenantUser[]>([]);
  const [loading, setLoading] = useState(false);

  const context = useMemo<RegistryLinkContext>(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );

  const applyVehicles = useCallback((data: VehicleOptionsData) => {
    setVehicles(data.items);
    setVehiclesTotal(data.total);
    setVehiclesStatus(data.denied ? "denied" : data.failed ? "error" : "ready");
  }, []);

  const searchVehicles = useCallback(
    async (term: string) => {
      const ticket = vehiclesGate.begin();
      setVehiclesStatus("loading");
      const data = await listVehicleOptionsFromApi(context, term);
      if (vehiclesGate.isLatest(ticket)) applyVehicles(data);
    },
    [applyVehicles, context, vehiclesGate],
  );

  const reloadServices = useCallback(async () => {
    const ticket = servicesGate.begin();
    setServicesStatus("loading");
    const data = await listWorkOrderServiceOptions(context);
    if (!servicesGate.isLatest(ticket)) return;
    setServices(data.items);
    setServicesStatus(data.status);
  }, [context, servicesGate]);

  useEffect(() => {
    if (!activeContext) return;
    // Listas próprias, fora do `Promise.all`: a falha delas tem aviso e nova tentativa.
    setVehicles([]);
    setVehiclesTotal(0);
    void searchVehicles("");
    setServices([]);
    void reloadServices();

    let cancelled = false;
    setLoading(true);

    void (async () => {
      const [customersData, teamsData, usersData] = await Promise.all([
        readAllPages((page) => listCustomersFromApi(context, { search: "", isActive: "active", ...page })),
        readAllPages((page) => listTeamsFromApi(context, page)),
        // Usuários alimentam o seletor de líder no cadastro rápido de Equipe; degrada para [].
        listTenantUsers(context),
      ]);

      if (cancelled) return;
      // Cliente: apenas cadastros ativos podem ser vinculados a uma nova OS.
      setCustomers(customersData.items.filter((item) => item.isActive));
      setTeams(teamsData.items);
      setUsers(usersData);
      setLoading(false);
    })();

    return () => {
      cancelled = true;
      vehiclesGate.invalidate();
      servicesGate.invalidate();
    };
  }, [activeContext, context, reloadServices, searchVehicles, servicesGate, vehiclesGate]);

  // Injeta um cadastro recém-criado (via modal de cadastro rápido) no topo do seletor,
  // deixando-o imediatamente selecionável sem recarregar as listas.
  const addOption = useCallback((kind: RegistryLinkKind, entity: RegistryLinkEntity) => {
    switch (kind) {
      case "customer":
        setCustomers((prev) => prependRegistryOption(prev, entity as Customer));
        break;
      case "vehicle":
        {
          const { id, plate, model, type } = entity as Vehicle;
          setVehicles((prev) => prependRegistryOption(prev, { id, plate, model, type }));
        }
        break;
      case "team":
        setTeams((prev) => prependRegistryOption(prev, entity as Team));
        break;
      case "service":
        setServices((prev) => prependRegistryOption(prev, toWorkOrderServiceOption(entity as ServiceItem)));
        break;
    }
  }, []);

  return { customers, vehicles, vehiclesTotal, vehiclesStatus, searchVehicles, teams, services, servicesStatus, reloadServices, users, loading, context, addOption };
}
