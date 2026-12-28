import { useCallback, useEffect, useState } from "react";

import { fetchDailyServices } from "./profiles.service";
import type { DailyServiceOption, ProfileScope, ProfilesApiContext } from "./profiles.types";

export type DailyServicesState = {
  /** Nulo enquanto a lista não chegou, ou quando a consulta falhou. */
  readonly options: readonly DailyServiceOption[] | null;
  /** O único serviço que serve, quando é um só. */
  readonly suggestedDailyServiceId: string | null;
  readonly loading: boolean;
  readonly reload: () => void;
};

const EMPTY = { options: null, suggestedDailyServiceId: null } as const;

/** Os serviços que podem cobrar a diária de um perfil da natureza escolhida. Trocar a natureza consulta de novo. */
export function useDailyServices(context: ProfilesApiContext, scope: ProfileScope): DailyServicesState {
  const [state, setState] = useState<Pick<DailyServicesState, "options" | "suggestedDailyServiceId">>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [round, setRound] = useState(0);
  // Só o que muda a resposta entra na conta: um `context` recriado com os mesmos dados não repete a consulta.
  const { token, tenantId, branchId, role } = context;

  useEffect(() => {
    let alive = true;
    setState(EMPTY);
    setLoading(true);
    fetchDailyServices({ token, tenantId, branchId, role }, scope)
      .then((found) => { if (alive) setState(found); })
      .catch(() => undefined)
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [branchId, role, round, scope, tenantId, token]);

  const reload = useCallback(() => setRound((count) => count + 1), []);
  return { ...state, loading, reload };
}
