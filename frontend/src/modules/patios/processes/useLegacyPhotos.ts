import { useEffect, useState } from "react";

import { ApiError } from "../../../services/api/client";
import type { LegacyPhoto } from "./legacy-photos.logic";
import { listLegacyPhotos } from "./processes.service";
import type { ProcessesApiContext } from "./processes.types";

export type LegacyPhotosState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly photos: readonly LegacyPhoto[] }
  | { readonly status: "denied" }
  | { readonly status: "error" };

export function useLegacyPhotos(processId: string, context: ProcessesApiContext) {
  const allowed = context.permissions?.includes("impound:read") ?? false;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ processId: string; context: ProcessesApiContext; state: LegacyPhotosState } | null>(null);

  useEffect(() => {
    if (!allowed) return;
    let active = true;
    setResult({ processId, context, state: { status: "loading" } });
    void listLegacyPhotos(context, processId)
      .then((photos) => { if (active) setResult({ processId, context, state: { status: "ready", photos } }); })
      .catch((error: unknown) => {
        if (!active) return;
        const denied = error instanceof ApiError && [401, 403].includes(error.status);
        setResult({ processId, context, state: { status: denied ? "denied" : "error" } });
      });
    return () => { active = false; };
  }, [processId, context, allowed, attempt]);

  const state: LegacyPhotosState = !allowed ? { status: "denied" }
    : result?.processId === processId && result.context === context ? result.state : { status: "loading" };
  return { state, retry: () => setAttempt((value) => value + 1) };
}
