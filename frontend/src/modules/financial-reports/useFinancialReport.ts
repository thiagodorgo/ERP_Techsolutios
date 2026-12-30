import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { ApiError, apiRequest } from "../../services/api/client";
import { listHistoryCategories } from "../finance/classifications/financial-categories.service";
import { loadIssuingLogo } from "../registry/branches/useIssuingBranch";
import { buildClassificationListPath } from "../registry/financial-classifications/financial-classifications.service";
import { collectReportPages, PRINT_MAX_ROWS, saveReportFile } from "../process-reports/process-reports.service";
import type { ReportActionState } from "../process-reports/process-reports.types";
import { buildFinancialSheet, formatReportMoney, type FinancialPrintFilters, type FinancialSheet } from "./financial-report.print";
import {
  buildFinancialPath, downloadFinancial, FINANCIAL_REPORT_CURRENCY, fetchFinancialReport, fetchFinancialScopes, financialReportTotal, isPaidView, NO_FINANCIAL_SCOPES, VIEWS,
  type FinancialFilters, type FinancialReport, type FinancialScopes, type FinancialView, type ScopeOption,
} from "./financial-reports.service";

export type FinancialStatus = "loading" | "ready" | "empty" | "error" | "forbidden";
/** `amounts`: um valor por moeda, prontos para mostrar. */
export type ViewSummary = { readonly total: number; readonly amounts: readonly string[]; readonly pageOnly: boolean };
export type FinancialOptions = FinancialScopes & {
  readonly accounts: readonly ScopeOption[];
  readonly documentTypes: readonly ScopeOption[];
  readonly histories: readonly ScopeOption[];
  readonly costCenters: readonly ScopeOption[];
  readonly origins: readonly ScopeOption[];
};
export const NO_OPTIONS: FinancialOptions = { ...NO_FINANCIAL_SCOPES, accounts: [], documentTypes: [], histories: [], costCenters: [], origins: [] };

type Loaded = { readonly key: string; readonly summaryKey: string; readonly list: FinancialReport; readonly summaries: Partial<Record<FinancialView, ViewSummary>>; readonly at: string };
type Failure = { readonly key: string; readonly forbidden: boolean; readonly message: string | null };
const IDLE: ReportActionState = { busy: false, error: null };
export type PrintMode = "print" | "view";
export type FinancialPrint = { readonly sheet: FinancialSheet; readonly logoUrl: string | null };
const CHANGED = "A lista mudou enquanto a impressão era preparada. Peça a impressão de novo.";
const MISSING_TOTAL = "O total da relação não está disponível para impressão. Tente de novo.";
const TOO_LONG = `São mais de ${PRINT_MAX_ROWS.toLocaleString("pt-BR")} títulos. Reduza o período ou os filtros para imprimir, ou use Exportar.`;

/**
 * Todas as páginas dos filtros atuais. Folha de dinheiro não sai cortada nem desencontrada do total: passa do teto, muda no
 * meio ou repete título, a impressão é recusada.
 */
async function collectForPrint(filters: FinancialFilters, context: Parameters<typeof fetchFinancialReport>[1]): Promise<FinancialReport> {
  let first: FinancialReport | null = null;
  const items = await collectReportPages(async (offset, limit) => {
    const page = await fetchFinancialReport({ ...filters, offset, limit }, context);
    first ??= page;
    if (page.total > PRINT_MAX_ROWS) throw new Error(TOO_LONG);
    if (!page.totalsByCurrency?.length && financialReportTotal(page, filters.view) === null) throw new Error(MISSING_TOTAL);
    if (page.total !== first.total || page.totalAmount !== first.totalAmount
      || page.totalPaidAmount !== first.totalPaidAmount || page.pendingReviewCount !== first.pendingReviewCount
      || JSON.stringify(page.totalsByCurrency) !== JSON.stringify(first.totalsByCurrency)) throw new Error(CHANGED);
    return page;
  });
  const report = first as FinancialReport | null;
  if (!report || items.length !== report.total || new Set(items.map((row) => row.id)).size !== items.length) throw new Error(CHANGED);
  return { ...report, items };
}

