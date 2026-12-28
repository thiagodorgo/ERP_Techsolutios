import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError } from "../../../services/api/client";
import { listEligibleVehicles } from "./auction.service";
import type { AuctionApiContext, EligibleVehicles } from "./auction.types";

export type EligibleStatus = "loading" | "ready" | "error" | "forbidden";

const EMPTY: EligibleVehicles = { eligible: [], pending: [], inEvent: [], withdrawn: [] };

/** Os veículos que podem e os que não podem entrar no leilão; `reload` relê tudo (depois de uma recusa, por exemplo). */
export function useEligibleVehicles(context: AuctionApiContext, eventId: string) {
  const [state, setState] = useState<{ status: EligibleStatus; data: EligibleVehicles }>({ status: "loading", data: EMPTY });
  const sequence = useRef(0);

  const reload = useCallback(async (): Promise<EligibleVehicles | null> => {
    const current = ++sequence.current;
    setState((previous) => ({ status: "loading", data: previous.data }));
    try {
      const data = await listEligibleVehicles(context, eventId);
      if (current !== sequence.current) return null;
      setState({ status: "ready", data });
      return data;
    } catch (error) {
      if (current !== sequence.current) return null;
      setState({ status: error instanceof ApiError && error.status === 403 ? "forbidden" : "error", data: EMPTY });
      return null;
    }
  }, [context, eventId]);

  useEffect(() => {
    void reload();
    return () => {
      sequence.current += 1;
    };
  }, [reload]);

  return { ...state, reload };
}
