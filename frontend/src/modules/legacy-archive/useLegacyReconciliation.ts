import { useEffect, useState } from "react";
import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { ApiError } from "../../services/api/client";
import { readLegacyReconciliation, type LegacyReconciliationReport } from "./legacy-reconciliation.service";

type State =
  | { readonly status: "loading" | "empty" | "not-found" | "forbidden" | "error" }
  | { readonly status: "success"; readonly report: LegacyReconciliationReport };

export function useLegacyReconciliation(batchId: string, allowed: boolean) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const token = session?.accessToken;
  const tenantId = activeContext?.tenantId;
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify([tenantId, batchId, attempt]);
  const [loaded, setLoaded] = useState<{ readonly token: string; readonly key: string; readonly state: State }>();

  useEffect(() => {
    if (!allowed || !token || !tenantId || !batchId) return;
    const controller = new AbortController();
    void readLegacyReconciliation({ tenantId, token }, batchId, controller.signal).then(
      (report) => {
        if (!controller.signal.aborted) setLoaded({ token, key, state: { status: "success", report } });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const code = error instanceof ApiError ? error.status : undefined;
        const status = code === 404 ? "not-found" : code === 403 ? "forbidden" : "error";
        setLoaded({ token, key, state: { status } });
      },
    );
    return () => controller.abort();
  }, [allowed, token, tenantId, batchId, key]);

  const state: State = !allowed ? { status: "forbidden" } : !batchId ? { status: "empty" }
    : loaded?.key === key && loaded.token === token ? loaded.state : { status: "loading" };
  return { state, refresh: () => setAttempt((value) => value + 1) };
}
