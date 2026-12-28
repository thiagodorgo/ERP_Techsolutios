import { useEffect, useState } from "react";

import { ApiError } from "../../../services/api/client";
import type { LegacyInspection } from "./legacy-inspections.logic";
import { listLegacyInspections } from "./processes.service";
import type { ProcessesApiContext } from "./processes.types";

export type LegacyInspectionsState =
  | { readonly status: "hidden" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly inspections: readonly LegacyInspection[] }
  | { readonly status: "denied" }
  | { readonly status: "error" };

// As três chaves que a rota exige. Sem elas a seção não existe para o perfil e nada é pedido.
const REQUIRED = ["impound:read", "legacy_archive:read", "legacy_archive:read_yard"] as const;

export function useLegacyInspections(processId: string, context: ProcessesApiContext, enabled = true) {
  const allowed = enabled && REQUIRED.every((permission) => context.permissions?.includes(permission));
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ processId: string; context: ProcessesApiContext; state: LegacyInspectionsState } | null>(null);

  useEffect(() => {
    if (!allowed) return;
    let active = true;
    setResult({ processId, context, state: { status: "loading" } });
    void listLegacyInspections(context, processId)
      .then((inspections) => { if (active) setResult({ processId, context, state: { status: "ready", inspections } }); })
      .catch((error: unknown) => {
        if (!active) return;
        const denied = error instanceof ApiError && [401, 403].includes(error.status);
        setResult({ processId, context, state: { status: denied ? "denied" : "error" } });
      });
    return () => { active = false; };
  }, [processId, context, allowed, attempt]);

  const state: LegacyInspectionsState = !allowed ? { status: "hidden" }
    : result?.processId === processId && result.context === context ? result.state : { status: "loading" };
  return { state, retry: () => setAttempt((value) => value + 1) };
}
