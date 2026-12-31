import { useEffect, useState } from "react";

import { ApiError } from "../../../services/api/client";
import type { LegacyInspection } from "./legacy-inspections.logic";
import { listLegacyInspections } from "./processes.service";
import type { ProcessesApiContext } from "./processes.types";

export type LegacyInspectionsState =
  | { readonly status: "hidden" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly inspections: readonly LegacyInspection[]; readonly stale: boolean }
  | { readonly status: "denied" }
  | { readonly status: "error" };

// As três chaves que a rota exige. Sem elas a seção não existe para o perfil e nada é pedido.
const REQUIRED = ["impound:read", "legacy_archive:read", "legacy_archive:read_yard"] as const;

// O que já foi lido só continua à vista para o mesmo processo, na mesma organização, filial e perfil.
const scopeOf = (processId: string, context: ProcessesApiContext) => JSON.stringify([processId, context.tenantId, context.branchId, context.role]);

export function useLegacyInspections(processId: string, context: ProcessesApiContext, enabled = true) {
  const allowed = enabled && REQUIRED.every((permission) => context.permissions?.includes(permission));
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ scope: string; context: ProcessesApiContext; state: LegacyInspectionsState } | null>(null);
  const scope = scopeOf(processId, context);

  useEffect(() => {
    if (!allowed) return;
    let active = true;
    const settle = (state: LegacyInspectionsState) => { if (active) setResult({ scope, context, state }); };
    setResult((previous) => previous?.scope === scope && previous.state.status === "ready" ? previous : { scope, context, state: { status: "loading" } });
    void listLegacyInspections(context, processId)
      .then((inspections) => settle({ status: "ready", inspections, stale: false }))
      .catch((error: unknown) => {
        // Recusa de acesso apaga o que estava à vista; falha de conexão mantém a última lista, com o aviso.
        if (error instanceof ApiError && [401, 403].includes(error.status)) return settle({ status: "denied" });
        if (!active) return;
        setResult((previous) => previous?.scope === scope && previous.state.status === "ready"
          ? { scope, context, state: { ...previous.state, stale: true } }
          : { scope, context, state: { status: "error" } });
      });
    return () => { active = false; };
  }, [processId, context, scope, allowed, attempt]);

  const state: LegacyInspectionsState = !allowed ? { status: "hidden" }
    : result?.scope === scope && (result.context === context || result.state.status === "ready") ? result.state : { status: "loading" };
  return { state, retry: () => setAttempt((value) => value + 1) };
}
