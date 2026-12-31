// clseguro-2812 · F4-SEGURO — hook da agenda de parcelas (modo edição). Carrega o estado REAL da agenda
// (GET) e expõe `refresh` para reler após Gravar/Retirar — o "tem agenda" é DERIVADO do backend (D-007),
// nunca de flag local. O context (auth+tenant) vem do pai (o modal já o monta a partir dos providers).
import { useCallback, useEffect, useState } from "react";

import { getInsuranceSchedule } from "./insurance-schedule.service";
import type { InsuranceScheduleView } from "./insurance-schedule.types";
import { emptyInsuranceSchedule } from "./insurance-schedule.types";
import type { InsuranceApiContext } from "./insurance.types";

export type UseInsuranceSchedule = {
  readonly schedule: InsuranceScheduleView;
  readonly loading: boolean;
  readonly refresh: () => Promise<void>;
};

export function useInsuranceSchedule(context: InsuranceApiContext, id: string): UseInsuranceSchedule {
  const [schedule, setSchedule] = useState<InsuranceScheduleView>(() => emptyInsuranceSchedule("api"));
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    if (!id) {
      setSchedule(emptyInsuranceSchedule("api"));
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      setSchedule(await getInsuranceSchedule(context, id));
    } finally {
      setLoading(false);
    }
  }, [context, id]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { schedule, loading, refresh };
}
