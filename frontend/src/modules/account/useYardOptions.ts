// B-CONFIGURACOES-USUARIO (d2) — os pátios que a pessoa pode escolher como padrão: os do alcance dela, que a própria conta
// já traz. Quem alcança a organização inteira não recebe a lista na conta; aí ela vem do cadastro de pátios.
import { useEffect, useState } from "react";

import { listYardsFromApi } from "../patios/yards/yards.service";
import { readAllPages } from "../../services/api/read-all-pages";
import type { AccountContext, AccountData } from "./account.service";

type YardOption = { readonly id: string; readonly name: string };
export type YardOptions = { readonly status: "loading" | "ready" | "error"; readonly items: readonly YardOption[] };

const LOADING: YardOptions = { status: "loading", items: [] };

export function useYardOptions(context: AccountContext, access: AccountData["access"] | null, enabled: boolean): YardOptions {
  const organizationWide = access?.organizationWide ?? false;
  const [loaded, setLoaded] = useState<YardOptions>(LOADING);

  useEffect(() => {
    if (!enabled || !organizationWide) return undefined;
    let active = true;
    setLoaded(LOADING);
    readAllPages((page) => listYardsFromApi(context, page)).then(
      (data) => {
        if (active) setLoaded(data.source === "fallback" ? { status: "error", items: [] } : { status: "ready", items: data.items.map(({ id, name }) => ({ id, name })) });
      },
      () => {
        if (active) setLoaded({ status: "error", items: [] });
      },
    );
    return () => {
      active = false;
    };
  }, [context, enabled, organizationWide]);

  if (!access) return LOADING;
  return organizationWide ? loaded : { status: "ready", items: access.yards };
}
