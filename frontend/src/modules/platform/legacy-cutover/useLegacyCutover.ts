import { useCallback, useEffect, useState } from "react";

import { getLegacyCutoverCurrent } from "./legacy-cutover.service";
import type { LegacyCutoverData } from "./legacy-cutover.types";
import { emptyLegacyCutover } from "./legacy-cutover.types";

// B-LEG-M14-11 (T5) — a leitura do console da volta. Uma única origem (o GET
// corrente); trocar de aparência não repete leitura (não há reflexo de data/escopo
// na tela). `refresh` com `background` marca o dado confirmado como desatualizado
// em vez de trocar por números novos: a tela nunca mistura duas leituras.

export function useLegacyCutover() {
  const [data, setData] = useState<LegacyCutoverData>(() => emptyLegacyCutover("api"));
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async (background = false) => {
    if (!background) setLoading(true);
    const next = await getLegacyCutoverCurrent();
    setData((current) => {
      if (!background) return next;
      if (next.failure !== null) return { ...current, stale: true };
      if (next.forbidden) return { ...current, stale: true };
      return next;
    });
    setLoading(false);
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  return { data, loading, refresh };
}