import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { isMockMode } from "../../../config/env";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ApiError } from "../../../services/api/client";
import { isQueueTarget, toNotifyQuery, trailQuery } from "./notifications.adapter";
import { fetchToNotify, fetchTrail } from "./notifications.service";
import type { LoadStatus, NotificationKind, NotificationsApiContext, NotificationsTarget, ToNotifyResult, TrailResult } from "./notifications.types";
import type { WorkTrail } from "./workQueue";

const EMPTY_QUEUE: ToNotifyResult = {
  items: [], total: 0, page: 1, pageSize: 25,
  counts: { overdue: 0, dueSoon: 0, due8To14: 0, due15To21: 0, dueAfter21: 0, all: 0 },
  lastAutomaticRefreshAt: null, nextAutomaticRefreshAt: null, preferredChannel: null,
};
const EMPTY_TRAIL: TrailResult = { items: [], total: 0, page: 1, pageSize: 25, counts: { DUE: 0, ISSUED: 0, WAIVED: 0, FAILED: 0 }, deliveryCounts: { awaitingReturn: 0, returnedUndelivered: 0 } };
const EMPTY_WORK: WorkTrail = { awaiting: [], returned: [] };

// B-LEG-M01-08 — carrega as DUAS filas numa passada: a lista ativa na página pedida e a outra só pela contagem (os
// blocos clicáveis mostram os números das duas). Falha depois de já ter dado vira "dados desatualizados" (a lista
// fica); 403 vira "acesso não permitido"; modo de demonstração devolve vazio (D-007, nada fabricado).
// B-NOTIF-OPCAO-C — sem filtro, a Fila de trabalho mostra as cartas junto dos prazos: a trilha é lida com os dois filtros
// de entrega que o servidor já aceita, na mesma página da fila.
export function useNotificationQueues(target: NotificationsTarget | null, plate: string, page: number, pageSize: number, kind: NotificationKind | null = null) {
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
  const [work, setWork] = useState<WorkTrail>(EMPTY_WORK);
  // De qual filtro é a leitura que está na tela: se a leitura nova falhar, as linhas continuam agrupadas por ele.
  const [dataTarget, setDataTarget] = useState<NotificationsTarget | null | undefined>(undefined);
  const [dueOutside, setDueOutside] = useState<number | undefined>(undefined);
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
      setWork(EMPTY_WORK);
      setStatus("ready");
      return;
    }
    const queueActive = isQueueTarget(target);
    const id = ++request.current;
    // As reapresentações devidas entram na fila e em "Notificar agora"; nos outros filtros só a contagem do cartão interessa.
    const listRepairs = target === null || target === "vencidas";
    const readRepairs = (kind === null || kind === "REPAIR_PRESENTATION_OVERDUE");
    try {
      const [nextRepairs, nextQueue, nextTrail, nextReturned] = await Promise.all([
        readRepairs ? fetchTrail(context, trailQuery("devidas", plate, listRepairs ? page : 1, listRepairs ? pageSize : 1, "REPAIR_PRESENTATION_OVERDUE")) : null,
        fetchToNotify(context, toNotifyQuery(queueActive ? target : null, plate, queueActive ? page : 1, queueActive ? pageSize : 1, kind)),
        target === null
          ? fetchTrail(context, trailQuery("aguardando-retorno", plate, page, pageSize, kind))
          : fetchTrail(context, trailQuery(queueActive ? null : target, plate, queueActive ? 1 : page, queueActive ? 1 : pageSize, kind)),
        target === null ? fetchTrail(context, trailQuery("cartas-devolvidas", plate, page, pageSize, kind)) : null,
      ]);
      // Com placa ou tipo, as contagens já vêm recortadas: para dizer quantos prazos ficaram de fora, lê sem filtro.
      const outside = nextQueue.total === 0 && (plate.trim() || kind)
        ? await fetchToNotify(context, toNotifyQuery(null, "", 1, 1)).then((all) => all.counts.all, () => undefined)
        : undefined;
      if (id !== request.current) return;
      const repairs = (nextRepairs?.items ?? []).filter((item) => item.kind === "REPAIR_PRESENTATION_OVERDUE" && item.status === "DUE");
      const repairsTotal = nextRepairs && repairs.length === nextRepairs.items.length ? nextRepairs.total : repairs.length;
      setWork(nextReturned ? { awaiting: nextTrail.items, returned: nextReturned.items, repairs, repairsTotal } : { ...EMPTY_WORK, repairs: listRepairs ? repairs : [], repairsTotal });
      setDataTarget(target);
      setDueOutside(outside);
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
  }, [activeContext, context, kind, page, pageSize, plate, target]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { queue, trail, work, dataTarget, dueOutside, status, stale, lastUpdatedAt, refresh, context };
}
