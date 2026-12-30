import { useCallback, useEffect, useRef, useState } from "react";

import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { ApiError } from "../../../services/api/client";
import { getRelease } from "../release/release.service";
import type { ReleaseView } from "../release/release.types";
import type { ProcessesApiContext } from "./processes.types";
import { getYardExitComparison, type YardExitComparison } from "./yard-exit-comparison";

type Read = {
  readonly key: string;
  readonly data: YardExitComparison | null;
  readonly loaded: boolean;
  readonly denied: boolean;
  readonly failed: boolean;
  readonly loadedAt: string | null;
};

// B-LEG-M02-04 04c — molde: useProcessChecklistRuns. A leitura vale só para o processo e a organização que a pediram;
// falha de atualização mantém o último dado bom (a tela avisa que está desatualizado).
export function useYardExitComparison(context: ProcessesApiContext, processId: string, enabled: boolean) {
  const key = `${context.tenantId ?? ""}/${context.branchId ?? ""}/${processId}`;
  const empty: Read = { key, data: null, loaded: false, denied: false, failed: false, loadedAt: null };
  const [read, setRead] = useState<Read>(empty);
  const current = useRef(key);
  current.current = key;
  const latest = useRef(context);
  latest.current = context;

  const reload = useCallback(async () => {
    if (!enabled) return;
    try {
      const data = await getYardExitComparison(latest.current, processId);
      if (current.current === key) setRead({ key, data, loaded: true, denied: false, failed: false, loadedAt: new Date().toISOString() });
    } catch (error) {
      if (current.current !== key) return;
      const denied = error instanceof ApiError && (error.status === 403 || error.status === 401);
      setRead((before) => ({
        ...(before.key === key && !denied ? before : { key, data: null, loadedAt: null }),
        key,
        loaded: true,
        denied,
        failed: !denied,
      }));
    }
  }, [enabled, key, processId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useAutoRefresh(reload, { enabled });

  return { ...(read.key === key ? read : empty), reload };
}

/** A liberação pede a vistoria de saída? Quem decide é o servidor, pela conferência presente na liberação. */
export const releaseRequiresExitInspection = (release: ReleaseView | null | undefined): boolean =>
  release?.checks.some((check) => check.code === "YARD_EXIT_INSPECTION" && check.required) ?? false;

/** Para quem ainda não leu a liberação (a janela da ficha): lê só para saber se o quadro precisa aparecer. */
export function useYardExitRequired(context: ProcessesApiContext, processId: string): boolean {
  const [required, setRequired] = useState(false);
  const latest = useRef(context);
  latest.current = context;

  useEffect(() => {
    let active = true;
    setRequired(false);
    if (!latest.current.tenantId) return undefined;
    void getRelease(latest.current, processId).then(
      (view) => { if (active) setRequired(view?.data.status !== "COMPLETED" && releaseRequiresExitInspection(view)); },
      () => undefined,
    );
    return () => { active = false; };
  }, [context.tenantId, processId]);

  return required;
}
