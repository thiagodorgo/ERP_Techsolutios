import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError } from "../../services/api/client";
import { downloadExport, fetchAllProcessMovements, fetchAllRemovals, fetchProcessMovements, fetchRemovals, fetchRemovalScopes, fetchReportScopes, saveReportFile } from "./process-reports.service";
import type { AuthorityCount, ProcessMovementFilters, ProcessMovementsReport, ProcessReportKind, ProcessReportRow, ProcessReportStatus, RemovalFilters, RemovalScopeLists, RemovalsReport, ReportActionState, ReportScopeChoice, ReportScopes } from "./process-reports.types";

export function useProcessMovements(filters: ProcessMovementFilters) {
  return useReport<ProcessMovementsReport>(() => fetchProcessMovements(filters), filters);
}

export function useRemovals(filters: RemovalFilters) {
  return useReport<RemovalsReport>(() => fetchRemovals(filters), filters);
}

/** Remoções: as listas de setor, pátio e delegacia. Quem não pode ler as listas (`enabled` falso ou 403) fica sem esses filtros. */
export function useRemovalScopes(enabled: boolean) {
  const sequence = useRef(0);
  const [scopes, setScopes] = useState<RemovalScopeLists | null>(null);
  const [failed, setFailed] = useState(false);
  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    setFailed(false);
    if (!enabled) { setScopes(null); return; }
    try {
      const next = await fetchRemovalScopes();
      if (current === sequence.current) setScopes(next);
    } catch (cause) {
      if (current === sequence.current) { setScopes(null); setFailed(!(cause instanceof ApiError && cause.status === 403)); }
    }
  }, [enabled]);
  useEffect(() => { void refresh(); return () => { sequence.current += 1; }; }, [refresh]);
  return { scopes, failed, refresh };
}

/** Quantas delegacias o gráfico compara: o servidor só devolve o total de uma por vez, então cada barra é uma consulta. */
export const AUTHORITY_CHART_LIMIT = 8;

/** Total de cada delegacia, contado no servidor com os MESMOS filtros da lista (menos a própria delegacia). */
export function useRemovalsByAuthority(filters: Omit<RemovalFilters, "limit" | "offset" | "profileId">, authorities: readonly ReportScopeChoice[] | undefined): readonly AuthorityCount[] | null {
  const [counts, setCounts] = useState<readonly AuthorityCount[] | null>(null);
  useEffect(() => {
    let active = true;
    setCounts(null);
    if (!authorities || authorities.length === 0) return undefined;
    void Promise.all(authorities.slice(0, AUTHORITY_CHART_LIMIT).map(async (item): Promise<AuthorityCount> => {
      try { return { ...item, total: (await fetchRemovals({ ...filters, profileId: item.id, limit: 1, offset: 0 })).totalVehicles }; }
      catch { return { ...item, total: null }; }
    })).then((next) => { if (active) setCounts(next); });
    return () => { active = false; };
  }, [authorities, filters]);
  return counts;
}

/** Entradas e saídas: listas do Filtrar. `enabled` = a pessoa tem `reports:read`, a permissão da rota; sem ela o pedido nem sai. */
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
// Se os filtros mudaram e a busca nova falhou, a lista antiga é de OUTROS filtros: sai da tela e fica o erro. Só a troca
// de página mantém a lista, com a faixa.
function useReport<T extends { readonly items: readonly unknown[] }>(load: () => Promise<T>, dependency: ProcessMovementFilters | RemovalFilters) {
  const slice = JSON.stringify({ ...dependency, offset: 0 });
  const sequence = useRef(0);
  const loadedFor = useRef<string | null>(null);
  const [data, setData] = useState<T | null>(null);
  const [status, setStatus] = useState<ProcessReportStatus>("loading");
  const [stale, setStale] = useState(false);
  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    if (loadedFor.current === null) setStatus("loading");
    try {
      const next = await load();
      if (current !== sequence.current) return;
      loadedFor.current = slice;
      setData(next);
      setStatus(next.items.length === 0 ? "empty" : "ready");
      setStale(false);
    } catch (cause) {
      if (current !== sequence.current) return;
      const forbidden = cause instanceof ApiError && cause.status === 403;
      if (!forbidden && loadedFor.current === slice) { setStale(true); return; }
      loadedFor.current = null;
      setData(null);
      setStatus(forbidden ? "forbidden" : "error");
      setStale(false);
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
  const mounted = useRef(true);
  const exporting = useRef(false);
  const printing = useRef(0);
  const printBusy = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // A impressão leva o período e os filtros de agora: a preparada com os anteriores é descartada.
  useEffect(() => () => { printing.current += 1; printBusy.current = false; setPrintState(IDLE); setPrintRows(null); }, [filters]);
  const runExport = useCallback(async (format: "csv" | "xlsx") => {
    if (exporting.current) return;
    exporting.current = true;
    setExportState({ busy: true, error: null });
    try {
      const file = await downloadExport(report, filters, format);
      if (!mounted.current) return;
      saveReportFile(file);
      setExportState(IDLE);
    } catch (cause) {
      if (mounted.current) setExportState({ busy: false, error: actionMessage(cause, "Não foi possível gerar o arquivo. Tente de novo.") });
    } finally {
      exporting.current = false;
    }
  }, [filters, report]);
  const runPrint = useCallback(async () => {
    if (printBusy.current) return;
    printBusy.current = true;
    const current = ++printing.current;
    setPrintState({ busy: true, error: null });
    try {
      const rows = report === "movements" ? await fetchAllProcessMovements(filters as ProcessMovementFilters) : await fetchAllRemovals(filters as RemovalFilters);
      if (current !== printing.current) return;
      setPrintRows(rows);
      setPrintState(IDLE);
    } catch (cause) {
      if (current === printing.current) setPrintState({ busy: false, error: actionMessage(cause, "Não foi possível preparar a impressão. Tente de novo.") });
    } finally {
      if (current === printing.current) printBusy.current = false;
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
