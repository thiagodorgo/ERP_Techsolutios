import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { isMockMode } from "../../../config/env";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ApiError } from "../../../services/api/client";
import { isQueueTarget, toNotifyQuery, trailQuery } from "./notifications.adapter";
import { fetchToNotify, fetchTrail } from "./notifications.service";
import type { LoadStatus, NotificationsApiContext, NotificationsTarget, ToNotifyResult, TrailResult } from "./notifications.types";

const EMPTY_QUEUE: ToNotifyResult = {
  items: [], total: 0, page: 1, pageSize: 25,
  counts: { overdue: 0, dueSoon: 0, due8To14: 0, due15To21: 0, dueAfter21: 0, all: 0 },
  lastAutomaticRefreshAt: null, nextAutomaticRefreshAt: null, preferredChannel: null,
};
const EMPTY_TRAIL: TrailResult = { items: [], total: 0, page: 1, pageSize: 25, counts: { DUE: 0, ISSUED: 0, WAIVED: 0, FAILED: 0 }, deliveryCounts: { awaitingReturn: 0, returnedUndelivered: 0 } };

// B-LEG-M01-08 — carrega as DUAS filas numa passada: a lista ativa na página pedida e a outra só pela contagem (os
// blocos clicáveis mostram os números das duas). Falha depois de já ter dado vira "dados desatualizados" (a lista
// fica); 403 vira "acesso não permitido"; modo de demonstração devolve vazio (D-007, nada fabricado).
export function useNotificationQueues(target: NotificationsTarget | null, plate: string, page: number, pageSize: number) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const context = useMemo<NotificationsApiContext>(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );

  const [queue, setQueue] = useState<ToNotifyResult>(EMPTY_QUEUE);
  const [trail, setTrail] = useState<TrailResult>(EMPTY_TRAIL);
  const [status, setStatus] = useState<LoadStatus>("loading");
  const [stale, setStale] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);
  const loadedOnce = useRef(false);
  // Só a leitura mais nova entra: a resposta atrasada do cartão, da placa ou da organização anterior é descartada.
  const request = useRef(0);

  const refresh = useCallback(async () => {
    if (!activeContext) return;
    if (isMockMode()) {
      setQueue(EMPTY_QUEUE);
      setTrail(EMPTY_TRAIL);
      setStatus("ready");
      return;
    }
    const queueActive = isQueueTarget(target);
    const id = ++request.current;
    try {
      const [nextQueue, nextTrail] = await Promise.all([
        fetchToNotify(context, toNotifyQuery(queueActive ? target : null, plate, queueActive ? page : 1, queueActive ? pageSize : 1)),
        fetchTrail(context, trailQuery(queueActive ? null : target, plate, queueActive ? 1 : page, queueActive ? 1 : pageSize)),
      ]);
      if (id !== request.current) return;
      setQueue(nextQueue);
      setTrail(nextTrail);
      setStatus("ready");
      setStale(false);
      setLastUpdatedAt(new Date());
      loadedOnce.current = true;
    } catch (error) {
      if (id !== request.current) return;
      if (error instanceof ApiError && error.status === 403) {
        setStatus("forbidden");
        return;
      }
      if (loadedOnce.current) {
        setStale(true);
        return;
      }
      setStatus("error");
    }
  }, [activeContext, context, page, pageSize, plate, target]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { queue, trail, status, stale, lastUpdatedAt, refresh, context };
}
