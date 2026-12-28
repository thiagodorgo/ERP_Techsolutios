import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ApiError } from "../../services/api/client";
import { downloadExport, fetchAllProcessMovements, fetchAllRemovals, fetchProcessMovements, fetchRemovals, fetchScopes, saveReportFile } from "./process-reports.service";
import type { AuthorityComparison, ProcessMovementFilters, ProcessMovementsReport, ProcessReportKind, ProcessReportRow, ProcessReportStatus, RemovalAuthorityTotal, RemovalFilters, RemovalsReport, ReportActionState, ReportScopes } from "./process-reports.types";

export function useProcessMovements(filters: ProcessMovementFilters) {
  return useReport<ProcessMovementsReport>(() => fetchProcessMovements(filters), filters);
}

export function useRemovals(filters: RemovalFilters) {
  return useReport<RemovalsAnswer>(async () => ({ ...(await fetchRemovals(filters)), request: filters }), filters);
}

/** A resposta da lista com o pedido que a gerou: os totais dela só valem para aquele recorte. */
export type RemovalsAnswer = RemovalsReport & { readonly request: RemovalFilters };

/** As listas de setor, pátio e delegacia. Quem não pode ler as listas (`enabled` falso ou 403) fica sem esses filtros. */
export function useReportScopes(enabled: boolean) {
  const sequence = useRef(0);
  const [scopes, setScopes] = useState<ReportScopes | null>(null);
  const [failed, setFailed] = useState(false);
  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    setFailed(false);
    if (!enabled) { setScopes(null); return; }
    try {
      const next = await fetchScopes();
      if (current === sequence.current) setScopes(next);
    } catch (cause) {
      if (current === sequence.current) { setScopes(null); setFailed(!(cause instanceof ApiError && cause.status === 403)); }
    }
  }, [enabled]);
  useEffect(() => { void refresh(); return () => { sequence.current += 1; }; }, [refresh]);
  return { scopes, failed, refresh };
}

/** Quantas delegacias o gráfico compara, das maiores para as menores. */
export const AUTHORITY_CHART_LIMIT = 8;

/**
 * Total de cada delegacia, contado no servidor com os MESMOS filtros da lista (menos a própria delegacia). Sem delegacia
 * escolhida, a resposta da lista já traz os totais; com uma escolhida, a comparação vem de uma consulta só.
 */
export function useRemovalsByAuthority(slice: RemovalSlice, profileId: string | null, answer: RemovalsAnswer | null, scopes: ReportScopes | null): AuthorityComparison | null {
  const key = JSON.stringify(slice);
  const [known, setKnown] = useState<{ readonly key: string; readonly groups: readonly RemovalAuthorityTotal[] | null } | null>(null);
  useEffect(() => {
    if (answer && !answer.request.profileId) setKnown({ key: sliceKey(answer.request), groups: answer.byAuthority ?? null });
  }, [answer]);
  const missing = profileId !== null && known?.key !== key;
  useEffect(() => {
    if (!missing) return undefined;
    let active = true;
    const request = JSON.parse(key) as RemovalSlice;
    void fetchRemovals({ ...request, limit: 1, offset: 0 }).then((next) => next.byAuthority ?? null, () => null)
      .then((groups) => { if (active) setKnown({ key, groups }); });
    return () => { active = false; };
  }, [key, missing]);
  return useMemo(() => {
    if (known?.key !== key) return null;
    const { groups } = known;
    const counted = (groups ?? []).flatMap((group) => (group.id === null ? [] : [{ id: group.id, label: group.label, total: group.total }]));
    // Delegacia sem remoção no recorte vale 0; se o servidor não contou, o total dela não se sabe.
    const others = (scopes?.authorities ?? []).filter((item) => !counted.some((group) => group.id === item.id)).map((item) => ({ ...item, total: groups ? 0 : null }));
    const items = [...counted, ...others];
    const unassigned = (groups ?? []).reduce((sum, group) => sum + (group.id === null ? group.total : 0), 0);
    return items.length === 0 && unassigned === 0 ? null : { items, unassigned };
  }, [key, known, scopes]);
}

/** O recorte sem a delegacia e sem a página. */
export type RemovalSlice = Omit<RemovalFilters, "limit" | "offset" | "profileId">;
function sliceKey({ limit: _limit, offset: _offset, profileId: _profileId, ...slice }: RemovalFilters): string { return JSON.stringify(slice); }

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
