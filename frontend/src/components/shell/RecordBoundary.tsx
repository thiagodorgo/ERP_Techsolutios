import { Fragment, type ReactNode } from "react";
import { useLocation } from "react-router-dom";

import { useTenantContext } from "../../providers/TenantProvider";

/**
 * A tela pertence a UM registro de UMA organização. Mudou o endereço ou a organização, o conteúdo recomeça do zero: dados
 * lidos, janela aberta, texto digitado e chave de reenvio do anterior deixam de existir. O que vem depois do `?` (aba,
 * filtro, página da lista) não entra na identidade e não recomeça nada. Fica em volta do `<Outlet />` dos dois layouts.
 */
export function RecordBoundary({ children }: { readonly children: ReactNode }) {
  const { activeContext } = useTenantContext();
  const { pathname } = useLocation();
  const identity = [activeContext?.tenantId ?? "", pathname].join("|");
  return <Fragment key={identity}>{children}</Fragment>;
}
