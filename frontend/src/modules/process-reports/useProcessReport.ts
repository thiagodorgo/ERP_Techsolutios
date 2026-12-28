import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError } from "../../services/api/client";
import { downloadExport, fetchAllProcessMovements, fetchAllRemovals, fetchProcessMovements, fetchRemovals, saveReportFile } from "./process-reports.service";
import type { ProcessMovementFilters, ProcessMovementsReport, ProcessReportKind, ProcessReportRow, ProcessReportStatus, RemovalFilters, RemovalsReport, ReportActionState } from "./process-reports.types";

export function useProcessMovements(filters: ProcessMovementFilters) {
  return useReport<ProcessMovementsReport>(() => fetchProcessMovements(filters), filters);
}

/** `scope` é o recorte (pátio e órgão): ao mudar, a lista do recorte anterior sai na hora e nunca aparece como a do novo. */
export function useRemovals(filters: RemovalFilters, scope = "") {
  return useReport<RemovalsReport>(() => fetchRemovals(filters), filters, scope);
}

// Dados desatualizados (§7) = há uma lista na tela e a última atualização falhou. Resposta descartada por uma busca mais
// nova NÃO é desatualização (a mais nova vai chegar), e erro ou acesso não permitido nunca vêm com a faixa (achado S2).
function useReport<T extends { readonly items: readonly unknown[] }>(load: () => Promise<T>, dependency: unknown, scope = "") {
  const sequence = useRef(0);
  const hasData = useRef(false);
  const heldScope = useRef(scope);
  const [data, setData] = useState<T | null>(null);
  const [status, setStatus] = useState<ProcessReportStatus>("loading");
  const [stale, setStale] = useState(false);
  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    if (heldScope.current !== scope) { heldScope.current = scope; hasData.current = false; setData(null); setStale(false); }
    if (!hasData.current) setStatus("loading");
    try {
      const next = await load();
      if (current !== sequence.current) return;
      hasData.current = true;
      setData(next);
      setStatus(next.items.length === 0 ? "empty" : "ready");
      setStale(false);
    } catch (cause) {
      if (current !== sequence.current) return;
      if (cause instanceof ApiError && cause.status === 403) { setStatus("forbidden"); setStale(false); }
      else if (hasData.current) setStale(true);
      else { setStatus("error"); setStale(false); }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dependency, scope]);
  useEffect(() => { void refresh(); return () => { sequence.current += 1; }; }, [refresh]);
  return { data, status, stale, refresh };
}

const IDLE: ReportActionState = { busy: false, error: null };

/**
 * Exportar e Imprimir do relatório (M1 e M3): os dois vão ao servidor com os filtros de agora. Exportar baixa o arquivo
 * CSV/XLSX gerado no servidor; Imprimir busca o conjunto filtrado inteiro e entrega as linhas ao documento de impressão.
 */
export function useReportFileActions(report: ProcessReportKind, filters: ProcessMovementFilters | RemovalFilters) {
  const [exportState, setExportState] = useState<ReportActionState>(IDLE);
  const [printState, setPrintState] = useState<ReportActionState>(IDLE);
  const [printed, setPrinted] = useState<{ readonly cut: string; readonly rows: readonly ProcessReportRow[] } | null>(null);
  // O recorte sem a página: é o que o arquivo e a folha dizem no cabeçalho.
  const cut = JSON.stringify({ ...filters, limit: undefined, offset: undefined });
  const currentCut = useRef(cut);
  currentCut.current = cut;
  // Trocar de organização ou de usuário desmonta a tela: o arquivo pedido antes não é entregue depois.
  const live = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const runExport = useCallback(async (format: "csv" | "xlsx") => {
    setExportState({ busy: true, error: null });
    try {
      const file = await downloadExport(report, filters, format);
      if (!live.current) return;
      saveReportFile(file);
      setExportState(IDLE);
    } catch (cause) {
      setExportState({ busy: false, error: actionMessage(cause, "Não foi possível gerar o arquivo. Tente de novo.") });
    }
  }, [filters, report]);
  const runPrint = useCallback(async () => {
    setPrintState({ busy: true, error: null });
    try {
      const rows = report === "movements" ? await fetchAllProcessMovements(filters as ProcessMovementFilters) : await fetchAllRemovals(filters as RemovalFilters);
      if (currentCut.current !== cut) { setPrintState({ busy: false, error: "Os filtros mudaram enquanto a impressão era preparada. Imprima de novo." }); return; }
      setPrinted({ cut, rows });
      setPrintState(IDLE);
    } catch (cause) {
      setPrintState({ busy: false, error: actionMessage(cause, "Não foi possível preparar a impressão. Tente de novo.") });
    }
  }, [cut, filters, report]);
  const clearPrint = useCallback(() => setPrinted(null), []);
  const printRows = printed?.cut === cut ? printed.rows : null;
  return { exportState, runExport, printState, runPrint, printRows, clearPrint };
}

function actionMessage(cause: unknown, fallback: string): string {
  if (cause instanceof ApiError && cause.status === 403) return "Seu perfil não pode gerar este arquivo.";
  if (cause instanceof Error && /preparado/.test(cause.message)) return cause.message;
  return fallback;
}