function printFilters(filters: FinancialFilters, options: FinancialOptions, partyName: string | undefined): FinancialPrintFilters {
  const name = (list: readonly ScopeOption[], id: string | undefined) => (id ? list.find((item) => item.id === id)?.name ?? "selecionado" : undefined);
  const others = ([
    ["Filial", name(options.branches, filters.branchId)], ["Pátio", name(options.yards, filters.yardId)],
    ["Unidade operacional", name(options.uops, filters.uopId)], ["Delegacia", name(options.authorities, filters.authorityId)],
    ["Busca", filters.search],
  ] as const).flatMap(([label, value]) => (value ? [[label, value] as const] : []));
  return {
    party: filters.partyId ? partyName ?? "selecionado" : undefined, documentType: name(options.documentTypes, filters.documentTypeId), history: name(options.histories, filters.historyCategoryId),
    costCenter: name(options.costCenters, filters.costCenterId), origin: name(options.origins, filters.originCategoryId),
    account: name(options.accounts, filters.accountId), from: filters.from, to: filters.to, basis: filters.basis, others,
  };
}
/** A moeda vem do servidor. Resposta sem ela: a folha já tem todas as linhas e usa a moeda dos títulos que ela imprime. */
function guaranteedCurrency(report: FinancialReport): string | null {
  if (report.currency !== undefined) return report.currency;
  const currencies = new Set(report.items.map((row) => row.currency));
  return currencies.size === 1 ? [...currencies][0] : null;
}
/** O recorte por pessoa pertence à visão em que foi escolhido. Os blocos mostram a consulta que cada clique abre. */
export function filtersForView(filters: FinancialFilters, view: FinancialView): FinancialFilters {
  return { ...filters, view, partyId: view === filters.view ? filters.partyId : undefined };
}

function summaryOf(view: FinancialView, report: FinancialReport): ViewSummary {
  const paid = isPaidView(view);
  if (report.totalsByCurrency?.length) {
    return {
      total: report.total, pageOnly: false,
      amounts: report.totalsByCurrency.map((group) => formatReportMoney(paid ? group.totalPaidAmount : group.totalAmount, group.currency)),
    };
  }
  const amount = financialReportTotal(report, view);
  if (amount !== null) return { total: report.total, amounts: [formatReportMoney(amount, FINANCIAL_REPORT_CURRENCY)], pageOnly: false };

  const cents = report.items.reduce((sum, row) => {
    const value = paid ? row.paidAmount : row.amount;
    return sum + (value === null ? 0n : BigInt(value.replace(".", "")));
  }, 0n);
  const absolute = cents < 0n ? -cents : cents;
  const fraction = String(absolute % 100n).padStart(2, "0");
  return { total: report.total, amounts: [formatReportMoney(`${cents < 0n ? "-" : ""}${absolute / 100n}.${fraction}`, FINANCIAL_REPORT_CURRENCY)], pageOnly: true };
}

/**
 * Lista da visão escolhida e os quatro blocos. Uma linha basta nas outras visões quando o servidor manda o agregado.
 * A resposta só vale para os filtros e a organização que a pediram. Queda na atualização mantém a tela, com aviso.
 */
