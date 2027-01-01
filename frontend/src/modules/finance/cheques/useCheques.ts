import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { createLatestRequestGate } from "../../../hooks/latestRequestGate";
import { useFinanceApiContext } from "../accounts/useFinancialAccounts";
import { listCheques } from "./cheques.service";
import { CHEQUE_STATUSES, type Cheque, type ChequeDirection, type ChequeFilters, type ChequeStatus, type ChequesData } from "./cheques.types";

// B-SAN3-24 (24a) — leitura da lista de cheques, com TODO filtro aplicado no SERVIDOR (`GET /cheques`), e as contagens
// por situação (o `total` que o servidor devolve, pedido com `limit=1`). Atualização em 2º plano que falha com dado
// anterior → `stale` (o dado fica); falha sem dado anterior → erro (403 → acesso não permitido), nunca lista vazia.
//
// "Pendentes" (N-02 da crítica r2): a lista do servidor filtra a situação por IGUALDADE a um valor só, e pendente quer
// dizer registrado OU depositado. A tela pede as duas situações ao servidor (2 consultas, cada uma com o seu total) e
// mostra as duas contagens lado a lado, sem somar no navegador. Todas as páginas das duas situações são lidas
// antes dos filtros de vínculo; falha posterior invalida o conjunto, sem publicar uma lista pela metade.

export type ChequeListFilter = {
  readonly status: ChequeStatus | "pending" | null;
  readonly direction: ChequeDirection | null;
  readonly accountId: string | null;
  /** Vínculo com título, aplicado sobre os carregados (o servidor não filtra por "tem título"). */
  readonly link: "linked" | "unlinked" | null;
  /** "Sem bom-para": cheque sem data e sem a marca de à vista. Vai ao servidor e convive com os demais filtros. */
  readonly missingSettlement?: boolean;
};

export const EMPTY_FILTER: ChequeListFilter = { status: null, direction: null, accountId: null, link: null };

/** J-547 C3-04 — o recorte de vínculo, igual na lista paginada e nos pendentes. */
export function byLink(items: readonly Cheque[], link: ChequeListFilter["link"]): readonly Cheque[] {
  if (link === "linked") return items.filter((cheque) => cheque.titleId !== null);
  if (link === "unlinked") return items.filter((cheque) => cheque.titleId === null);
  return items;
}

export type ChequeList = {
  readonly items: readonly Cheque[];
  /** Total do servidor para o filtro (no modo "pendentes", `null`: veja `pendingTotals`). */
  readonly total: number | null;
  readonly pendingTotals: { readonly registered: number; readonly deposited: number } | null;
  /** No modo "pendentes": as duas situações foram lidas até o fim. */
  readonly complete: boolean;
  readonly loading: boolean;
  readonly failed: boolean;
  readonly forbidden: boolean;
  readonly stale: boolean;
  readonly lastUpdatedAt: string | null;
};

const SERVER_MAX = 100;

function baseFilters(filter: ChequeListFilter): ChequeFilters {
  return {
    ...(filter.direction ? { direction: filter.direction } : {}),
    ...(filter.accountId ? { accountId: filter.accountId } : {}),
    ...(filter.missingSettlement ? { missingSettlement: true } : {}),
  };
}

type Loaded = { readonly items: readonly Cheque[]; readonly total: number | null; readonly pendingTotals: ChequeList["pendingTotals"]; readonly complete: boolean };

