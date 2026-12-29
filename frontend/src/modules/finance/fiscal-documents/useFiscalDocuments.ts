import { useCallback, useEffect, useRef, useState } from "react";

import { createLatestRequestGate } from "../../../hooks/latestRequestGate";
import { useFinanceApiContext } from "../accounts/useFinancialAccounts";
import { listFiscalDocuments } from "./fiscal-documents.service";
import type { FiscalDocumentsPage, FiscalDocumentsQuery } from "./fiscal-documents.types";

// B-NFSE-TELA (F2) — leitura da lista de notas (`GET /fiscal/documents`), com filtro, página e resumo do SERVIDOR.
// Estados §7: carregando (sem dado ainda), erro (sem dado anterior), acesso não permitido (403), desatualizado (a
// releitura em 2º plano falhou: o dado anterior FICA, com a faixa). Só a leitura MAIS NOVA vale (CA-06): a resposta de
// um filtro antigo, ou de um auto-refresh que saiu antes da emissão, que chega depois, é descartada (`latestRequestGate`).

export type FiscalDocumentsState = {
  readonly data: FiscalDocumentsPage | null;
  readonly loading: boolean;
  readonly failed: boolean;
  readonly forbidden: boolean;
  readonly stale: boolean;
  readonly lastUpdatedAt: string | null;
};

export function useFiscalDocuments(query: FiscalDocumentsQuery, options: { readonly enabled: boolean }) {
  const { context, ready } = useFinanceApiContext();
  // A página lida anda com a consulta que a trouxe: linha de um filtro nunca passa por resposta de outro.
  const [read, setRead] = useState<{ readonly key: string; readonly page: FiscalDocumentsPage } | null>(null);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<{ readonly status: number | null } | null>(null);
  const [stale, setStale] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const gate = useRef(createLatestRequestGate()).current;
  const goodKey = useRef<string | null>(null);
  const key = JSON.stringify(query);

  const refresh = useCallback(
    // Devolve a página que ESTA leitura trouxe (`null` = não leu): quem precisa afirmar o que o servidor gravou usa a
    // resposta, nunca o dado que já estava na tela.
    async (background = false): Promise<FiscalDocumentsPage | null> => {
      if (!ready || !options.enabled) {
        setLoading(false);
        return null;
      }
      const ticket = gate.begin();
      if (!background) setLoading(true);
      let page: FiscalDocumentsPage | null = null;
      try {
        page = await listFiscalDocuments(context, JSON.parse(key) as FiscalDocumentsQuery);
        if (!gate.isLatest(ticket)) return page;
        setRead({ key, page });
        setFailure(null);
        setStale(false);
        goodKey.current = key;
        setLastUpdatedAt(new Date().toISOString());
      } catch (error) {
        if (!gate.isLatest(ticket)) return null;
        const status = (error as { status?: unknown } | null)?.status;
        const refused = status === 401 || status === 403;
        if (goodKey.current === key && !refused) setStale(true);
        else {
          // Quem perdeu o acesso não continua vendo o que leu antes.
          if (refused) {
            goodKey.current = null;
            setRead(null);
          }
          setStale(false);
          setFailure({ status: typeof status === "number" ? status : null });
        }
      }
      if (gate.isLatest(ticket)) setLoading(false);
      return page;
    },
    [context, ready, options.enabled, key, gate],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const state: FiscalDocumentsState = {
    data: read?.page ?? null,
    loading: loading || (read !== null && read.key !== key && failure === null),
    failed: failure !== null && failure.status !== 403,
    forbidden: failure?.status === 403,
    stale,
    lastUpdatedAt,
  };
  return { ...state, refresh, context };
}
