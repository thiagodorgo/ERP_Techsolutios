import { useEffect, useState } from "react";

import { listFinancialAccounts } from "../../finance/accounts/financial-accounts.service";
import { listPoisFromApi } from "../../registry/pois/pois.service";
import type { YardsApiContext } from "./yards.types";

// B-LEG-M01-10 (V8/achado 6) — opções dos vínculos do pátio: a delegacia é um ponto de interesse (cadastro de
// pontos de interesse) e o caixa é uma conta financeira. Reusa os serviços que já existem nos módulos donos; sem
// permissão ou com falha, a lista vem vazia (os serviços devolvem `fallback`) e a tela mostra só o que sabe.

export type YardLinkOption = { readonly id: string; readonly label: string };

export type YardLinkOptions = {
  readonly policeStations: readonly YardLinkOption[];
  readonly financialAccounts: readonly YardLinkOption[];
  readonly loading: boolean;
};

const EMPTY: YardLinkOptions = { policeStations: [], financialAccounts: [], loading: false };

export function useYardLinkOptions(context: YardsApiContext, enabled: boolean): YardLinkOptions {
  const [state, setState] = useState<YardLinkOptions>({ ...EMPTY, loading: enabled });

  useEffect(() => {
    if (!enabled) {
      setState(EMPTY);
      return;
    }
    let alive = true;
    setState((current) => ({ ...current, loading: true }));
    void Promise.all([listPoisFromApi(context, { isActive: "all", limit: 100 }).catch(() => null), listFinancialAccounts(context).catch(() => null)]).then(
      ([pois, accounts]) => {
        if (!alive) return;
        setState({
          policeStations: (pois?.items ?? []).map((poi) => ({ id: poi.id, label: poi.name })),
          financialAccounts: (accounts?.items ?? []).map((account) => ({ id: account.id, label: account.bankName ? `${account.name} · ${account.bankName}` : account.name })),
          loading: false,
        });
      },
    );
    return () => {
      alive = false;
    };
  }, [context, enabled]);

  return state;
}

/** Nome legível de um vínculo; sem a opção carregada (sem acesso ao cadastro dono), diz só que há vínculo. */
export function linkLabel(id: string | null | undefined, options: readonly YardLinkOption[]): string {
  if (!id) return "—";
  return options.find((option) => option.id === id)?.label ?? "Vinculado";
}
