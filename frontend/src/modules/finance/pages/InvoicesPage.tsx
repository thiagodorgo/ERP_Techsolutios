import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { usePaletteSource, type PaletteSource } from "../../../components/command-palette";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { canAccessExitQueue } from "../../../layouts/appSidebarNav";
import { saoPauloDay } from "../../../lib/sao-paulo-day";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { listYardsFromApi } from "../../patios/yards/yards.service";
import { readAllPages } from "../../../services/api/read-all-pages";
import { FiscalActionDialog, type FiscalActionDialogState, type FiscalNotice, type FiscalReread } from "../fiscal-documents/components/FiscalDocumentActions";
import type { FiscalDetailState, FiscalDocumentsViewModel } from "../fiscal-documents/components/fiscal-documents.shared";
import { FiscalDocumentsViewA } from "../fiscal-documents/components/FiscalDocumentsViewA";
import { FiscalReportPrintPortal } from "../fiscal-documents/components/FiscalReportPrint";
import { canExportFiscalReport, canReadFiscalDocuments } from "../fiscal-documents/fiscal-documents.labels";
import { fetchFiscalDocumentPdf, getFiscalDocument, listFiscalDocuments } from "../fiscal-documents/fiscal-documents.service";
import type { FiscalDocument, FiscalDocumentDetail } from "../fiscal-documents/fiscal-documents.types";
import { chartPeriod, fiscalFilterQuery, FISCAL_SEARCH_MAX, readFiscalFilter, UUID, writeFiscalFilter, type FiscalFilter } from "../fiscal-documents/fiscal-filter";
import { buildFiscalReportSheet } from "../fiscal-documents/fiscal-report";
import { useFiscalDaily } from "../fiscal-documents/useFiscalDaily";
import { useFiscalDocuments } from "../fiscal-documents/useFiscalDocuments";
import { useFiscalReport } from "../fiscal-documents/useFiscalReport";
import { useNfsePrint, type NfsePrintSource } from "../fiscal-documents/useNfsePrint";

// Documentos fiscais usa os componentes da lista operacional e a busca da barra lateral.
// Emissão fica na ficha do processo. As ações desta lista releem a nota e a lista após cada pedido.

const PAGE_SIZE = 12;

export function FiscalDocumentsPage() {
  const { search } = useOwnSearch();
  const values = new URLSearchParams(search).getAll("processId");
  const invalid = values.length > 1 || (values.length === 1 && !UUID.test(values[0]!));
  const processId = invalid ? undefined : values[0];
  const { activeContext } = useTenantContext();
  const { session } = useAuth();
  // Trocar de organização, de pessoa ou de processo recomeça a tela: linha aberta, janela e retrato não passam adiante.
  return <FiscalDocumentsContext key={[activeContext?.tenantId, session?.user.id, invalid ? `invalid:${search}` : processId ?? "all"].join("|")} processId={processId} invalid={invalid} search={search} />;
}

/**
 * O endereço, só enquanto for de quem está na tela. O filtro que a pessoa ou a organização anterior deixou nele (pátio,
 * busca, processo) nunca chega a ser consultado: vale vazio já na primeira leitura e sai do endereço em seguida.
 */
function useOwnSearch(): { readonly search: string } {
  const { search } = useLocation();
  const navigate = useNavigate();
  const { activeContext } = useTenantContext();
  const { session } = useAuth();
  const identity = activeContext?.tenantId && session?.user.id ? `${activeContext.tenantId}|${session.user.id}` : null;
  const [owner, setOwner] = useState<{ readonly identity: string | null; readonly foreign: string | null }>({ identity, foreign: null });
  const changed = identity !== null && owner.identity !== identity;
  const foreign = changed ? (owner.identity === null ? null : search) : owner.foreign;
  if (changed) setOwner({ identity, foreign: foreign || null });
  useEffect(() => {
    if (!foreign) return;
    if (foreign === search) navigate({ search: "" }, { replace: true });
    else setOwner((current) => ({ ...current, foreign: null }));
  }, [foreign, search, navigate]);
  return { search: foreign && foreign === search ? "" : search };
}

