import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { createLatestRequestGate } from "../../../hooks/latestRequestGate";
import { readAllPages } from "../../../services/api/read-all-pages";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { listCustomersFromApi } from "../customers/customers.service";
import { listWorkOrderServiceOptions, type WorkOrderServiceOptionsData } from "../../work-orders/service-options.service";
import { getWorkOrderFromApi, listWorkOrdersFromApi } from "../../work-orders/work-orders.service";
import type { WorkOrdersApiContext } from "../../work-orders/work-orders.types";
import type { ServiceQuoteReferenceOption } from "./service-quotes.types";

// Ω3-a — resolve os RÓTULOS humanos das colunas Serviço/OS/Cliente (veto cognicao-visual: UUID cru na
// coluna) e preenche os selects do modal. Espelho de useTariffReferences; reaproveita os services já
// existentes. D-007: em ERRO as listas voltam vazias (a coluna cai no fallback shortRef, nunca fabrica); em modo de
// demonstração explícito (`VITE_USE_MOCKS=true`) a coluna de OS recebe os itens de demonstração do service de OS (6, e a
// de clientes volta vazia — medido no plano do B-SAN3-01b): este hook não decide o modo, só repassa o que os services devolvem.
// B-SAN3-01b: este arquivo é RAIZ do guard `[G1]`/`[G1b]` (`work-orders-honest-errors.test.tsx`), que prova por alcance em
// profundidade arbitrária (barrel de N níveis, re-export local, `default`, namespace, `import()`) e por todo o fecho de
// import que identificador de origem mock só chega aqui pelo ramo verdadeiro de `isMockMode()` dos services, e que nenhuma
// entidade inline (`id`/`code` constante) nasce em ramo de falha. O que o guard não prova: ramo de falha sem
// `catch`/`.catch(`/`??`/`||`, identidade por outra chave ou não constante, dado de demonstração fora de `*.mock`/`mocks/`.
export type ServiceQuoteReferences = {
  readonly services: ServiceQuoteReferenceOption[];
  readonly servicesStatus: "loading" | WorkOrderServiceOptionsData["status"];
  readonly reloadServices: () => Promise<void>;
  readonly customers: ServiceQuoteReferenceOption[];
  readonly workOrders: ServiceQuoteReferenceOption[];
  readonly serviceLabelById: ReadonlyMap<string, string>;
  readonly customerLabelById: ReadonlyMap<string, string>;
  readonly workOrderLabelById: ReadonlyMap<string, string>;
  readonly loading: boolean;
};

/**
 * P-ORCAMENTO-COLUNA-OS-CODIGO — a lista de OS traz só a primeira página: o número das que ficaram de fora vem do detalhe,
 * uma vez por OS. `null` = o servidor não devolveu esta OS para a pessoa (outro pátio, sem permissão ou falha).
 */
export function useWorkOrderCodes(context: WorkOrdersApiContext) {
  const asked = useRef(new Set<string>());
  const [codes, setCodes] = useState<ReadonlyMap<string, string | null>>(new Map());
  const keyOf = useCallback((id: string) => `${context.tenantId ?? ""}/${id}`, [context.tenantId]);
  const ask = useCallback(
    (ids: readonly string[]) => {
      for (const id of ids) {
        const key = keyOf(id);
        if (asked.current.has(key)) continue;
        asked.current.add(key);
        void getWorkOrderFromApi(context, id).then(({ workOrder }) => setCodes((current) => new Map(current).set(key, workOrder?.code || null)));
      }
    },
    [context, keyOf],
  );
  const codeOf = useCallback((id: string) => codes.get(keyOf(id)), [codes, keyOf]);
  return { ask, codeOf };
}

const REF_FILTERS = { search: "", isActive: "active" as const };

export function useServiceQuoteReferences(): ServiceQuoteReferences {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [services, setServices] = useState<ServiceQuoteReferenceOption[]>([]);
  const [servicesStatus, setServicesStatus] = useState<ServiceQuoteReferences["servicesStatus"]>("loading");
  const servicesGate = useRef(createLatestRequestGate()).current;
  const [customers, setCustomers] = useState<ServiceQuoteReferenceOption[]>([]);
  const [workOrders, setWorkOrders] = useState<ServiceQuoteReferenceOption[]>([]);
  const [loading, setLoading] = useState(false);

  const context = useMemo(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );

  const reloadServices = useCallback(async () => {
    const ticket = servicesGate.begin();
    setServicesStatus("loading");
    const data = await listWorkOrderServiceOptions(context);
    if (!servicesGate.isLatest(ticket)) return;
    setServices(data.items.map((service) => ({ id: service.id, label: service.name })));
    setServicesStatus(data.status);
  }, [context, servicesGate]);

  useEffect(() => {
    if (!activeContext) return;
    // Lista própria, fora do `Promise.all`: o serviço é obrigatório, e a falha dele tem aviso e nova tentativa.
    setServices([]);
    void reloadServices();
    let cancelled = false;
    setLoading(true);

    void (async () => {
      const [clients, orders] = await Promise.all([
        readAllPages((page) => listCustomersFromApi(context, { ...REF_FILTERS, ...page })),
        listWorkOrdersFromApi(context, {}, { allPages: true }),
      ]);
      if (cancelled) return;
      setCustomers(clients.items.map((customer) => ({ id: customer.id, label: customer.name })));
      setWorkOrders(orders.items.map((order) => ({ id: order.id, label: order.code })));
      setLoading(false);
    })();

    return () => {
      cancelled = true;
      servicesGate.invalidate();
    };
  }, [activeContext, context, reloadServices, servicesGate]);

  const serviceLabelById = useMemo(() => new Map(services.map((option) => [option.id, option.label])), [services]);
  const customerLabelById = useMemo(() => new Map(customers.map((option) => [option.id, option.label])), [customers]);
  const workOrderLabelById = useMemo(() => new Map(workOrders.map((option) => [option.id, option.label])), [workOrders]);

  return { services, servicesStatus, reloadServices, customers, workOrders, serviceLabelById, customerLabelById, workOrderLabelById, loading };
}
