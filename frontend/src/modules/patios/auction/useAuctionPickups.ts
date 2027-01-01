import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ApiError } from "../../../services/api/client";
import { listYardsFromApi } from "../yards/yards.service";
import { readAllPages } from "../../../services/api/read-all-pages";
import { countAuctionPickups, listAuctionPickups } from "./auction-pickups.service";
import type { AuctionPickupCounts, AuctionPickupOption, AuctionPickupQuery, AuctionPickupRow } from "./auction-pickups.types";
import type { AuctionApiContext } from "./auction.types";

// B-LEG-M06-06 (06c) — hook da aba "Retirados". Molde: `useAuctionReleased`. Só consulta com a aba aberta; a lista é uma
// consulta por recorte/página e os totais dos blocos não dependem do recorte. 403 → "acesso não permitido"; 400/404 → o
// filtro não vale (pátio fora do alcance, por exemplo); outro erro → erro; falha em segundo plano mantém a lista.

export type AuctionPickupsStatus = "ready" | "error" | "forbidden" | "invalid_filter";

export type UseAuctionPickupsResult = {
  readonly canRead: boolean;
  readonly rows: readonly AuctionPickupRow[];
  readonly total: number;
  readonly totalSold: string | null;
  readonly counts: AuctionPickupCounts;
  readonly yards: readonly AuctionPickupOption[];
  readonly status: AuctionPickupsStatus;
  readonly loading: boolean;
  readonly stale: boolean;
  readonly lastUpdatedAt: string | null;
  readonly refresh: (background?: boolean) => Promise<void>;
};

const NO_COUNTS: AuctionPickupCounts = { all: null, thisMonth: null, lastMonth: null, withoutInvoice: null };

export function useAuctionPickups(enabled: boolean, query: AuctionPickupQuery, today: string): UseAuctionPickupsResult {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  // As duas chaves que a rota exige; quem decide continua sendo o servidor.
  const canRead = can("impound:read") && can("screen:patios.auctions");
  const canReadYards = can("yard:read");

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
  const active = enabled && canRead && Boolean(activeContext);

  const [rows, setRows] = useState<readonly AuctionPickupRow[]>([]);
  const [total, setTotal] = useState(0);
  const [totalSold, setTotalSold] = useState<string | null>(null);
  const [counts, setCounts] = useState<AuctionPickupCounts>(NO_COUNTS);
  const [yards, setYards] = useState<readonly AuctionPickupOption[]>([]);
  const [status, setStatus] = useState<AuctionPickupsStatus>("ready");
  const [loading, setLoading] = useState(active);
  const [stale, setStale] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);

  // Só a consulta mais recente vale: resposta atrasada (de outro recorte ou página) é descartada.
  const latestList = useRef(0);
  const latestCounts = useRef(0);

  const loadList = useCallback(
    async (background: boolean) => {
      const mine = ++latestList.current;
      if (!active) {
        setRows([]);
        setTotal(0);
        setTotalSold(null);
        setLoading(false);
        return;
      }
      if (!background) {
        setRows([]);
        setTotal(0);
        setTotalSold(null);
        setLoading(true);
      }
      try {
        const page = await listAuctionPickups(context, query);
        if (mine !== latestList.current) return;
        setRows(page.items);
        setTotal(page.total);
        setTotalSold(page.totalSold);
        setStatus("ready");
        setStale(false);
        setLastUpdatedAt(new Date().toISOString());
      } catch (error) {
        if (mine !== latestList.current) return;
        const kind = classifyPickupsLoad(error);
        // Acesso retirado no meio do uso: a lista sai da tela na hora, mesmo em segundo plano.
        if (background && kind !== "forbidden") {
          setStale(true);
        } else {
          setRows([]);
          setTotal(0);
          setTotalSold(null);
          setStatus(kind);
        }
      } finally {
        if (mine === latestList.current) setLoading(false);
      }
    },
    [active, context, query],
  );

  const loadCounts = useCallback(async () => {
    const mine = ++latestCounts.current;
    const next = active ? await countAuctionPickups(context, today, query.source) : NO_COUNTS;
    if (mine === latestCounts.current) setCounts(next);
  }, [active, context, today, query.source]);

  useEffect(() => {
    void loadList(false);
  }, [loadList]);

  useEffect(() => {
    void loadCounts();
  }, [loadCounts]);

  useEffect(() => {
    if (!active || !canReadYards) {
      setYards([]);
      return undefined;
    }
    let cancelled = false;
    void readAllPages((page) => listYardsFromApi(context, page)).then((page) => {
      if (!cancelled) setYards(page.items.map((yard) => ({ id: yard.id, name: yard.name })));
    });
    return () => {
      cancelled = true;
    };
  }, [active, canReadYards, context]);

  const refresh = useCallback(
    async (background = false) => {
      await Promise.all([loadList(background), loadCounts()]);
    },
    [loadList, loadCounts],
  );
  useAutoRefresh(refresh, { enabled: active });

  return { canRead, rows, total, totalSold, counts, yards, status: canRead ? status : "forbidden", loading, stale, lastUpdatedAt, refresh };
}

function classifyPickupsLoad(error: unknown): AuctionPickupsStatus {
  if (error instanceof ApiError) {
    if (error.status === 403) return "forbidden";
    if (error.status === 400 || error.status === 404) return "invalid_filter";
  }
  return "error";
}
