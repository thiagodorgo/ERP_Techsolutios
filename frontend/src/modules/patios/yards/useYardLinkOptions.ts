import { useCallback, useEffect, useState } from "react";

import { readAllPages } from "../../../services/api/read-all-pages";
import { isMockMode } from "../../../config/env";
import { ApiError, apiRequest } from "../../../services/api/client";
import { adaptFinancialAccountsResponse } from "../../finance/accounts/financial-accounts.adapter";
import { adaptBranchesResponse } from "../../registry/branches/branches.adapter";
import { listPoisFromApi } from "../../registry/pois/pois.service";
import type { YardsApiContext } from "./yards.types";

// B-LEG-M01-10 (V8/achado 6) — opções dos vínculos do pátio: a delegacia é um ponto de interesse (cadastro de
// pontos de interesse) e o caixa é uma conta financeira. Reusa os serviços que já existem nos módulos donos; sem
// permissão ou com falha, a lista vem vazia (os serviços devolvem `fallback`) e a tela mostra só o que sabe.

export type YardLinkOption = { readonly id: string; readonly label: string; readonly active?: boolean };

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
  readonly financialAccountsStatus: YardBranchOptionsStatus;
  readonly reloadFinancialAccounts: () => void;
};

type LinkState = Omit<YardLinkOptions, "reloadBranches" | "reloadFinancialAccounts">;

const EMPTY: LinkState = { policeStations: [], financialAccounts: [], loading: false, branches: [], branchesStatus: "ready", financialAccountsStatus: "ready" };

// B-CADSEM (F16) — a conta virou obrigatória: falha e falta de acesso precisam ser ditas, não viram lista vazia.
async function loadAccountOptions(context: YardsApiContext): Promise<{ items: YardLinkOption[]; status: YardBranchOptionsStatus }> {
  if (isMockMode()) return { items: [], status: "ready" };
  try {
    const data = await readAllPages(async ({ limit, offset }) =>
      adaptFinancialAccountsResponse(await apiRequest<unknown>(`/financial-accounts?limit=${limit}${offset ? `&offset=${offset}` : ""}`, context), "api"),
    );
    const items = data.items.map((account) => ({ id: account.id, label: account.bankName ? `${account.name} · ${account.bankName}` : account.name, active: account.active }));
    return { items, status: "ready" };
  } catch (error) {
    return { items: [], status: error instanceof ApiError && error.status === 403 ? "forbidden" : "error" };
  }
}

async function loadBranchOptions(context: YardsApiContext): Promise<{ items: YardLinkOption[]; status: YardBranchOptionsStatus }> {
  // D-007: modo mock não fabrica filial (lista vazia honesta).
  if (isMockMode()) return { items: [], status: "ready" };
  try {
    const data = await readAllPages(async ({ offset }) =>
      adaptBranchesResponse(await apiRequest<unknown>(`${YARD_BRANCH_OPTIONS_PATH}${offset ? `&offset=${offset}` : ""}`, context), "api"),
    );
    return { items: data.items.map((branch) => ({ id: branch.id, label: branch.name })), status: "ready" };
  } catch (error) {
    return { items: [], status: error instanceof ApiError && error.status === 403 ? "forbidden" : "error" };
  }
}

export function useYardLinkOptions(context: YardsApiContext, enabled: boolean): YardLinkOptions {
  const [state, setState] = useState<LinkState>({ ...EMPTY, loading: enabled, branchesStatus: enabled ? "loading" : "ready", financialAccountsStatus: enabled ? "loading" : "ready" });
  const [accountsAttempt, setAccountsAttempt] = useState(0);
  const reloadFinancialAccounts = useCallback(() => setAccountsAttempt((attempt) => attempt + 1), []);
  const [branchesAttempt, setBranchesAttempt] = useState(0);
  const reloadBranches = useCallback(() => setBranchesAttempt((attempt) => attempt + 1), []);

  useEffect(() => {
    if (!enabled) {
      setState(EMPTY);
      return;
    }
    let alive = true;
    setState((current) => ({ ...current, loading: true }));
    void readAllPages((page) => listPoisFromApi(context, { isActive: "all", ...page }))
      .catch(() => null)
      .then((pois) => {
        if (!alive) return;
        setState((current) => ({ ...current, policeStations: (pois?.items ?? []).map((poi) => ({ id: poi.id, label: poi.name })), loading: false }));
      });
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

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    setState((current) => ({ ...current, financialAccountsStatus: "loading" }));
    void loadAccountOptions(context).then(({ items, status }) => {
      if (!alive) return;
      setState((current) => ({ ...current, financialAccounts: items, financialAccountsStatus: status }));
    });
    return () => {
      alive = false;
    };
  }, [context, enabled, accountsAttempt]);

  return { ...state, reloadBranches, reloadFinancialAccounts };
}

/** Nome legível de um vínculo; sem a opção carregada (sem acesso ao cadastro dono), diz só que há vínculo. */
export function linkLabel(id: string | null | undefined, options: readonly YardLinkOption[]): string {
  if (!id) return "—";
  return options.find((option) => option.id === id)?.label ?? "Vinculado";
}
