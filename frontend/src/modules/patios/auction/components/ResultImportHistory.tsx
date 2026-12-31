import { useEffect, useState } from "react";
import { DenseTable, type DenseColumn } from "../../../../components/dense-list";
import { StatePanel } from "../../../../components/patterns/StatePanel";
import { Alert, Button } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { listResultImportHistory, type ResultImportHistoryPage } from "../auction-result-import";
import type { AuctionApiContext } from "../auction.types";

type State = { readonly kind: "loading" } | { readonly kind: "ready"; readonly page: ResultImportHistoryPage } | { readonly kind: "error" | "forbidden" };
const columns: readonly DenseColumn<ResultImportHistoryPage["items"][number]>[] = [
  { key: "data", header: "Data", tabular: true, render: (row) => new Date(row.createdAt).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }) },
  { key: "situacao", header: "Situação", render: (row) => row.label },
  { key: "linhas", header: "Linhas", tabular: true, align: "right", render: (row) => row.total },
  { key: "registradas", header: "Registradas", tabular: true, align: "right", render: (row) => row.applied },
  { key: "repetidas", header: "Já registradas", tabular: true, align: "right", render: (row) => row.replayed },
  { key: "recusadas", header: "Recusadas", tabular: true, align: "right", render: (row) => row.rejected },
];

export function ResultImportHistory({ context, eventId, refreshKey }: { readonly context: AuctionApiContext; readonly eventId: string; readonly refreshKey: unknown }) {
  const [opened, setOpened] = useState(false);
  const [page, setPage] = useState(0);
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<State>({ kind: "loading" });
  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();
    setState({ kind: "loading" });
    void listResultImportHistory(context, eventId, page, controller.signal).then(
      (result) => { if (!controller.signal.aborted) setState({ kind: "ready", page: result }); },
      (error: unknown) => { if (!controller.signal.aborted) setState({ kind: error instanceof ApiError && error.status === 403 ? "forbidden" : "error" }); },
    );
    return () => controller.abort();
  }, [context, eventId, opened, page, revision, refreshKey]);
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-actions"><Button size="sm" variant="secondary" aria-expanded={opened} onClick={() => setOpened(!opened)}>Histórico de importações</Button></div>
      {opened ? <>
        {state.kind === "loading" ? <p role="status">Carregando as importações…</p> : null}
        {state.kind === "forbidden" ? <StatePanel tone="forbidden" embedded title="Acesso não permitido" detail="A sua permissão para consultar as importações mudou." /> : null}
        {state.kind === "error" ? <div role="alert"><Alert tone="warning" title="Não foi possível ler o histórico">Tente carregar novamente.</Alert><Button size="sm" variant="secondary" onClick={() => setRevision(revision + 1)}>Tentar de novo</Button></div> : null}
        {state.kind === "ready" ? <>
          {state.page.items.length === 0 ? <p className="rnota">Nenhuma importação nesta página.</p> : <div role="region" aria-label="Histórico de importações de resultados">
            <DenseTable key={state.page.items.map((row) => row.id).join("|")} columns={columns} rows={state.page.items} keyForRow={(row) => row.id} sort={null} onSort={() => undefined} />
          </div>}
          <div className="pat-ab-detail-actions"><Button size="sm" variant="secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>Mais recentes</Button><span>Página {page + 1}</span><Button size="sm" variant="secondary" disabled={!state.page.hasMore} onClick={() => setPage(page + 1)}>Mais antigas</Button></div>
        </> : null}
      </> : null}
    </div>
  );
}
