import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError } from "../../../services/api/client";
import { fetchDispatches } from "./notifications.service";
import type { LoadStatus, NotificationDispatch, NotificationsApiContext } from "./notifications.types";

// B-LEG-M08-05b — os envios de UMA notificação (`GET …/notifications/:id/dispatches`), lidos uma vez quando o detalhe
// abre e de novo depois de cada escrita (a leitura canônica; nada é montado no cliente). Falha depois de já ter dado
// vira "dados desatualizados" (a lista fica); 403 vira "acesso não permitido". Resposta antiga que chega depois de uma
// nova é descartada (troca rápida de linha).
export function useNotificationDispatches(context: NotificationsApiContext, processId: string, notificationId: string) {
  const [items, setItems] = useState<NotificationDispatch[]>([]);
  const [status, setStatus] = useState<LoadStatus>("loading");
  const [stale, setStale] = useState(false);
  const loadedOnce = useRef(false);
  const request = useRef(0);

  const refresh = useCallback(async () => {
    const current = ++request.current;
    try {
      const next = await fetchDispatches(context, processId, notificationId);
      if (current !== request.current) return;
      setItems(next);
      setStatus("ready");
      setStale(false);
      loadedOnce.current = true;
    } catch (error) {
      if (current !== request.current) return;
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
  }, [context, notificationId, processId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { items, status, stale, refresh };
}
