import { useCallback, useEffect, useRef, useState } from "react";

import { downloadCsv } from "../../../lib/csv";
import { saoPauloDay } from "../../../lib/sao-paulo-day";
import { loadIssuingLogo } from "../../registry/branches/useIssuingBranch";
import { getFiscalReport, type FiscalDocumentsFilterQuery } from "./fiscal-documents.service";
import type { FiscalApiContext, FiscalDocumentsPage, FiscalReport } from "./fiscal-documents.types";
import { fiscalReportCsvRows, fiscalReportRefusal, REPORT_CHANGED, type FiscalReportSheet } from "./fiscal-report";
import type { FiscalDocumentsState } from "./useFiscalDocuments";

// B-LEG-M07-07 (07b) — "Imprimir" e "Exportar" da lista. Os dois partem do MESMO retrato, guardado enquanto a lista na
// tela for a mesma leitura. O retrato que não bate com a lista mostrada, que chega depois de trocar o filtro ou de sair da
// tela, é descartado: nada é impresso nem baixado.

export type FiscalReportKind = "print" | "export";
export type FiscalReportPrint = { readonly id: number; readonly sheet: FiscalReportSheet; readonly logoUrl: string | null };

export function useFiscalReport(input: {
  readonly enabled: boolean;
  readonly context: FiscalApiContext;
  readonly query: FiscalDocumentsFilterQuery;
  readonly list: FiscalDocumentsState;
  readonly refresh: (background: boolean) => Promise<FiscalDocumentsPage | null>;
  readonly toSheet: (report: FiscalReport) => FiscalReportSheet;
}) {
  const latest = useRef(input);
  latest.current = input;
  const key = JSON.stringify([input.enabled, input.context.tenantId, input.query]);
  const [busy, setBusy] = useState<FiscalReportKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [snapshot, setPrinting] = useState<{ readonly scope: string; readonly id: number; readonly print: FiscalReportPrint } | null>(null);
  const printing = snapshot?.scope === key ? snapshot : null;
  const run = useRef(0);
  const pending = useRef<number | null>(null);
  const kept = useRef<{ readonly key: string; readonly page: FiscalDocumentsPage; readonly report: FiscalReport } | null>(null);

  useEffect(() => {
    setBusy(null);
    setError(null);
    setPrinting(null);
    return () => {
      run.current += 1;
      pending.current = null;
      kept.current = null;
    };
  }, [key]);

  const { data, loading, failed, forbidden, stale } = input.list;
  const locked = !input.enabled || busy !== null || printing !== null || loading || failed || forbidden || stale || !data || data.pagination.totalItems === 0;

  const start = useCallback(
    async (kind: FiscalReportKind) => {
      const { context, query, list, refresh, toSheet } = latest.current;
      if (locked || pending.current !== null || !latest.current.enabled || !list.data) return;
      const mine = ++run.current;
      pending.current = mine;
      const current = () => run.current === mine && latest.current.enabled;
      setBusy(kind);
      setError(null);
      try {
        const reuse = kept.current?.key === key && kept.current.page === list.data ? kept.current.report : null;
        const report = reuse ?? (await getFiscalReport(context, query));
        if (!current()) return;
        const shown = latest.current.list.data;
        if (shown !== list.data || latest.current.list.stale || shown.pagination.totalItems !== report.totalItems || shown.totalAmountCents !== report.totalAmountCents) {
          setError(REPORT_CHANGED);
          void refresh(true);
          return;
        }
        kept.current = { key, page: shown, report };
        const sheet = toSheet(report);
        if (kind === "export") {
          const [title, ...rows] = fiscalReportCsvRows(sheet);
          downloadCsv(`documentos-fiscais-${saoPauloDay(report.generatedAt) ?? "relatorio"}.csv`, title!, rows);
          return;
        }
        const yardId = query.yardId ?? report.items[0]?.yardId;
        const logo = yardId ? await loadIssuingLogo(context, yardId) : null;
        const logoUrl = logo?.status === "ready" ? logo.logoUrl : null;
        if (current() && latest.current.list.data === shown && !latest.current.list.stale) {
          setPrinting({ scope: key, id: mine, print: { sheet, logoUrl } });
        } else {
          if (logoUrl) URL.revokeObjectURL(logoUrl);
          if (current()) setError(REPORT_CHANGED);
        }
      } catch (failure) {
        if (current()) setError(fiscalReportRefusal(failure));
      } finally {
        if (pending.current === mine) pending.current = null;
        if (current()) setBusy(null);
      }
    },
    [key, locked],
  );

  const logoUrl = snapshot?.print.logoUrl ?? null;
  useEffect(() => () => {
    if (logoUrl) URL.revokeObjectURL(logoUrl);
  }, [logoUrl]);
  const printed = useCallback(() => setPrinting(null), []);

  return { busy, error, locked, printing, start, printed };
}

export type FiscalReportActions = ReturnType<typeof useFiscalReport>;
