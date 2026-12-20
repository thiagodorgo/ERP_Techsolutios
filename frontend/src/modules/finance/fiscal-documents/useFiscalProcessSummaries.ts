import { useEffect, useState } from "react";
import type { FiscalProcessSummary } from "./fiscal-documents.adapter";
import { listFiscalProcessSummaries } from "./fiscal-documents.service";
import type { FiscalApiContext } from "./fiscal-documents.types";

// B-NFSE-TELA (F3) — indicador "Nota fiscal" da lista de Processos. Um pedido por página visível; só roda quando a
// coluna está ligada e o perfil lê documentos fiscais. Falha não derruba a lista: a coluna mostra "—" sem inventar.

export type FiscalIndicator = "available" | "in_progress" | "none";

export function fiscalIndicatorOf(summary: FiscalProcessSummary | undefined): FiscalIndicator {
  if (!summary || !summary.hasNfse) return "none";
  return summary.canOpen ? "available" : "in_progress";
}

export const FISCAL_INDICATOR_LABEL: Readonly<Record<FiscalIndicator, string>> = {
  available: "Nota disponível",
  in_progress: "Nota pedida",
  none: "—",
};

export function useFiscalProcessSummaries(context: FiscalApiContext, processIds: readonly string[], enabled: boolean): ReadonlyMap<string, FiscalProcessSummary> {
  const [byId, setById] = useState<ReadonlyMap<string, FiscalProcessSummary>>(new Map());
  const key = enabled ? [...processIds].sort().join(",") : "";
  useEffect(() => {
    if (!key || !context.tenantId) {
      setById(new Map());
      return;
    }
    let alive = true;
    listFiscalProcessSummaries(context, key.split(","))
      .then((rows) => { if (alive) setById(new Map(rows.map((row) => [row.processId, row]))); })
      .catch(() => { if (alive) setById(new Map()); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, context.tenantId, context.token]);
  return byId;
}
