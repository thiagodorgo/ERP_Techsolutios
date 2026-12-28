import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { fetchAdditionalServices } from "./my-subscription.service";
import type { AdditionalService, MySubscriptionApiContext } from "./my-subscription.types";

// B-LEG-M13-08e — carga do catálogo de serviços adicionais. A resposta é guardada COM a organização que a pediu: trocar
// de organização recomeça em "carregando" e a resposta atrasada da anterior (ou de um pedido mais velho) é descartada.
// Falha em 2º plano mantém a lista e marca desatualizado; falha sem lista vira erro (nunca lista vazia).

export type AdditionalServicesModel = {
  readonly state: "loading" | "error" | "forbidden" | "ready";
  readonly items: readonly AdditionalService[];
  readonly stale: boolean;
  readonly organizationKey: string;
  readonly onRetry: () => void;
};

type Loaded = Pick<AdditionalServicesModel, "state" | "items" | "stale" | "organizationKey">;

export function useAdditionalServices(options: { readonly enabled: boolean }): { readonly model: AdditionalServicesModel; readonly refresh: () => Promise<void> } {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const organizationKey = activeContext?.tenantId ?? "";
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const latest = useRef(0);

  const context = useMemo<MySubscriptionApiContext>(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );

  const refresh = useCallback(async () => {
    if (!organizationKey || !options.enabled) return;
    const request = ++latest.current;
    const result = await fetchAdditionalServices(context);
    if (request !== latest.current) return;
    setLoaded((previous) => {
      if (result.kind === "ready") return { state: "ready", items: result.items, stale: false, organizationKey };
      if (result.kind === "failed" && previous?.state === "ready" && previous.organizationKey === organizationKey) return { ...previous, stale: true };
      return { state: result.kind === "forbidden" ? "forbidden" : "error", items: [], stale: false, organizationKey };
    });
  }, [context, organizationKey, options.enabled]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const current = loaded?.organizationKey === organizationKey ? loaded : null;
  const onRetry = () => {
    setLoaded(null);
    void refresh();
  };

  return { model: { ...(current ?? { state: "loading", items: [], stale: false, organizationKey }), onRetry }, refresh };
}
