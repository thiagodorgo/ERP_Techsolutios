import { useEffect, useRef, useState } from "react";

import { ApiError } from "../../../services/api/client";
import { lookupBranchReceita } from "./branches.service";
import type { BranchReceitaLookup, BranchesApiContext } from "./branches.types";

type LookupState =
  | { status: "idle" | "loading" | "forbidden" }
  | { status: "found"; lookup: BranchReceitaLookup }
  | { status: "error"; message: string };

function lookupError(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.status) {
      case 404: return "CNPJ não encontrado na Receita. Isso não significa que o CNPJ não existe. Confira a digitação ou preencha à mão.";
      case 422: return "Confira os números do CNPJ ou preencha à mão.";
      case 429: return "Limite mensal de consultas atingido. Preencha à mão.";
      case 503: return error.reason === "provider_not_configured"
        ? "Consulta à Receita indisponível. Preencha à mão."
        : "Receita fora do ar. Preencha à mão.";
    }
  }
  return "Não foi possível consultar a Receita. Tente novamente ou preencha à mão.";
}

export function useBranchReceita(context: BranchesApiContext, allowed: boolean) {
  const [state, setState] = useState<LookupState>({ status: "idle" });
  const request = useRef<AbortController | null>(null);
  const currentScope = useRef("");
  const scope = JSON.stringify([context.tenantId, context.branchId, allowed]);
  currentScope.current = scope;

  useEffect(() => {
    setState({ status: "idle" });
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [scope]);

  function reset() {
    request.current?.abort();
    request.current = null;
    setState((previous) => previous.status === "forbidden" ? previous : { status: "idle" });
  }

  async function search(cnpj: string) {
    if (!allowed || request.current || state.status === "forbidden") return null;
    const controller = new AbortController();
    request.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
    setState({ status: "loading" });
    try {
      const lookup = await lookupBranchReceita(context, cnpj, signal);
      if (controller.signal.aborted || currentScope.current !== scope) return null;
      if (signal.aborted) throw signal.reason;
      setState({ status: "found", lookup });
      return lookup;
    } catch (error) {
      if (controller.signal.aborted || currentScope.current !== scope) return null;
      setState(error instanceof ApiError && (error.status === 401 || error.status === 403)
        ? { status: "forbidden" }
        : { status: "error", message: lookupError(error) });
      return null;
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  return { state, reset, search };
}
