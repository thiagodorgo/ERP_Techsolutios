import { useCallback, useEffect, useRef, useState } from "react";

import { getLegacyArchiveSummary } from "./legacy-archive.service";
import { emptyLegacyArchiveSummaryData, type LegacyArchiveScreen, type LegacyArchiveSummaryData } from "./legacy-archive.types";
import { useLegacyArchiveContext } from "./useLegacyArchive";

// B-LEG-M11-08b — os números do recorte, lidos UMA vez por recorte (e na auto-atualização). Trocar de aparência não
// repete a chamada. Falha com o resumo já mostrado mantém os números e acende `stale`.

export function nextLegacySummaryData(current: LegacyArchiveSummaryData, next: LegacyArchiveSummaryData): LegacyArchiveSummaryData {
  if (next.source === "fallback" && current.summary) return { ...current, stale: true };
  return next;
}

export function useLegacyArchiveSummary(screen: LegacyArchiveScreen, options: { readonly enabled?: boolean } = {}) {
  const enabled = options.enabled ?? true;
  const context = useLegacyArchiveContext();
  const [data, setData] = useState<LegacyArchiveSummaryData>(() => emptyLegacyArchiveSummaryData("mock"));
  const [loading, setLoading] = useState(false);
  const requestId = useRef(0);

  const refresh = useCallback(async () => {
    if (!enabled || !context.tenantId) return;
    const id = ++requestId.current;
    setLoading(true);
    const next = await getLegacyArchiveSummary(context, screen);
    if (id !== requestId.current) return;
    setData((current) => nextLegacySummaryData(current, next));
    setLoading(false);
  }, [context, enabled, screen]);

  useEffect(() => {
    setData(emptyLegacyArchiveSummaryData("mock"));
    void refresh();
  }, [refresh]);

  return { data, loading, refresh };
}
