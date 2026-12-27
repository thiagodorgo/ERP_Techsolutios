import { useEffect, useState } from "react";

import { ApiError } from "../../../services/api/client";
import type { LegacyMedia } from "./legacy-media.logic";
import { listLegacyMedia } from "./processes.service";
import type { ProcessesApiContext } from "./processes.types";

export type LegacyMediaState =
  | { readonly status: "hidden" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly media: LegacyMedia }
  | { readonly status: "denied" }
  | { readonly status: "error" };

// As quatro chaves que o servidor exige. Sem elas a seção não existe para o perfil e nada é pedido.
const REQUIRED = ["impound:read", "legacy_archive:read", "legacy_archive:read_yard", "legacy_archive:read_media"] as const;

export function useLegacyMedia(processId: string, context: ProcessesApiContext) {
  const allowed = REQUIRED.every((permission) => context.permissions?.includes(permission));
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ processId: string; context: ProcessesApiContext; state: LegacyMediaState } | null>(null);

  useEffect(() => {
    if (!allowed) return;
    let active = true;
    setResult({ processId, context, state: { status: "loading" } });
    void listLegacyMedia(context, processId)
      .then((media) => { if (active) setResult({ processId, context, state: { status: "ready", media } }); })
      .catch((error: unknown) => {
        if (!active) return;
        const denied = error instanceof ApiError && [401, 403].includes(error.status);
        setResult({ processId, context, state: { status: denied ? "denied" : "error" } });
      });
    return () => { active = false; };
  }, [processId, context, allowed, attempt]);

  const state: LegacyMediaState = !allowed ? { status: "hidden" }
    : result?.processId === processId && result.context === context ? result.state : { status: "loading" };
  return { state, retry: () => setAttempt((value) => value + 1) };
}
