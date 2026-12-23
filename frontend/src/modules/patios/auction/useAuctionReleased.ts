import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ApiError } from "../../../services/api/client";
import { listAuctionReleasedProcesses } from "./auction.service";
import type { AuctionApiContext, AuctionReleasedRow } from "./auction.types";

// B-FECHA-PATIO-QR-LEILAO (06L) — hook da aba "Liberados por leilão". Só consulta quando a aba está ativa, UMA
// consulta por página (a paginação é do servidor) e auto-atualiza em segundo plano. 403 → "acesso não permitido";
// outro erro → erro com "tentar de novo"; falha só em segundo plano mantém a lista e acende "dados desatualizados".
// D-007: modo mock devolve vazio honesto (o serviço já o faz).

export type AuctionReleasedStatus = "ready" | "error" | "forbidden";

export type UseAuctionReleasedResult = {
  readonly rows: readonly AuctionReleasedRow[];
  readonly total: number;
  readonly status: AuctionReleasedStatus;
  readonly loading: boolean;
  readonly stale: boolean;
  readonly lastUpdatedAt: string | null;
  readonly refresh: (background?: boolean) => Promise<void>;
};

export function useAuctionReleased(enabled: boolean, page: number): UseAuctionReleasedResult {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const canRead = can("impound:read");

  const context = useMemo<AuctionApiContext>(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [session?.accessToken, activeContext],
  );

  const [rows, setRows] = useState<readonly AuctionReleasedRow[]>([]);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState<AuctionReleasedStatus>("ready");
  const [loading, setLoading] = useState(false);
  const [stale, setStale] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);

  // Só a consulta mais recente vale: resposta atrasada (de outra página ou de uma atualização em segundo plano) é descartada.
  const latest = useRef(0);

  const reload = useCallback(
    async (background = false) => {
      if (!enabled) return;
      if (!activeContext || !canRead) {
        setRows([]);
        setTotal(0);
        setStatus(canRead ? "ready" : "forbidden");
        return;
      }
      const mine = ++latest.current;
      if (!background) {
        // Troca de página (ou nova carga): as linhas da consulta anterior não ficam sob o rodapé novo.
        setRows([]);
        setTotal(0);
        setLoading(true);
      }
      try {
        const result = await listAuctionReleasedProcesses(context, { page });
        if (mine !== latest.current) return;
        setRows(result.items);
        setTotal(result.total);
        setStatus("ready");
        setStale(false);
        setLastUpdatedAt(new Date().toISOString());
      } catch (error) {
        if (mine !== latest.current) return;
        if (background) {
          setStale(true);
        } else {
          setRows([]);
          setTotal(0);
          setStatus(classifyReleasedLoad(error).kind);
        }
      } finally {
        if (mine === latest.current) setLoading(false);
      }
    },
    [enabled, context, canRead, activeContext, page],
  );

  useEffect(() => {
    void reload();
  }, [reload]);

  useAutoRefresh(reload, { enabled: Boolean(enabled && activeContext && canRead) });

  return { rows, total, status, loading, stale, lastUpdatedAt, refresh: reload };
}

// Classificação do erro de carga: 403 → "acesso não permitido"; qualquer outro → erro. (Âncora da mutação M-LL-04.)
function classifyReleasedLoad(error: unknown): { readonly kind: AuctionReleasedStatus } {
  if (error instanceof ApiError && error.status === 403) return { kind: "forbidden" } as const;
  return { kind: "error" } as const;
}
