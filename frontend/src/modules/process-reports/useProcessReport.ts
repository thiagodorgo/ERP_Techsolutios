import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError } from "../../services/api/client";
import { downloadExport, fetchAllProcessMovements, fetchAllRemovals, fetchProcessMovements, fetchRemovals, fetchRemovalScopes, fetchReportScopes, saveReportFile } from "./process-reports.service";
import type { AuthorityCount, ProcessMovementFilters, ProcessMovementsReport, ProcessReportKind, ProcessReportRow, ProcessReportStatus, RemovalFilters, RemovalScopeLists, RemovalsReport, ReportActionState, ReportScopeChoice, ReportScopes } from "./process-reports.types";

export function useProcessMovements(filters: ProcessMovementFilters) {
  return useReport<ProcessMovementsReport>(() => fetchProcessMovements(filters), filters);
}

/** `scope` é o recorte (período, setor, pátio e delegacia): ao mudar, a lista do recorte anterior sai na hora e nunca aparece como a do novo. */
export function useRemovals(filters: RemovalFilters, scope = "") {
  return useReport<RemovalsReport>(() => fetchRemovals(filters), filters, scope);
}

/** Remoções: as listas de setor, pátio e delegacia. Quem não pode ler as listas (`enabled` falso ou 403) fica sem esses filtros. */
export function useRemovalScopes(enabled: boolean) {
  const sequence = useRef(0);
  const [scopes, setScopes] = useState<RemovalScopeLists | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(enabled);
  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    setFailed(false);
    setLoading(enabled);
    if (!enabled) { setScopes(null); return; }
    try {
      const next = await fetchRemovalScopes();
      if (current === sequence.current) setScopes(next);
    } catch (cause) {
      if (current === sequence.current) { setScopes(null); setFailed(!(cause instanceof ApiError && cause.status === 403)); }
    } finally {
      if (current === sequence.current) setLoading(false);
    }
  }, [enabled]);
  useEffect(() => { void refresh(); return () => { sequence.current += 1; }; }, [refresh]);
  return { scopes, failed, loading, refresh };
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
// de página mantém a lista, com a faixa. Com `scope`, a lista do recorte anterior sai já na troca, sem esperar a resposta.
function useReport<T extends { readonly items: readonly unknown[] }>(load: () => Promise<T>, dependency: ProcessMovementFilters | RemovalFilters, scope = "") {
  const slice = JSON.stringify({ ...dependency, offset: 0 });
  const sequence = useRef(0);
  const loadedFor = useRef<string | null>(null);
  const heldScope = useRef(scope);
  const [data, setData] = useState<T | null>(null);
  const [status, setStatus] = useState<ProcessReportStatus>("loading");
  const [stale, setStale] = useState(false);
  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    if (heldScope.current !== scope) { heldScope.current = scope; loadedFor.current = null; setData(null); setStale(false); }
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
  }, [dependency, scope]);
  useEffect(() => { void refresh(); return () => { sequence.current += 1; }; }, [refresh]);
  // No próprio desenho da troca, antes de a leitura nova começar, a lista e o total anteriores já não valem.
  if (heldScope.current !== scope) return { data: null, status: "loading" as const, stale: false, refresh };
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
  // Trocar o recorte, ou desmontar a tela (outra organização ou usuário), descarta o que foi pedido antes: o arquivo não
  // baixa, a folha não imprime, e a pessoa fica sabendo.
  const order = useRef(0);
  // O segundo clique, antes de o botão travar na tela, não pede de novo. Trocar o recorte libera o pedido novo.
  const exporting = useRef(false);
  const printing = useRef(false);
  useEffect(() => () => {
    order.current += 1;
    exporting.current = false;
    printing.current = false;
    setPrinted(null);
    setExportState((held) => held.busy ? { busy: false, error: "Os filtros mudaram enquanto o arquivo era preparado. Exporte de novo." } : held);
    setPrintState((held) => held.busy ? { busy: false, error: "Os filtros mudaram enquanto a impressão era preparada. Imprima de novo." } : held);
  }, [cut]);
  const runExport = useCallback(async (format: "csv" | "xlsx") => {
    if (exporting.current) return;
    exporting.current = true;
    const mine = order.current;
    const discarded = () => mine !== order.current || currentCut.current !== cut;
    setExportState({ busy: true, error: null });
    try {
      const file = await downloadExport(report, filters, format);
      if (discarded()) return;
      saveReportFile(file);
      setExportState(IDLE);
    } catch (cause) {
      if (!discarded()) setExportState({ busy: false, error: actionMessage(cause, "Não foi possível gerar o arquivo. Tente de novo.") });
    } finally {
      if (mine === order.current) exporting.current = false;
    }
  }, [cut, filters, report]);
  const runPrint = useCallback(async () => {
    if (printing.current) return;
    printing.current = true;
    const mine = order.current;
    const discarded = () => mine !== order.current || currentCut.current !== cut;
    setPrintState({ busy: true, error: null });
    try {
      const rows = report === "movements" ? await fetchAllProcessMovements(filters as ProcessMovementFilters) : await fetchAllRemovals(filters as RemovalFilters);
      if (discarded()) return;
      setPrinted({ cut, rows });
      setPrintState(IDLE);
    } catch (cause) {
      if (!discarded()) setPrintState({ busy: false, error: actionMessage(cause, "Não foi possível preparar a impressão. Tente de novo.") });
    } finally {
      if (mine === order.current) printing.current = false;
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
