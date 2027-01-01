import { useCallback, useEffect, useRef, useState } from "react";

import { createLatestRequestGate } from "../../../hooks/latestRequestGate";
import { useFinanceApiContext } from "../accounts/useFinancialAccounts";
import { listManualNotes } from "./manual-notes.service";
import type { ManualNote } from "./manual-notes.types";

// As notas lançadas à mão de um processo, com os mesmos estados de `useFiscalDocuments`: carregando, erro, acesso não
// permitido e desatualizado (a releitura em 2º plano caiu e o dado anterior fica). Só a leitura mais nova vale.
export function useManualNotes(processId: string, options: { readonly enabled: boolean }) {
  const { context, ready } = useFinanceApiContext();
  const [notes, setNotes] = useState<readonly ManualNote[] | null>(null);
  const [failure, setFailure] = useState<"error" | "forbidden" | "not_eligible" | null>(null);
  const [stale, setStale] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const gate = useRef(createLatestRequestGate()).current;
  const hasGood = useRef(false);

  const refresh = useCallback(async (): Promise<void> => {
    if (!ready || !options.enabled) return;
    const ticket = gate.begin();
    try {
      const next = await listManualNotes(context, processId);
      if (!gate.isLatest(ticket)) return;
      hasGood.current = true;
      setNotes(next);
      setFailure(null);
      setStale(false);
      setLastUpdatedAt(new Date().toISOString());
    } catch (error) {
      if (!gate.isLatest(ticket)) return;
      const status = (error as { status?: unknown } | null)?.status;
      // Veículo ainda em remoção: não há nota a mostrar nem a lançar. Não é falha.
      if ((error as { reason?: unknown } | null)?.reason === "process_not_eligible") {
        setNotes(null);
        setStale(false);
        setFailure("not_eligible");
        return;
      }
      // Perdeu o acesso: o que estava na tela sai. Queda de rede: o que estava na tela fica, com a faixa.
      if (status === 403 || status === 404) {
        hasGood.current = false;
        setNotes(null);
        setStale(false);
        setFailure("forbidden");
      } else if (hasGood.current) setStale(true);
      else setFailure("error");
    }
  }, [context, ready, options.enabled, processId, gate]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const retry = useCallback(() => {
    setFailure(null);
    void refresh();
  }, [refresh]);

  return { context, notes, failure, stale, lastUpdatedAt, refresh, retry };
}
