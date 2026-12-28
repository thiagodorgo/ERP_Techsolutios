import { Fragment, useLayoutEffect, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";

/**
 * A tela pertence a UM registro de UMA organização, visto por UMA pessoa. Mudou o endereço, a organização ou quem entrou
 * (a sessão é a mesma em todas as abas), o conteúdo recomeça do zero: dados lidos, janela aberta, texto digitado e chave
 * de reenvio do anterior deixam de existir. O que vem depois do `?` (aba, filtro, página da lista) e a renovação do acesso
 * da mesma pessoa não entram na identidade e não recomeçam nada.
 * Quando entra outra pessoa, a busca e os filtros do endereço também eram de quem saiu: saem antes de a tela aparecer.
 * Fica em volta do `<Outlet />` dos dois layouts.
 */
export function RecordBoundary({ children }: { readonly children: ReactNode }) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const person = session?.user?.id ?? "";
  const [shownTo, setShownTo] = useState(person);
  const inheritedSearch = shownTo !== "" && person !== "" && shownTo !== person && search !== "";

  useLayoutEffect(() => {
    if (inheritedSearch) navigate(pathname, { replace: true });
    else if (person) setShownTo(person);
  }, [inheritedSearch, navigate, pathname, person]);

  if (inheritedSearch) return null;
  const identity = [activeContext?.tenantId ?? "", person, pathname].join("|");
  return <Fragment key={identity}>{children}</Fragment>;
}
