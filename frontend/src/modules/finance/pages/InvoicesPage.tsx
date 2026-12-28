import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";

import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useScreenAppearance } from "../../appearance";
import { listYardsFromApi } from "../../patios/yards/yards.service";
import { FiscalActionDialog, type FiscalActionDialogState, type FiscalNotice, type FiscalReread } from "../fiscal-documents/components/FiscalDocumentActions";
import { EMPTY_FISCAL_FILTER, type FiscalDetailState, type FiscalDocumentsViewModel, type FiscalFilter } from "../fiscal-documents/components/fiscal-documents.shared";
import { FiscalDocumentsViewA } from "../fiscal-documents/components/FiscalDocumentsViewA";
import { FiscalDocumentsViewB } from "../fiscal-documents/components/FiscalDocumentsViewB";
import { FiscalDocumentsViewC } from "../fiscal-documents/components/FiscalDocumentsViewC";
import { canReadFiscalDocuments } from "../fiscal-documents/fiscal-documents.labels";
import { getFiscalDocument } from "../fiscal-documents/fiscal-documents.service";
import type { FiscalDocument, FiscalDocumentDetail } from "../fiscal-documents/fiscal-documents.types";
import { useFiscalDocuments } from "../fiscal-documents/useFiscalDocuments";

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
const PAGE_SIZE = 25;

export function FiscalDocumentsPage() {
  const { search } = useLocation();
  const values = new URLSearchParams(search).getAll("processId");
  const invalid = values.length > 1 || (values.length === 1 && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(values[0]!));
  const processId = invalid ? undefined : values[0];
  const [filter, setFilter] = useState<FiscalFilter>(EMPTY_FISCAL_FILTER);
  return <FiscalDocumentsContext key={invalid ? `invalid:${search}` : processId ?? "all"} processId={processId} invalid={invalid} filter={filter} setFilter={setFilter} />;
}

function FiscalDocumentsContext({ processId, invalid, filter, setFilter }: { readonly processId: string | undefined; readonly invalid: boolean; readonly filter: FiscalFilter; readonly setFilter: (filter: FiscalFilter) => void }) {
  const { can } = usePermissions();
  const { appearance } = useScreenAppearance(FISCAL_DOCUMENTS_APPEARANCE_KEY);
  const canRead = canReadFiscalDocuments({ has: can });

  const [page, setPage] = useState(1);
  const query = useMemo(() => ({ page, pageSize: PAGE_SIZE, status: filter.status, yardId: filter.yardId, archived: filter.archived, processId }), [page, filter, processId]);
  const result = useFiscalDocuments(query, { enabled: canRead && !invalid });
  const list = invalid && canRead ? { ...result, data: null, loading: false, failed: true, forbidden: false, stale: false } : result;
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

  const model: FiscalDocumentsViewModel = {
    list,
    filter,
    onFilter: (next) => {
      setPage(1);
      setFilter(next);
    },
    page,
    pageSize: PAGE_SIZE,
    onPage: setPage,
    yards,
    details,
    onOpen: (document) => void onOpen(document),
    onRetry: () => void refresh(false),
    context,
    onChanged,
    notice,
    onNotice: setNotice,
    onDialog: setDialog,
  };

  return (
    <>
      {appearance === "B" ? <FiscalDocumentsViewB {...model} /> : appearance === "C" ? <FiscalDocumentsViewC {...model} /> : <FiscalDocumentsViewA {...model} />}
      {dialog ? <FiscalActionDialog key={`${dialog.kind}:${dialog.document.id}`} host={model} dialog={dialog} /> : null}
    </>
  );
}

/** Nome antigo do arquivo (a rota `/finance/invoices` agora só redireciona). */
export const InvoicesPage = FiscalDocumentsPage;

export default FiscalDocumentsPage;