export function useCheques(filter: ChequeListFilter, page: { readonly offset: number; readonly limit: number }, options: { readonly enabled: boolean; readonly allPages?: boolean }) {
  const { context, ready } = useFinanceApiContext();
  const [data, setData] = useState<Loaded>({ items: [], total: 0, pendingTotals: null, complete: true });
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<{ readonly status: number | null } | null>(null);
  const [stale, setStale] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const hasGood = useRef(false);
  // B-GRV-TELA-TROCA-DE-REGISTRO (F2, CA-09): só a leitura mais nova vale. A resposta atrasada de um filtro anterior não
  // altera lista, erro, data, aviso de desatualização nem carregamento; perder o contexto invalida o que está em voo.
  const listGate = useRef(createLatestRequestGate()).current;
  const key = JSON.stringify({ filter, page, allPages: options.allPages === true });
  // G1 (voto j1 c1, CA-09): a recarga relê o recorte ATUAL na hora da chamada — a conclusão de uma gravação pode
  // acontecer depois de o filtro já ter trocado, e o `refresh` capturado por um fechamento antigo (a recarga
  // pós-escrita da tela, `ChequesPage.afterWrite`) não pode reler o filtro anterior e sobrescrever a lista atual;
  // a resposta atrasada de verdade segue barrada pelo `listGate`. Ao abrir o calendário, o mesmo callback
  // também precisa usar o estado atual de habilitação, antes que o novo efeito dispare a leitura.
  const query = useRef({ key, enabled: options.enabled });
  useLayoutEffect(() => {
    query.current = { key, enabled: options.enabled };
  }, [key, options.enabled]);

  const refresh = useCallback(
    async (background = false) => {
      const { enabled, key: currentKey } = query.current;
      if (!ready || !enabled) {
        listGate.invalidate();
        setLoading(false);
        return;
      }
      const ticket = listGate.begin();
      if (!background) setLoading(true);
      const { filter: f, page: p, allPages } = JSON.parse(currentKey) as { filter: ChequeListFilter; page: { offset: number; limit: number }; allPages: boolean };
      let next: Loaded | null = null;
      let failedWith: ChequesData | null = null;
      if (f.status === "pending") {
        const [registered, deposited] = await Promise.all([
          listCheques(context, { ...baseFilters(f), status: "registered", limit: SERVER_MAX }, true),
          listCheques(context, { ...baseFilters(f), status: "deposited", limit: SERVER_MAX }, true),
        ]);
        const bad = [registered, deposited].find((part) => part.source === "fallback");
        if (bad) failedWith = bad;
        else {
          const items = [...registered.items, ...deposited.items];
          next = {
            items: byLink(items, f.link),
            total: null,
            pendingTotals: { registered: registered.pagination.total, deposited: deposited.pagination.total },
            complete: registered.pagination.total <= registered.items.length && deposited.pagination.total <= deposited.items.length,
          };
        }
      } else {
        const result = await listCheques(context, { ...baseFilters(f), ...(f.status ? { status: f.status } : {}), limit: p.limit, offset: p.offset }, allPages);
        if (result.source === "fallback") failedWith = result;
        else next = { items: byLink(result.items, f.link), total: result.pagination.total, pendingTotals: null, complete: true };
      }
      if (!listGate.isLatest(ticket)) return;
      if (next) {
        setData(next);
        setFailure(null);
        hasGood.current = true;
        setStale(false);
        setLastUpdatedAt(new Date().toISOString());
      } else if (hasGood.current && background) {
        setStale(true);
      } else {
        setFailure({ status: failedWith?.fallbackStatus ?? null });
      }
      setLoading(false);
    },
    [context, listGate, ready],
  );

  useEffect(() => {
    void refresh();
  }, [key, options.enabled, refresh]);

  const replaceItem = useCallback((cheque: Cheque) => {
    setData((current) => ({ ...current, items: current.items.map((item) => (item.id === cheque.id ? cheque : item)) }));
  }, []);

  const list: ChequeList = {
    ...data,
    loading,
    failed: failure !== null,
    forbidden: failure?.status === 403,
    stale,
    lastUpdatedAt,
  };
  return { list, refresh, replaceItem, context };
}

export type ChequeCounts = Readonly<Record<ChequeStatus, number | null>>;

const NO_COUNTS = Object.fromEntries(CHEQUE_STATUSES.map((status) => [status, null])) as ChequeCounts;

/**
 * O total de cada situação, do servidor (`limit=1`), no mesmo recorte de direção e conta da lista.
 * J-547 C3-07 e C3-08 (§7): `loading` enquanto a 1ª leitura do recorte não voltou (a tela mostra esqueleto, nunca
 * "indisponível"); numa releitura que falha, cada situação MANTÉM o último número bom (dado desatualizado, sem trocar a
 * tela) e só fica `null` se nunca houve número.
 */
