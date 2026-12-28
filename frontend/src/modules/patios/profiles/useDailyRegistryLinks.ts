import { useMemo } from "react";

import { usePermissions } from "../../../providers/PermissionProvider";

export type DailyRegistryLink = { readonly label: string; readonly to: string };

/** Onde se cadastra o que falta para cobrar a diária, só o que a pessoa pode abrir e gravar (as mesmas chaves das rotas). */
export function useDailyRegistryLinks(): readonly DailyRegistryLink[] {
  const { can } = usePermissions();
  const services = can("service_catalog:read") && can("service_catalog:create") && can("screen:billing_catalog");
  const tariffs = can("tariffs:read") && can("tariffs:create") && can("screen:billing_catalog");
  return useMemo(
    () => [...(services ? [{ label: "Abrir Serviços", to: "/cadastros/servicos" }] : []), ...(tariffs ? [{ label: "Abrir Tarifas", to: "/cadastros/tarifas" }] : [])],
    [services, tariffs],
  );
}
