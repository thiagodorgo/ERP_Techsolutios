import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ApiError } from "../../../services/api/client";
import { listInspectionReview } from "./inspection-review.service";
import {
  EMPTY_INSPECTION_REVIEW,
  type InspectionReviewApiContext,
  type InspectionReviewData,
  type InspectionReviewQuery,
} from "./inspection-review.types";

// B-LEG-M02-09 — hook da Conferência de vistorias. Estados da tela (§7): carregando, erro, acesso não permitido (403
// do servidor) e dados desatualizados (a atualização em segundo plano falhou, mas a lista que está na tela fica).
// Guarda de resposta velha: só a última consulta pedida escreve na tela.

export type InspectionReviewStatus = "loading" | "ready" | "error" | "forbidden";

export function useInspectionReview(query: InspectionReviewQuery) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [data, setData] = useState<InspectionReviewData>(EMPTY_INSPECTION_REVIEW);
  const [status, setStatus] = useState<InspectionReviewStatus>("loading");
  const [stale, setStale] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const requestId = useRef(0);

  const context = useMemo<InspectionReviewApiContext>(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );

  const refresh = useCallback(
    async (background = false) => {
      if (!activeContext) return;
      const current = ++requestId.current;
      if (!background) setStatus((previous) => (previous === "ready" ? previous : "loading"));
      try {
        const next = await listInspectionReview(context, query);
        if (current !== requestId.current) return;
        setData(next);
        setStatus("ready");
        setStale(false);
        setLastUpdatedAt(new Date().toISOString());
      } catch (error) {
        if (current !== requestId.current) return;
        if (error instanceof ApiError && error.status === 403) {
          setStatus("forbidden");
          return;
        }
        // Já havia lista na tela: ela fica, marcada como desatualizada. Sem lista: estado de erro.
        setStatus((previous) => {
          if (previous === "ready") {
            setStale(true);
            return previous;
          }
          return "error";
        });
      }
    },
    [activeContext, context, query],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { data, status, stale, lastUpdatedAt, refresh, context, userId: session?.user?.id ?? null, tenantId: activeContext?.tenantId ?? null };
}
