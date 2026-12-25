import { useCallback, useEffect, useRef, useState } from "react";

import { listYardsFromApi } from "../patios/yards/yards.service";
import type { YardsApiContext } from "../patios/yards/yards.types";

// B-USUARIOS-POR-PATIO F2 — a tela pede a lista de pátios SEM limite e o servidor devolve 20 (D-6). Este hook lê a
// lista POR INTEIRO, página a página, só com os campos que o seletor usa (id + nome). A busca refaz a varredura do
// zero; a página 1 chega primeiro e as seguintes vão sendo acrescentadas (a tela nunca trava esperando tudo).
export type UserYardOption = { readonly id: string; readonly name: string };

export type UserYardOptionsState = {
  readonly yards: readonly UserYardOption[];
  readonly source: "api" | "mock" | "fallback";
  readonly loading: boolean;
  readonly loadingMore: boolean;
  readonly error: string | null;
  readonly search: string;
  readonly setSearch: (next: string) => void;
  readonly retry: () => void;
};

const PAGE_SIZE = 20;

export function useUserYardOptions(context: YardsApiContext, enabled = true): UserYardOptionsState {
  const [yards, setYards] = useState<readonly UserYardOption[]>([]);
  const [source, setSource] = useState<"api" | "mock" | "fallback">("api");
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [attempt, setAttempt] = useState(0);

  const requestSeq = useRef(0);
  const cancelled = useRef(false);

  useEffect(() => {
    // B-USUARIOS-POR-PATIO F2 — a carga continua PREGUIÇOSA na edição (EM-J2-R3): o hook só lê os pátios quando a seção
    // de escopo está ABERTA (`enabled`), nunca ao montar o modal, para não acordar o servidor antes da hora.
    if (!enabled) return;
    const seq = ++requestSeq.current;
    cancelled.current = false;
    let disposed = false;
    setLoading(true);
    setError(null);
    setSource("api");

    const cleanSearch = search.trim();

    const gather = async () => {
      const collected: UserYardOption[] = [];
      let offset = 0;
      let total = Number.POSITIVE_INFINITY;

      try {
        while (offset < total) {
          if (disposed || seq !== requestSeq.current) return;
          const page = await listYardsFromApi(context, {
            search: cleanSearch,
            isActive: "all",
            limit: PAGE_SIZE,
            offset,
          });
          if (disposed || seq !== requestSeq.current) return;

          if (page.source === "fallback") {
            setSource("fallback");
            setError(page.fallbackReason ?? "Não foi possível carregar os pátios.");
            setLoading(false);
            setLoadingMore(false);
            return;
          }
          if (page.source === "mock") setSource("mock");

          for (const item of page.items) collected.push({ id: item.id, name: item.name });
          total = page.pagination.total;
          offset += PAGE_SIZE;
          if (page.items.length === 0) break;
        }

        if (disposed || seq !== requestSeq.current) return;
        setYards(collected);
        setLoading(false);
        setLoadingMore(false);
      } catch {
        if (disposed || seq !== requestSeq.current) return;
        setSource("fallback");
        setError("Não foi possível carregar os pátios.");
        setLoading(false);
        setLoadingMore(false);
      }
    };

    // A primeira página chega rápido; o restante é acrescentado em sequência. `loadingMore` cobre as páginas após a 1ª.
    void gather();

    return () => {
      cancelled.current = true;
      disposed = true;
    };
  }, [context, search, attempt, enabled]);

  const retry = useCallback(() => setAttempt((current) => current + 1), []);

  return { yards, source, loading, loadingMore, error, search, setSearch, retry };
}