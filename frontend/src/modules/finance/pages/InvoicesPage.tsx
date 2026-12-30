import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { usePaletteSource } from "../../../components/command-palette";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { canAccessExitQueue } from "../../../layouts/appSidebarNav";
import { saoPauloDay } from "../../../lib/sao-paulo-day";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { useScreenAppearance } from "../../appearance";
import { listYardsFromApi } from "../../patios/yards/yards.service";
import { FiscalActionDialog, type FiscalActionDialogState, type FiscalNotice, type FiscalReread } from "../fiscal-documents/components/FiscalDocumentActions";
import type { FiscalDetailState, FiscalDocumentsViewModel } from "../fiscal-documents/components/fiscal-documents.shared";
import { FiscalDocumentsViewA } from "../fiscal-documents/components/FiscalDocumentsViewA";
import { FiscalDocumentsViewB } from "../fiscal-documents/components/FiscalDocumentsViewB";
import { FiscalDocumentsViewC } from "../fiscal-documents/components/FiscalDocumentsViewC";
import { FiscalReportPrintPortal } from "../fiscal-documents/components/FiscalReportPrint";
import { canExportFiscalReport, canReadFiscalDocuments } from "../fiscal-documents/fiscal-documents.labels";
import { fetchFiscalDocumentPdf, getFiscalDocument } from "../fiscal-documents/fiscal-documents.service";
import type { FiscalDocument, FiscalDocumentDetail } from "../fiscal-documents/fiscal-documents.types";
import { chartPeriod, FISCAL_SEARCH_MAX, fiscalFilterQuery, readFiscalFilter, UUID, writeFiscalFilter, type FiscalFilter } from "../fiscal-documents/fiscal-filter";
import { buildFiscalReportSheet } from "../fiscal-documents/fiscal-report";
import { useFiscalDaily } from "../fiscal-documents/useFiscalDaily";
import { useFiscalDocuments } from "../fiscal-documents/useFiscalDocuments";
import { useFiscalReport } from "../fiscal-documents/useFiscalReport";
import { useNfsePrint, type NfsePrintSource } from "../fiscal-documents/useNfsePrint";

// B-NFSE-TELA (F2) — a tela canônica "Documentos fiscais" em `/finance/documentos-fiscais` (a rota antiga
// `/finance/invoices` redireciona para cá). Substitui a parada fiscal de antes: a NFS-e já existe no servidor (F1, PR 917).
// É o CONTÊINER das 3 aparências aprovadas (`useScreenAppearance("documentos-fiscais")`, referência
// `screen-refs/nfse-3opcoes.reference.html`), no molde da tela-modelo `ChequesPage`/`WorkOrdersPage`: chama a rota UMA
// vez por filtro/página, guarda o filtro e entrega dados a uma view PURA. Trocar de aparência não repete a chamada.
// Estados §7: carregando, vazio, erro, acesso não permitido (rota guardada por `fiscal_documents:read`; 403 do servidor),
// desatualizado. Emitir é na ficha do processo. F5: o detalhe da linha atualiza a situação, cancela e arquiva (cada botão só
// com a `capability` do servidor); depois de cada ação a tela relê o detalhe e a lista, e só a leitura MAIS NOVA de cada
// nota vale (a resposta atrasada de um pedido antigo nunca apaga o dado de agora).

export const FISCAL_DOCUMENTS_APPEARANCE_KEY = "documentos-fiscais";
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
  const { appearance } = useScreenAppearance(FISCAL_DOCUMENTS_APPEARANCE_KEY);
  const canRead = canReadFiscalDocuments({ has: can });

  const navigate = useNavigate();
  const { activeContext } = useTenantContext();
  const { filter, page } = useMemo(() => readFiscalFilter(search), [search]);
  const go = useCallback((next: FiscalFilter, nextPage: number) => navigate({ search: writeFiscalFilter(search, next, nextPage) }, { replace: true }), [navigate, search]);
  const filterQuery = useMemo(() => fiscalFilterQuery(filter, processId), [filter, processId]);
  const query = useMemo(() => ({ ...filterQuery, page, pageSize: PAGE_SIZE }), [filterQuery, page]);
  const result = useFiscalDocuments(query, { enabled: canRead && !invalid });
  const list = invalid || !canRead
    ? { ...result, data: null, loading: false, failed: canRead, forbidden: !canRead, stale: false }
    : result;
  const searchFiscalDocuments = useCallback((term: string) => {
    const q = term.slice(0, FISCAL_SEARCH_MAX);
    return [{
      id: "fiscal-documents-search",
      label: `Buscar “${q}” em Documentos fiscais`,
      open: () => go({ ...filter, q }, 1),
    }];
  }, [filter, go]);
  usePaletteSource(Boolean(activeContext?.tenantId) && !list.forbidden && !invalid ? searchFiscalDocuments : null);

  const canExport = !list.forbidden && canExportFiscalReport({ has: can });
  const context = list.context;

  const [yards, setYards] = useState<readonly { readonly id: string; readonly name: string }[]>([]);
  const canReadYards = can("yard:read");
  useEffect(() => {
    if (invalid || !canReadYards || !context.tenantId) return;
    let alive = true;
    void listYardsFromApi(context, { search: "", isActive: "all", limit: 100 }).then((data) => {
      if (alive) setYards(data.items.map((yard) => ({ id: yard.id, name: yard.name })));
    });
    return () => {
      alive = false;
    };
  }, [canReadYards, context, invalid]);

  const refresh = list.refresh;
  useAutoRefresh((background) => void refresh(background), { enabled: canRead && !invalid });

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
  const onOpen = useCallback((document: FiscalDocument) => loadDetail(document.id), [loadDetail]);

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
    onOpen: (document) => void onOpen(document),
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
      {appearance === "B" ? <FiscalDocumentsViewB {...model} /> : appearance === "C" ? <FiscalDocumentsViewC {...model} /> : <FiscalDocumentsViewA {...model} />}
      {canExport && report.printing ? <FiscalReportPrintPortal key={report.printing.id} {...report.printing.print} onDone={report.printed} /> : null}
      {dialog ? <FiscalActionDialog key={`${dialog.kind}:${dialog.document.id}`} host={model} dialog={dialog} /> : null}
    </>
  );
}

/** Nome antigo do arquivo (a rota `/finance/invoices` agora só redireciona). */
export const InvoicesPage = FiscalDocumentsPage;

export default FiscalDocumentsPage;
