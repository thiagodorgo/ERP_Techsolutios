import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError } from "../../services/api/client";
import { countYardPendingWorkOrders, listWorkOrderYardOptions } from "./work-orders.service";
import type { WorkOrdersApiContext, WorkOrderYardOption } from "./work-orders.types";

// Pátios que a pessoa pode pôr numa OS nova, e a escolha dela. O contexto vem por parâmetro (os diálogos são montados
// sem provedor de sessão). Leitura e escolha guardam a organização a que pertencem: trocar de organização com a tela
// aberta volta o campo ao vazio no mesmo desenho, e a resposta atrasada da anterior é descartada.

type LoadStatus = "loading" | "ready" | "error" | "forbidden";

export type WorkOrderYardChoice = {
  readonly status: LoadStatus;
  readonly yards: readonly WorkOrderYardOption[];
  /** O pátio que vai no pedido; vazio enquanto não há escolha válida. */
  readonly yardId: string;
  /** Falso quando não há como escolher: carregando, falha, sem permissão ou nenhum pátio. */
  readonly canSubmit: boolean;
  readonly select: (yardId: string) => void;
  readonly reload: () => void;
};

type Loaded = { readonly organization: string; readonly status: LoadStatus; readonly yards: readonly WorkOrderYardOption[] };

const NO_YARDS: readonly WorkOrderYardOption[] = [];

export function useWorkOrderYardOptions(context: WorkOrdersApiContext, preferredYardId?: string | null): WorkOrderYardChoice {
  const organization = `${context.tenantId ?? ""}|${context.branchId ?? ""}`;
  const ready = Boolean(context.tenantId);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [selection, setSelection] = useState<{ readonly organization: string; readonly yardId: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const contextRef = useRef(context);
  contextRef.current = context;

  useEffect(() => {
    if (!ready) return;
    let active = true;
    setLoaded(null);
    listWorkOrderYardOptions(contextRef.current).then(
      (yards) => {
        if (active) setLoaded({ organization, status: "ready", yards });
      },
      (error: unknown) => {
        const status = error instanceof ApiError && error.status === 403 ? "forbidden" : "error";
        if (active) setLoaded({ organization, status, yards: NO_YARDS });
      },
    );
    return () => {
      active = false;
    };
  }, [ready, organization, attempt]);

  const current = loaded?.organization === organization ? loaded : null;
  const status = current?.status ?? "loading";
  const yards = current?.yards ?? NO_YARDS;
  const wanted = selection?.organization === organization ? selection.yardId : (preferredYardId ?? "");
  // Um pátio só: é ele. Vários: só o que a pessoa escolheu (ou o da OS copiada), e só se ainda estiver na lista.
  const yardId = yards.length === 1 ? yards[0].id : yards.some((yard) => yard.id === wanted) ? wanted : "";

  const select = useCallback((next: string) => setSelection({ organization, yardId: next }), [organization]);
  const reload = useCallback(() => setAttempt((count) => count + 1), []);

  return { status, yards, yardId, canSubmit: status === "ready" && yards.length > 0, select, reload };
}

export type YardPendingCount =
  | { readonly status: "loading" | "hidden" | "error" }
  | { readonly status: "ready"; readonly total: number };

/**
 * As OS sem pátio, para quem vê a empresa inteira. `hidden` = o servidor recusou (ou não há o que perguntar): é o mesmo
 * predicado dele. A leitura pertence a uma organização; trocar de organização descarta a anterior.
 */
export function useYardPendingCount(context: WorkOrdersApiContext, enabled: boolean, revision: unknown = null): YardPendingCount {
  const organization = `${context.tenantId ?? ""}|${context.branchId ?? ""}`;
  const ready = enabled && Boolean(context.tenantId);
  const [loaded, setLoaded] = useState<{ readonly organization: string; readonly count: YardPendingCount } | null>(null);
  const contextRef = useRef(context);
  contextRef.current = context;

  useEffect(() => {
    if (!ready) return;
    let active = true;
    countYardPendingWorkOrders(contextRef.current).then(
      (total) => {
        if (active) setLoaded({ organization, count: total === null ? { status: "hidden" } : { status: "ready", total } });
      },
      () => {
        if (active) setLoaded({ organization, count: { status: "error" } });
      },
    );
    return () => {
      active = false;
    };
  }, [ready, organization, revision]);

  if (!ready) return { status: "hidden" };
  return loaded?.organization === organization ? loaded.count : { status: "loading" };
}
