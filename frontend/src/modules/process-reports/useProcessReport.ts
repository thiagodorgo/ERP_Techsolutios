import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError } from "../../services/api/client";
import { downloadExport, fetchAllProcessMovements, fetchAllRemovals, fetchProcessMovements, fetchRemovals, fetchReportScopes, saveReportFile } from "./process-reports.service";
import type { ProcessMovementFilters, ProcessMovementsReport, ProcessReportKind, ProcessReportRow, ProcessReportStatus, RemovalFilters, RemovalsReport, ReportActionState, ReportScopes } from "./process-reports.types";

export function useProcessMovements(filters: ProcessMovementFilters) {
  return useReport<ProcessMovementsReport>(() => fetchProcessMovements(filters), filters);
}

export function useRemovals(filters: RemovalFilters) {
  return useReport<RemovalsReport>(() => fetchRemovals(filters), filters);
}

/** Listas do Filtrar. `enabled` = a pessoa tem `reports:read`, a permissão da rota; sem ela o pedido nem sai. */
export function useReportScopes(enabled: boolean) {
  const [attempt, setAttempt] = useState(0);
  const [scopes, setScopes] = useState<ReportScopes | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    setFailed(false);
    fetchReportScopes().then((next) => { if (alive) setScopes(next); }, () => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [attempt, enabled]);
  return { scopes, failed, retry: useCallback(() => setAttempt((value) => value + 1), []) };
}

// Dados desatualizados (§7) = há uma lista na tela e a última atualização falhou. Resposta descartada por uma busca mais
// nova NÃO é desatualização (a mais nova vai chegar), e erro ou acesso não permitido nunca vêm com a faixa (achado S2).
function useReport<T extends { readonly items: readonly unknown[] }>(load: () => Promise<T>, dependency: unknown) {
  const sequence = useRef(0);
  const hasData = useRef(false);
  const [data, setData] = useState<T | null>(null);
  const [status, setStatus] = useState<ProcessReportStatus>("loading");
  const [stale, setStale] = useState(false);
  const refresh = useCallback(async () => {
    const current = ++sequence.current;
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
  }, [dependency]);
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
  const [printRows, setPrintRows] = useState<readonly ProcessReportRow[] | null>(null);
  const runExport = useCallback(async (format: "csv" | "xlsx") => {
    setExportState({ busy: true, error: null });
    try {
      saveReportFile(await downloadExport(report, filters, format));
      setExportState(IDLE);
    } catch (cause) {
      setExportState({ busy: false, error: actionMessage(cause, "Não foi possível gerar o arquivo. Tente de novo.") });
    }
  }, [filters, report]);
  const runPrint = useCallback(async () => {
    setPrintState({ busy: true, error: null });
    try {
      const rows = report === "movements" ? await fetchAllProcessMovements(filters as ProcessMovementFilters) : await fetchAllRemovals(filters as RemovalFilters);
      setPrintRows(rows);
      setPrintState(IDLE);
    } catch (cause) {
      setPrintState({ busy: false, error: actionMessage(cause, "Não foi possível preparar a impressão. Tente de novo.") });
    }
  }, [filters, report]);
  const clearPrint = useCallback(() => setPrintRows(null), []);
  return { exportState, runExport, printState, runPrint, printRows, clearPrint };
}

function actionMessage(cause: unknown, fallback: string): string {
  if (cause instanceof ApiError && cause.status === 403) return "Seu perfil não pode gerar este arquivo.";
  if (cause instanceof Error && /preparado/.test(cause.message)) return cause.message;
  return fallback;
}
