import { useCallback, useEffect, useState } from "react";

import { isMockMode } from "../../../config/env";
import { ApiError, apiRequest } from "../../../services/api/client";
import { listFinancialAccounts } from "../../finance/accounts/financial-accounts.service";
import { adaptBranchesResponse } from "../../registry/branches/branches.adapter";
import { listPoisFromApi } from "../../registry/pois/pois.service";
import type { YardsApiContext } from "./yards.types";

// B-LEG-M01-10 (V8/achado 6) — opções dos vínculos do pátio: a delegacia é um ponto de interesse (cadastro de
// pontos de interesse) e o caixa é uma conta financeira. Reusa os serviços que já existem nos módulos donos; sem
// permissão ou com falha, a lista vem vazia (os serviços devolvem `fallback`) e a tela mostra só o que sabe.

export type YardLinkOption = { readonly id: string; readonly label: string };

// B-PATIO-FILIAL-OBRIGATORIA — a filial do pátio: só filiais ATIVAS do tipo Filial (nem setor, nem UOP). O serviço de
// filiais da tela de cadastro não filtra por tipo, então a consulta é montada aqui, com o mesmo adaptador dele.
export const YARD_BRANCH_OPTIONS_PATH = "/branches?kind=FILIAL&status=active&limit=100";

/** Situação da lista de filiais: carregando · pronta · sem acesso (403) · erro (com nova tentativa). */
export type YardBranchOptionsStatus = "loading" | "ready" | "forbidden" | "error";

export type YardLinkOptions = {
  readonly policeStations: readonly YardLinkOption[];
  readonly financialAccounts: readonly YardLinkOption[];
  readonly loading: boolean;
  readonly branches: readonly YardLinkOption[];
  readonly branchesStatus: YardBranchOptionsStatus;
  readonly reloadBranches: () => void;
};

type LinkState = Omit<YardLinkOptions, "reloadBranches">;

const EMPTY: LinkState = { policeStations: [], financialAccounts: [], loading: false, branches: [], branchesStatus: "ready" };

async function loadBranchOptions(context: YardsApiContext): Promise<{ items: YardLinkOption[]; status: YardBranchOptionsStatus }> {
  // D-007: modo mock não fabrica filial (lista vazia honesta).
  if (isMockMode()) return { items: [], status: "ready" };
  try {
    const response = await apiRequest<unknown>(YARD_BRANCH_OPTIONS_PATH, context);
    const data = adaptBranchesResponse(response, "api");
    return { items: data.items.map((branch) => ({ id: branch.id, label: branch.name })), status: "ready" };
  } catch (error) {
    return { items: [], status: error instanceof ApiError && error.status === 403 ? "forbidden" : "error" };
  }
}

export function useYardLinkOptions(context: YardsApiContext, enabled: boolean): YardLinkOptions {
  const [state, setState] = useState<LinkState>({ ...EMPTY, loading: enabled, branchesStatus: enabled ? "loading" : "ready" });
  const [branchesAttempt, setBranchesAttempt] = useState(0);
  const reloadBranches = useCallback(() => setBranchesAttempt((attempt) => attempt + 1), []);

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
        setState((current) => ({
          ...current,
          policeStations: (pois?.items ?? []).map((poi) => ({ id: poi.id, label: poi.name })),
          financialAccounts: (accounts?.items ?? []).map((account) => ({ id: account.id, label: account.bankName ? `${account.name} · ${account.bankName}` : account.name })),
          loading: false,
        }));
      },
    );
    return () => {
      alive = false;
    };
  }, [context, enabled]);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    setState((current) => ({ ...current, branchesStatus: "loading" }));
    void loadBranchOptions(context).then(({ items, status }) => {
      if (!alive) return;
      setState((current) => ({ ...current, branches: items, branchesStatus: status }));
    });
    return () => {
      alive = false;
    };
  }, [context, enabled, branchesAttempt]);

  return { ...state, reloadBranches };
}

/** Nome legível de um vínculo; sem a opção carregada (sem acesso ao cadastro dono), diz só que há vínculo. */
export function linkLabel(id: string | null | undefined, options: readonly YardLinkOption[]): string {
  if (!id) return "—";
  return options.find((option) => option.id === id)?.label ?? "Vinculado";
}