function FiscalDocumentsContext({ processId, invalid, search }: { readonly processId: string | undefined; readonly invalid: boolean; readonly search: string }) {
  const { can, permissions } = usePermissions();
  const { session } = useAuth();
  const canOpenProcess = canAccessExitQueue(permissions, session?.user.backendRoles, ["impound:read"], [
    "screen:patios.processes",
    "screen:patios.processDetail",
  ]);
  const canRead = canReadFiscalDocuments({ has: can });

  const navigate = useNavigate();
  const { activeContext } = useTenantContext();
  const { filter, page } = useMemo(() => readFiscalFilter(search), [search]);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const go = useCallback((next: FiscalFilter, nextPage: number) => {
    setOpenKey(null);
    navigate({ search: writeFiscalFilter(search, next, nextPage) }, { replace: true });
  }, [navigate, search]);
  const filterQuery = useMemo(() => fiscalFilterQuery(filter, processId), [filter, processId]);
  const query = useMemo(() => ({ ...filterQuery, page, pageSize: PAGE_SIZE }), [filterQuery, page]);
  const result = useFiscalDocuments(query, { enabled: canRead && !invalid });
  const list = invalid || !canRead
    ? { ...result, data: null, loading: false, failed: canRead, forbidden: !canRead, stale: false }
    : result;
  const canExport = !list.forbidden && canExportFiscalReport({ has: can });
  const context = list.context;

  const [yards, setYards] = useState<readonly { readonly id: string; readonly name: string }[]>([]);
  const canReadYards = can("yard:read");
  useEffect(() => {
    if (invalid || !canReadYards || !context.tenantId) return;
    let alive = true;
    void readAllPages((page) => listYardsFromApi(context, { search: "", isActive: "all", ...page })).then((data) => {
      if (alive) setYards(data.items.map((yard) => ({ id: yard.id, name: yard.name })));
    });
    return () => {
      alive = false;
    };
  }, [canReadYards, context, invalid]);

  const refresh = list.refresh;
  useAutoRefresh(async (background) => {
    await refresh(background);
  }, { enabled: canRead && !invalid });

  const [details, setDetails] = useState<Readonly<Record<string, FiscalDetailState>>>({});
  // Só a leitura MAIS NOVA de cada nota vale: a resposta atrasada de uma abertura antiga, que chega depois da releitura
  // de uma ação, não apaga o detalhe de agora.
  const detailTickets = useRef(new Map<string, number>());
  const loadDetail = useCallback(
    async (documentId: string): Promise<FiscalDocumentDetail | null> => {
      const ticket = (detailTickets.current.get(documentId) ?? 0) + 1;
      detailTickets.current.set(documentId, ticket);
      const latest = () => detailTickets.current.get(documentId) === ticket;
      setDetails((current) => ({ ...current, [documentId]: { loading: true, detail: current[documentId]?.detail ?? null, failed: false } }));
      try {
        const detail = await getFiscalDocument(context, documentId);
        if (latest()) setDetails((current) => ({ ...current, [documentId]: { loading: false, detail, failed: false } }));
        return detail;
      } catch {
        if (latest()) setDetails((current) => ({ ...current, [documentId]: { loading: false, detail: current[documentId]?.detail ?? null, failed: true } }));
        return null;
      }
    },
    [context],
  );
  const toggleDetail = (document: FiscalDocument) => {
    const next = openKey === document.id ? null : document.id;
    setOpenKey(next);
    if (next) void loadDetail(next);
  };

  const searchesNames = can("parties:read_personal");
  const currentPalette = useRef<PaletteSource | null>(null);
  const paletteSource = useCallback<PaletteSource>(async (term) => {
    const isCurrent = () => currentPalette.current === paletteSource;
    if (!isCurrent()) return [];
    const next = { ...filter, q: term.slice(0, FISCAL_SEARCH_MAX) };
    const result = await listFiscalDocuments(context, { ...fiscalFilterQuery(next, processId), page: 1, pageSize: PAGE_SIZE });
    if (!isCurrent()) return [];
    return result.items.flatMap((document) => {
      const label = [
        document.number ? "nº " + document.number : null,
        searchesNames ? document.partyName : null,
      ].filter(Boolean).join(" · ");
      return label ? [{
        id: document.id,
        label,
        open: () => {
          if (!isCurrent()) return;
          go(next, 1);
          setOpenKey(document.id);
          void loadDetail(document.id);
        },
      }] : [];
    });
  }, [context, filter, go, loadDetail, processId, searchesNames]);
  const allowedPalette = list.forbidden || invalid || !context.tenantId ? null : paletteSource;
  useLayoutEffect(() => {
    currentPalette.current = allowedPalette;
    return () => { currentPalette.current = null; };
  }, [allowedPalette]);
  usePaletteSource(allowedPalette);

  // Depois de TODA ação (feita, recusada ou de resultado desconhecido) a tela relê a lista e o detalhe do servidor.
  const [notice, setNotice] = useState<FiscalNotice | null>(null);
  // A janela de cancelar/arquivar é da página: a nota pode sair da lista (filtro ligado) sem levar o resultado junto.
  const [dialog, setDialog] = useState<FiscalActionDialogState | null>(null);
  const onChanged = useCallback(
    async (documentId: string): Promise<FiscalReread> => {
      const [reread, detail] = await Promise.all([refresh(true), loadDetail(documentId)]);
      return { detail, listRead: reread !== null, listed: reread === null || reread.items.some((item) => item.id === documentId) };
    },
    [refresh, loadDetail],
  );

  // A última página pode sumir (nota arquivada, filtro de outra pessoa): a tela volta para a última que existe.
  const pagination = list.loading ? undefined : list.data?.pagination;
  const lastPage = pagination && pagination.totalItems > 0 && page > pagination.totalPages ? pagination.totalPages : null;
  useEffect(() => {
    if (lastPage !== null) go(filter, lastPage);
  }, [lastPage, go, filter]);

  const chart = list.forbidden || invalid ? null : chartPeriod(filter, saoPauloDay(new Date().toISOString())!);
  const daily = useFiscalDaily(context, chart && { ...fiscalFilterQuery({ ...filter, ...chart }, processId), sort: undefined }, list.lastUpdatedAt);

  const report = useFiscalReport({
    enabled: canExport,
    context,
    query: filterQuery,
    list,
    refresh,
    toSheet: (data) =>
      buildFiscalReportSheet(data, {
        organizationName: activeContext?.tenantName ?? "",
        filter,
        yardName: yards.find((yard) => yard.id === filter.yardId)?.name ?? null,
        singleProcess: processId !== undefined,
      }),
  });

  // "Imprimir" de UMA nota: os bytes são desta nota, e ela é relida depois deles.
  const printSource = useMemo<NfsePrintSource>(
    () => ({
      fetch: (printContext, document) => fetchFiscalDocumentPdf(printContext, document.id),
      confirm: async (document) => {
        const { detail } = await onChanged(document.id);
        if (detail === null) return "unknown";
        return detail.id === document.id && detail.status === document.status ? "same" : "changed";
      },
    }),
    [onChanged],
  );
  const reread = useCallback(() => refresh(true), [refresh]);
  const print = useNfsePrint(context, reread, printSource);

  const model: FiscalDocumentsViewModel = {
    list,
    filter,
    onFilter: (next) => go(next, 1),
    page,
    pageSize: PAGE_SIZE,
    onPage: (next) => go(filter, next),
    yards,
    details,
    openKey,
    onToggleDetail: toggleDetail,
    onRetry: () => void refresh(false),
    context,
    onChanged,
    notice,
    onNotice: setNotice,
    onDialog: setDialog,
    report: canExport ? report : null,
    daily,
    print,
    canOpenProcess,
  };

  return (
    <>
      <FiscalDocumentsViewA {...model} />
      {canExport && report.printing ? <FiscalReportPrintPortal key={report.printing.id} {...report.printing.print} onDone={report.printed} /> : null}
      {dialog ? <FiscalActionDialog key={`${dialog.kind}:${dialog.document.id}`} host={model} dialog={dialog} /> : null}
    </>
  );
}

/** Nome antigo do arquivo (a rota `/finance/invoices` agora só redireciona). */
export const InvoicesPage = FiscalDocumentsPage;

export default FiscalDocumentsPage;