export function useChequeCounts(direction: ChequeDirection | null, accountId: string | null, options: { readonly enabled: boolean }) {
  const { context, ready } = useFinanceApiContext();
  const [counts, setCounts] = useState<ChequeCounts>(NO_COUNTS);
  const [loading, setLoading] = useState(true);
  const [stale, setStale] = useState(false);
  const scope = `${direction ?? ""}|${accountId ?? ""}`;
  const loadedScope = useRef<string | null>(null);
  // B-GRV-TELA-TROCA-DE-REGISTRO (F2, CA-09): uma senha de leitura por hook — a contagem atrasada do recorte anterior
  // não substitui a do recorte atual nem liga o aviso de desatualização; perder o contexto invalida o que está em voo.
  const countsGate = useRef(createLatestRequestGate()).current;
  // G1 (voto j1 c1, CA-09): como na lista — o `refresh` capturado por fechamento antigo relê o recorte ATUAL.
  const scopeRef = useRef({ direction, accountId, scope });
  const refresh = useCallback(async () => {
    if (!ready || !options.enabled) {
      countsGate.invalidate();
      setLoading(false);
      return;
    }
    const { direction: d, accountId: a, scope: s } = scopeRef.current;
    const ticket = countsGate.begin();
    if (loadedScope.current !== s) setLoading(true);
    const results = await Promise.all(
      CHEQUE_STATUSES.map((status) =>
        listCheques(context, { status, limit: 1, ...(d ? { direction: d } : {}), ...(a ? { accountId: a } : {}) }),
      ),
    );
    if (!countsGate.isLatest(ticket)) return;
    const sameScope = loadedScope.current === s;
    setCounts((current) =>
      Object.fromEntries(
        CHEQUE_STATUSES.map((status, index) => [status, results[index].source === "fallback" ? (sameScope ? current[status] : null) : results[index].pagination.total]),
      ) as ChequeCounts,
    );
    setStale(sameScope && results.some((result) => result.source === "fallback"));
    loadedScope.current = s;
    setLoading(false);
  }, [context, countsGate, ready, options.enabled]);
  useEffect(() => {
    scopeRef.current = { direction, accountId, scope };
    void refresh();
  }, [direction, accountId, scope, refresh]);
  return { counts, loading, stale, refresh };
}

export type AccountPendingCounts = Readonly<Record<string, { readonly registered: number | null; readonly deposited: number | null }>>;

/** Pendentes por conta (aparência B): registrados e depositados de cada conta, cada número do servidor. */
export function useChequeAccountCounts(accountIds: readonly string[], options: { readonly enabled: boolean }) {
  const { context, ready } = useFinanceApiContext();
  const [counts, setCounts] = useState<AccountPendingCounts>({});
  const idsKey = accountIds.join(",");
  const ids = useMemo(() => (idsKey ? idsKey.split(",") : []), [idsKey]);
  // B-GRV-TELA-TROCA-DE-REGISTRO (F2, CA-09): os pendentes por conta seguem a mesma guarda — a resposta do conjunto de
  // contas anterior não substitui a do atual; perder o contexto (ou a lista de contas) invalida o que está em voo.
  const accountsGate = useRef(createLatestRequestGate()).current;
  // G1 (voto j1 c1, CA-09): como na lista — o `refresh` capturado por fechamento antigo relê as contas ATUAIS.
  const idsRef = useRef(ids);
  const refresh = useCallback(async () => {
    if (!ready || !options.enabled || idsRef.current.length === 0) {
      accountsGate.invalidate();
      return;
    }
    const ticket = accountsGate.begin();
    const pairs = await Promise.all(
      idsRef.current.map(async (accountId) => {
        const [registered, deposited] = await Promise.all([
          listCheques(context, { accountId, status: "registered", limit: 1 }),
          listCheques(context, { accountId, status: "deposited", limit: 1 }),
        ]);
        return [
          accountId,
          {
            registered: registered.source === "fallback" ? null : registered.pagination.total,
            deposited: deposited.source === "fallback" ? null : deposited.pagination.total,
          },
        ] as const;
      }),
    );
    if (!accountsGate.isLatest(ticket)) return;
    setCounts(Object.fromEntries(pairs));
  }, [context, accountsGate, ready, options.enabled]);
  useEffect(() => {
    idsRef.current = ids;
    void refresh();
  }, [ids, refresh]);
  return { counts, refresh };
}
