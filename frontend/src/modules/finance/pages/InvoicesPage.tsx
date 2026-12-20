import { useCallback, useEffect, useMemo, useState } from "react";

import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useScreenAppearance } from "../../appearance";
import { listYardsFromApi } from "../../patios/yards/yards.service";
import { EMPTY_FISCAL_FILTER, type FiscalDetailState, type FiscalDocumentsViewModel, type FiscalFilter } from "../fiscal-documents/components/fiscal-documents.shared";
import { FiscalDocumentsViewA } from "../fiscal-documents/components/FiscalDocumentsViewA";
import { FiscalDocumentsViewB } from "../fiscal-documents/components/FiscalDocumentsViewB";
import { FiscalDocumentsViewC } from "../fiscal-documents/components/FiscalDocumentsViewC";
import { canReadFiscalDocuments } from "../fiscal-documents/fiscal-documents.labels";
import { getFiscalDocument } from "../fiscal-documents/fiscal-documents.service";
import type { FiscalDocument } from "../fiscal-documents/fiscal-documents.types";
import { useFiscalDocuments } from "../fiscal-documents/useFiscalDocuments";

// B-NFSE-TELA (F2) — a tela canônica "Documentos fiscais" em `/finance/documentos-fiscais` (a rota antiga
// `/finance/invoices` redireciona para cá). Substitui a parada fiscal de antes: a NFS-e já existe no servidor (F1, PR 917).
// É o CONTÊINER das 3 aparências aprovadas (`useScreenAppearance("documentos-fiscais")`, referência
// `screen-refs/nfse-3opcoes.reference.html`), no molde da tela-modelo `ChequesPage`/`WorkOrdersPage`: chama a rota UMA
// vez por filtro/página, guarda o filtro e entrega dados a uma view PURA. Trocar de aparência não repete a chamada.
// Estados §7: carregando, vazio, erro, acesso não permitido (rota guardada por `fiscal_documents:read`; 403 do servidor),
// desatualizado. A tela só lê: emitir é na ficha do processo; cancelar, arquivar e reconsultar não são desta tela.

export const FISCAL_DOCUMENTS_APPEARANCE_KEY = "documentos-fiscais";
const PAGE_SIZE = 25;

export function FiscalDocumentsPage() {
  const { can } = usePermissions();
  const { appearance } = useScreenAppearance(FISCAL_DOCUMENTS_APPEARANCE_KEY);
  const canRead = canReadFiscalDocuments({ has: can });

  const [filter, setFilter] = useState<FiscalFilter>(EMPTY_FISCAL_FILTER);
  const [page, setPage] = useState(1);
  const query = useMemo(() => ({ page, pageSize: PAGE_SIZE, status: filter.status, yardId: filter.yardId }), [page, filter]);
  const list = useFiscalDocuments(query, { enabled: canRead });
  const context = list.context;

  const [yards, setYards] = useState<readonly { readonly id: string; readonly name: string }[]>([]);
  const canReadYards = can("yard:read");
  useEffect(() => {
    if (!canReadYards || !context.tenantId) return;
    let alive = true;
    void listYardsFromApi(context, { search: "", isActive: "all", limit: 100 }).then((data) => {
      if (alive) setYards(data.items.map((yard) => ({ id: yard.id, name: yard.name })));
    });
    return () => {
      alive = false;
    };
  }, [canReadYards, context]);

  const refresh = list.refresh;
  useAutoRefresh(refresh, { enabled: canRead });

  const [details, setDetails] = useState<Readonly<Record<string, FiscalDetailState>>>({});
  const onOpen = useCallback(
    async (document: FiscalDocument) => {
      setDetails((current) => ({ ...current, [document.id]: { loading: true, detail: current[document.id]?.detail ?? null, failed: false } }));
      try {
        const detail = await getFiscalDocument(context, document.id);
        setDetails((current) => ({ ...current, [document.id]: { loading: false, detail, failed: false } }));
      } catch {
        setDetails((current) => ({ ...current, [document.id]: { loading: false, detail: current[document.id]?.detail ?? null, failed: true } }));
      }
    },
    [context],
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
  };

  return appearance === "B" ? <FiscalDocumentsViewB {...model} /> : appearance === "C" ? <FiscalDocumentsViewC {...model} /> : <FiscalDocumentsViewA {...model} />;
}

/** Nome antigo do arquivo (a rota `/finance/invoices` agora só redireciona). */
export const InvoicesPage = FiscalDocumentsPage;

export default FiscalDocumentsPage;