export function useFinancialReport(filters: FinancialFilters, online: boolean) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const sequence = useRef(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [options, setOptions] = useState<FinancialOptions>(NO_OPTIONS);
  const [exportState, setExportState] = useState<ReportActionState>(IDLE);
  const tenantId = activeContext?.tenantId;
  const context = useMemo(
    () => ({ token: session?.accessToken, tenantId, branchId: activeContext?.branchId, role: activeContext?.role, permissions: activeContext?.permissions }),
    [activeContext, session?.accessToken, tenantId],
  );
  const scope = `${tenantId ?? ""}|${activeContext?.branchId ?? ""}`;
  const key = `${scope}|${buildFinancialPath(filters)}`;
  const summaryKey = `${scope}|${buildFinancialPath({ ...filters, view: filters.partyId ? filters.view : "receivable_open", offset: 0 })}`;
  const searchTitles = useCallback(async (search: string) => {
    const report = await fetchFinancialReport({ ...filters, search, limit: 8, offset: 0 }, context);
    return report.items;
  }, [context, filters]);

  const refresh = useCallback(async () => {
    if (!online) return;
    const current = ++sequence.current;
    try {
      const list = fetchFinancialReport(filters, context);
      const others = VIEWS.filter((view) => view.id !== filters.view).map(async (view) => {
        const firstPage = { ...filtersForView(filters, view.id), offset: 0 };
        const sample = await fetchFinancialReport({ ...firstPage, limit: 1 }, context);
        const report = !sample.totalsByCurrency?.length && financialReportTotal(sample, view.id) === null && sample.total > sample.items.length
          ? await fetchFinancialReport(firstPage, context)
          : sample;
        return [view.id, summaryOf(view.id, report)] as const;
      });
      const [listData, settled] = await Promise.all([list, Promise.allSettled(others)]);
      if (current !== sequence.current) return;
      const summaries: Partial<Record<FinancialView, ViewSummary>> = { [filters.view]: summaryOf(filters.view, listData) };
      for (const result of settled) if (result.status === "fulfilled") summaries[result.value[0]] = result.value[1];
      setLoaded({ key, summaryKey, list: listData, summaries, at: new Date().toISOString() });
      setFailure(null);
    } catch (cause) {
      if (current !== sequence.current) return;
      const status = cause instanceof ApiError ? cause.status : 0;
      if (status >= 400 && status < 500 && status !== 408 && status !== 429) setLoaded(null);
      setFailure({ key, forbidden: status === 401 || status === 403, message: refusalMessage(cause) });
    }
    // `key` resume os filtros e a organização.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, context, online]);
  useEffect(() => { void refresh(); return () => { sequence.current += 1; }; }, [refresh]);

  useEffect(() => {
    let alive = true;
    setOptions(NO_OPTIONS);
    const only = <T,>(work: Promise<T>, fallback: T) => work.catch(() => fallback);
    const classify = (type: "costCenter" | "origin") => loadNamedOptions((offset) =>
      apiRequest<NamedPage>(buildClassificationListPath(type, { search: "", status: "active", limit: 100, offset }), context));
    void Promise.all([
      fetchFinancialScopes(),
      only(loadNamedOptions((offset) => apiRequest<NamedPage>(`/financial-accounts?limit=100&offset=${offset}`, context)), []),
      only(listHistoryCategories(context).then((data) => data.items.map((item) => ({ id: item.id, name: item.name }))), []),
      only(classify("costCenter"), []),
      only(classify("origin"), []),
    ]).then(([scopes, accounts, histories, costCenters, origins]) => { if (alive) setOptions({ ...scopes, accounts, documentTypes: [], histories, costCenters, origins }); });
    return () => { alive = false; };
    // As listas mudam só com a organização.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);

  // Os tipos de documento vêm em lotes e podem ser pedidos de novo quando a consulta falha.
  const [types, setTypes] = useState<{ readonly scope: string; readonly items: readonly ScopeOption[]; readonly failed: boolean } | null>(null);
  const [typesAttempt, setTypesAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    setTypes(null);
    loadNamedOptions((offset) => apiRequest<NamedPage>(`/document-types?limit=100&offset=${offset}`, context)).then(
      (items) => { if (alive) setTypes({ scope, items, failed: false }); },
      (cause) => {
        // Sem a permissão do cadastro o filtro só não aparece; não é falha a tentar de novo.
        const refused = cause instanceof ApiError && (cause.status === 401 || cause.status === 403);
        if (alive) setTypes({ scope, items: [], failed: !refused });
      },
    );
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, typesAttempt]);
  const allOptions = useMemo(() => ({ ...options, documentTypes: types?.scope === scope ? types.items : [] }), [options, types, scope]);
  const retryDocumentTypes = useCallback(() => setTypesAttempt((value) => value + 1), []);

  const activeScope = useRef(scope);
  useLayoutEffect(() => { activeScope.current = scope; setExportState(IDLE); return () => { activeScope.current = ""; }; }, [scope]);
  const runExport = useCallback(async (format: "csv" | "xlsx") => {
    const asked = scope;
    setExportState({ busy: true, error: null });
    try {
      const file = await downloadFinancial(filters, format);
      // Trocou de organização ou saiu da tela durante o preparo: o arquivo da anterior não é entregue.
      if (activeScope.current !== asked) return;
      saveReportFile(file);
      setExportState(IDLE);
    } catch (cause) {
      if (activeScope.current !== asked) return;
      setExportState({ busy: false, error: exportMessage(cause) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // A folha vale para o recorte que a pediu (a página da lista não conta). Trocar o recorte ou a organização descarta.
  const printPath = buildFinancialPath({ ...filters, offset: 0 });
  const cut = useMemo(() => Symbol(printPath), [printPath]);
  const currentCut = useRef<symbol | null>(null);
  const printing = useRef<symbol | null>(null);
  const [printState, setPrintState] = useState<{ readonly cut: symbol } & ReportActionState>({ cut, ...IDLE });
  const [printed, setPrinted] = useState<{ readonly cut: symbol; readonly mode: PrintMode; readonly print: FinancialPrint } | null>(null);
  useLayoutEffect(() => {
    currentCut.current = cut;
    setPrinted(null);
    return () => { currentCut.current = null; };
  }, [cut]);
  const runPrint = useCallback(async (mode: PrintMode = "print", partyName?: string) => {
    if (printing.current === cut) return;
    printing.current = cut;
    setPrintState({ cut, busy: true, error: null });
    try {
      const report = await collectForPrint(filters, context);
      if (currentCut.current !== cut) return;
      const logo = filters.yardId ? await loadIssuingLogo(context, filters.yardId) : null;
      const logoUrl = logo?.status === "ready" ? logo.logoUrl : null;
      if (currentCut.current !== cut) { if (logoUrl) URL.revokeObjectURL(logoUrl); return; }
      const sheet = buildFinancialSheet({
        view: filters.view, report, filters: printFilters(filters, allOptions, partyName ?? report.items[0]?.partyName ?? undefined), organizationName: activeContext?.tenantName ?? "",
        now: new Date(), money: formatReportMoney, totalCurrency: guaranteedCurrency(report),
      });
      setPrinted({ cut, mode, print: { sheet, logoUrl } });
      setPrintState({ cut, ...IDLE });
    } catch (cause) {
      if (currentCut.current === cut) setPrintState({ cut, busy: false, error: printMessage(cause) });
    } finally {
      if (printing.current === cut) printing.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cut, context, allOptions]);
  const logoUrl = printed?.print.logoUrl ?? null;
  useEffect(() => () => { if (logoUrl) URL.revokeObjectURL(logoUrl); }, [logoUrl]);
  const clearPrint = useCallback(() => setPrinted(null), []);
  // A folha que está na tela é a mesma que vai para o papel.
  const printShown = useCallback(() => setPrinted((current) => (current ? { ...current, mode: "print" } : current)), []);

  const failed = failure?.key === key ? failure : null;
  const list = loaded?.key === key ? loaded.list : null;
  const status: FinancialStatus = failed?.forbidden ? "forbidden" : list ? (list.items.length === 0 ? "empty" : "ready") : failed || !online ? "error" : "loading";
  const summaries = status !== "forbidden" && loaded?.summaryKey === summaryKey ? loaded.summaries : null;
  // Um subtotal da página anterior não vale enquanto a nova página carrega.
  const summaryMatchesPage = Boolean(list) || !Object.values(summaries ?? {}).some((summary) => summary?.pageOnly);
  return {
    status, list, exportState, runExport, refresh, searchTitles, options: allOptions, runPrint, clearPrint, printShown, retryDocumentTypes,
    documentTypesFailed: types?.scope === scope && types.failed,
    printMode: printed?.cut === cut ? printed.mode : "print" as PrintMode,
    printState: printState.cut === cut ? { busy: printState.busy, error: printState.error } : IDLE,
    print: printed?.cut === cut && status !== "forbidden" ? printed.print : null,
    summaries: summaryMatchesPage ? summaries : null,
    stale: Boolean(list && ((failed && !failed.forbidden) || !online)),
    errorDetail: failed?.message ?? null,
    updatedAt: loaded?.at ?? null,
  };
}

function refusalMessage(cause: unknown): string | null {
  if (cause instanceof ApiError && cause.reason === "scope_forbidden") return "A filial, o pátio ou a unidade escolhida não está no seu acesso. Tire esse filtro para continuar.";
  return null;
}

type NamedPage = { data?: unknown; items?: unknown; pagination?: { total?: unknown } };

async function loadNamedOptions(loadPage: (offset: number) => Promise<NamedPage>): Promise<ScopeOption[]> {
  const all: ScopeOption[] = [];
  for (let offset = 0; ;) {
    const page = await loadPage(offset);
    const body = (page.data ?? page) as { items?: unknown; pagination?: { total?: unknown } };
    const size = Array.isArray(body.items) ? body.items.length : 0;
    all.push(...namedItems(page));
    offset += size;
    const total = Number(body.pagination?.total ?? 0);
    if (size === 0 || !Number.isFinite(total) || offset >= total) return all;
  }
}

/** A lista de um cadastro `{ items: [{ id, name }] }`, com ou sem o envelope `data`. */
function namedItems(input: { data?: unknown; items?: unknown }): ScopeOption[] {
  const list = (input.data as { items?: unknown } | undefined)?.items ?? input.items;
  return (Array.isArray(list) ? list : []).flatMap((item: { id?: unknown; name?: unknown }) => (typeof item?.id === "string" && typeof item.name === "string" ? [{ id: item.id, name: item.name }] : []));
}

function printMessage(cause: unknown): string {
  if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) return "Seu perfil não pode consultar estas contas.";
  if (cause instanceof Error && [CHANGED, TOO_LONG, MISSING_TOTAL].includes(cause.message)) return cause.message;
  return refusalMessage(cause) ?? "Não foi possível preparar a impressão. Tente de novo.";
}

function exportMessage(cause: unknown): string {
  if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) return "Seu perfil não pode gerar este arquivo.";
  if (cause instanceof Error && /preparado/.test(cause.message)) return cause.message;
  return refusalMessage(cause) ?? "Não foi possível gerar o arquivo. Tente de novo.";
}
