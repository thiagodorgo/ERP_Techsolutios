import { useCallback, useEffect, useRef, useState } from "react";
import { useAutoRefresh } from "../../hooks/useAutoRefresh";
import { useTenantContext } from "../../providers/TenantProvider";
import { ApiError } from "../../services/api/client";
import { readCurrentRollback, type RollbackView } from "./legacy-rollback.service";

type Load =
  | { status: "loading" | "empty" }
  | { status: "error"; message: string; forbidden: boolean }
  | { status: "ready"; view: RollbackView; stale: boolean };

export function useCurrentRollback() {
  const { activeContext } = useTenantContext();
  const tenantId = activeContext?.tenantId;
  const [snapshot, setSnapshot] = useState<{ tenantId?: string; result: Load }>({ result: { status: "loading" } });
  const inFlight = useRef<AbortController | null>(null);
  const refresh = useCallback(async (background = false) => {
    if (!tenantId || (background && inFlight.current)) return;
    inFlight.current?.abort();
    const request = new AbortController();
    inFlight.current = request;
    if (!background) setSnapshot({ tenantId, result: { status: "loading" } });
    try {
      const view = await readCurrentRollback(tenantId, request.signal);
      if (!request.signal.aborted) {
        setSnapshot({ tenantId, result: view ? { status: "ready", view, stale: false } : { status: "empty" } });
      }
    } catch (error) {
      if (request.signal.aborted) return;
      const forbidden = error instanceof Error && error.cause instanceof ApiError &&
        (error.cause.status === 401 || error.cause.status === 403);
      setSnapshot((previous) => ({
        tenantId,
        result: !forbidden && background && previous.tenantId === tenantId && previous.result.status === "ready"
          ? { ...previous.result, stale: true }
          : { status: "error", forbidden, message: forbidden
              ? "Seu perfil não tem acesso ao acompanhamento da volta."
              : "Não foi possível consultar a volta. Tente novamente." },
      }));
    } finally {
      if (inFlight.current === request) inFlight.current = null;
    }
  }, [tenantId]);

  useEffect(() => {
    void refresh();
    return () => {
      inFlight.current?.abort();
      inFlight.current = null;
    };
  }, [refresh]);
  useAutoRefresh(refresh, { enabled: Boolean(tenantId) });
  return {
    tenantId,
    result: snapshot.tenantId === tenantId ? snapshot.result : { status: "loading" } as const,
    refresh,
  };
}
