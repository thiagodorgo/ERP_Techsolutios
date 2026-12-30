import { Copy, FilePlus2, Link2, Link2Off } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { DenseTable, type DenseColumn } from "../../../../components/dense-list";
import { PageHeader, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, Input, Modal, Skeleton } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import type { PurchaseOrderContext } from "../purchase-orders.service";
import { decidePurchaseQuote, getPurchaseQuote, issueQuoteLink, listPurchaseQuotes, revokeQuoteLink, savePurchaseQuote, setPurchaseQuoteStatus, type PurchaseQuoteRow, type QuoteLinkStatus } from "../purchase-quotes.service";
import { moneyLabel } from "../total";
import { PurchaseDraftModal } from "./PurchaseDraftModal";

const STATUS_LABEL: Readonly<Record<string, string>> = { draft: "Rascunho", submitted: "Aguardando aprovação", approved: "Aprovada", rejected: "Recusada", void: "Anulada" };
export const QUOTE_LINK_LABEL: Readonly<Record<QuoteLinkStatus, string>> = { active: "Link ativo", used: "Link já usado", revoked: "Link revogado", expired: "Link vencido" };

function failureMessage(cause: unknown): string {
  if (cause instanceof ApiError && cause.status === 403) return "O seu acesso não permite este ato.";
  if (typeof navigator !== "undefined" && navigator.onLine === false) return "Sem conexão. Ligue a internet e tente novamente.";
  return "Não foi possível concluir. Tente novamente.";
}

/** Cotações de compra: a linha abre o detalhe, onde se envia o link ao fornecedor, vê a situação e revoga. */
export function PurchaseQuotesPanel({ context, canShare, permissions = [], navigation }: {
  readonly context: PurchaseOrderContext;
  readonly canShare: boolean;
  readonly navigation?: ReactNode;
  readonly permissions?: readonly string[];
}) {
  const [items, setItems] = useState<PurchaseQuoteRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ current: PurchaseQuoteRow | null } | null>(null);
  const [compareIds, setCompareIds] = useState<readonly string[]>([]);
  const reading = useRef(0);
  const quotes = useMemo(() => items ?? [], [items]);
  const compared = quotes.filter((quote) => compareIds.includes(quote.id));
  const canDraft = permissions.includes("purchase_quotes:create");
  const canApprove = permissions.includes("purchase_quotes:approve");
  const canCreate = canDraft && permissions.includes("suppliers:read");

  // Trocar de organização ou de pessoa descarta a resposta anterior.
  const load = useCallback(async (keepOpen = false) => {
    const mine = ++reading.current;
    setError(null); setItems(null);
    if (!keepOpen) { setOpenId(null); setCompareIds([]); }
    try {
      const rows = await listPurchaseQuotes(context);
      if (mine === reading.current) setItems(rows);
    } catch (cause) {
      if (mine === reading.current) setError(failureMessage(cause));
    }
  }, [context]);
  useEffect(() => { void load(); return () => { reading.current += 1; }; }, [load]);

  function toggleComparison(id: string) {
    setCompareIds((previous) => previous.includes(id) ? previous.filter((value) => value !== id) : [...previous, id]);
  }

  const columns: DenseColumn<PurchaseQuoteRow>[] = [
    { key: "title", header: "Cotação", width: "35%", render: (quote) => <strong title={quote.title}>{quote.title}</strong> },
    { key: "supplier", header: "Fornecedor", width: "30%", render: (quote) => quote.supplierName ?? "—" },
    { key: "total", header: "Total", width: "15%", align: "right", render: (quote) => moneyLabel(quote.total) },
    { key: "status", header: "Situação", width: "20%", render: (quote) => <Chip>{STATUS_LABEL[quote.status] ?? "Em andamento"}</Chip> },
  ];

  const create = canCreate ? <Button onClick={() => setDraft({ current: null })}><FilePlus2 size={16} aria-hidden /> Nova cotação</Button> : undefined;
  let content;
  if (error) content = <StatePanel tone="error" title="Não foi possível carregar as cotações" detail={error} actions={<StatePanelAction label="Tentar novamente" onClick={() => void load()} />} />;
  else if (!items) content = <Skeleton lines={5} />;
  else if (!items.length) content = <StatePanel tone="empty" title="Nenhuma cotação de compra" detail="As cotações cadastradas aparecem aqui." />;
  else content = <DenseTable rows={quotes} keyForRow={(quote) => quote.id} columns={columns} sort={null} onSort={() => undefined}
    onRowClick={(quote) => setOpenId((current) => current === quote.id ? null : quote.id)} expandedKey={openId}
    renderDetail={(quote) => <QuoteDetail key={quote.id} context={context} quote={quote} canShare={canShare} canDraft={canDraft} canApprove={canApprove}
      onEdit={(detail) => setDraft({ current: detail })} onChanged={() => void load(true)}
      onCompare={() => toggleComparison(quote.id)} compared={compareIds.includes(quote.id)} />} />;
  return <>
    <PageHeader kicker="FROTA" title="Cotações de compra" actions={create} />
    {navigation}
    <Card title="Cotações">{content}</Card>
    {compared.length > 0 ? <QuoteComparison quotes={compared} onToggle={toggleComparison} /> : null}
    {draft ? <PurchaseDraftModal key={draft.current?.id ?? "novo"} current={draft.current} kind="quote" context={context} permissions={permissions}
      onClose={() => setDraft(null)} onSave={async (payload) => {
        const saved = await savePurchaseQuote(context, payload, draft.current?.id);
        setDraft(null);
        setOpenId(saved.id);
        void load(true);
      }} /> : null}
  </>;
}

function QuoteComparison({ quotes, onToggle }: { readonly quotes: readonly PurchaseQuoteRow[]; readonly onToggle: (id: string) => void }) {
  const itemKey = (item: PurchaseQuoteRow["items"][number]) => JSON.stringify([item.partNumber ?? null, item.description]);
  const lines = new Map(quotes.flatMap((quote) => quote.items.map((item) => [itemKey(item), item] as const)));
  return <Card title="Comparar cotações">
    <div className="pat-ab-detail-actions">{quotes.map((quote) => <Button key={quote.id} variant="secondary" size="sm" onClick={() => onToggle(quote.id)}>Tirar {quote.title}</Button>)}</div>
    {quotes.length < 2 ? <p>Escolha mais uma cotação na lista.</p> : <div style={{ overflowX: "auto" }}>
      <table className="pat-ab-table">
        <thead><tr><th scope="col">Item</th>{quotes.map((quote) => <th scope="col" key={quote.id}>{quote.supplierName ?? quote.title}</th>)}</tr></thead>
        <tbody>{[...lines].map(([key, item]) => <tr key={key}>
          <th scope="row">{item.description}{item.partNumber ? ` (${item.partNumber})` : ""}</th>
          {quotes.map((quote) => <td key={quote.id}>
            {quote.items.some((line) => itemKey(line) === key)
              ? quote.items.filter((line) => itemKey(line) === key).map((line) => <div key={line.id}>{line.quantity} × {moneyLabel(line.unitValue)}</div>) : "—"}
          </td>)}
        </tr>)}</tbody>
        <tfoot><tr><th scope="row">Total da cotação</th>{quotes.map((quote) => <td key={quote.id}>{moneyLabel(quote.total)}</td>)}</tr></tfoot>
      </table>
    </div>}
  </Card>;
}

export function QuoteDetail({ context, quote, canShare, canDraft = false, canApprove = false, onEdit, onChanged, onCompare, compared = false }: {
  readonly context: PurchaseOrderContext;
  readonly quote: PurchaseQuoteRow;
  readonly canShare: boolean;
  readonly canDraft?: boolean;
  readonly canApprove?: boolean;
  readonly onEdit?: (detail: PurchaseQuoteRow) => void;
  readonly onChanged?: () => void;
  readonly onCompare?: () => void;
  readonly compared?: boolean;
}) {
  const [link, setLink] = useState<PurchaseQuoteRow["shareLink"]>(undefined);
  const [issued, setIssued] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(true);
  // Mesmo predicado do servidor para emitir: compartilhar E ver o custo. Revogar pede só compartilhar.
  const [canIssue, setCanIssue] = useState(false);
  const [details, setDetails] = useState<PurchaseQuoteRow | null>(null);
  const [rejectReason, setRejectReason] = useState<string | null>(null);
  const [voidOpen, setVoidOpen] = useState(false);
  const canVoid = canDraft && details !== null && ["draft", "approved", "rejected"].includes(details.status);
  const alive = useRef(true);

  const reread = useCallback(async () => {
    try {
      const detail = await getPurchaseQuote(context, quote.id);
      if (!alive.current) return;
      setDetails(detail);
      setLink(detail.shareLink ?? null); setCanIssue(detail.costsVisible === true); setStale(false);
    } catch (cause) {
      if (alive.current) { setStale(true); setError(failureMessage(cause)); }
    }
  }, [context, quote.id]);
  useEffect(() => { alive.current = true; if (canShare || canDraft || canApprove) void reread(); return () => { alive.current = false; }; }, [canShare, canDraft, canApprove, reread]);

  async function act(run: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError(null); setMessage(null);
    try { await run(); } catch (cause) { if (alive.current) setError(failureMessage(cause)); }
    if (alive.current) { await reread(); setBusy(false); }
  }

  function decide(decision: "approve" | "reject") {
    if (decision === "reject" && !rejectReason?.trim()) return;
    void act(async () => {
      await decidePurchaseQuote(context, quote.id, decision, decision === "reject" ? rejectReason?.trim() : undefined);
      if (alive.current) onChanged?.();
    });
  }

  return <div className="pat-ab-detail-content" aria-busy={busy || undefined}>
    {(details ?? quote).items.map((item) => <div key={item.id} className="pat-ab-detail-field"><span className="pat-ab-detail-label">{item.description}</span><span className="pat-ab-detail-val">{item.quantity} × {moneyLabel(item.unitValue)}</span></div>)}
    {error ? <div role="alert"><Alert title="Ação não concluída" tone="danger">{error}</Alert></div> : null}
    <div className="pat-ab-detail-actions">
      {onCompare ? <Button size="sm" variant="secondary" aria-pressed={compared} onClick={onCompare}>{compared ? "Tirar da comparação" : "Comparar"}</Button> : null}
      {canDraft && details?.status === "draft" ? <>
        <Button size="sm" variant="secondary" disabled={busy || stale} onClick={() => onEdit?.(details)}>Editar</Button>
        <Button size="sm" disabled={busy || stale} onClick={() => void act(async () => {
          await setPurchaseQuoteStatus(context, quote.id, "submitted");
          if (alive.current) onChanged?.();
        })}>Enviar para aprovação</Button>
      </> : null}
      {canVoid ? <Button size="sm" variant="secondary" disabled={busy || stale} onClick={() => setVoidOpen(true)}>Anular cotação</Button> : null}
      {canApprove && details?.canDecide === true ? <>
        <Button size="sm" disabled={busy || stale || rejectReason !== null} onClick={() => decide("approve")}>Aprovar</Button>
        <Button size="sm" variant="danger" disabled={busy || stale || rejectReason !== null} onClick={() => setRejectReason("")}>Rejeitar</Button>
        {rejectReason !== null ? <>
          <Input label="Motivo da recusa" value={rejectReason} disabled={busy} onChange={(event) => setRejectReason(event.target.value)} />
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setRejectReason(null)}>Cancelar</Button>
          <Button size="sm" variant="danger" disabled={busy || stale || !rejectReason.trim()} onClick={() => decide("reject")}>Confirmar recusa</Button>
        </> : null}
      </> : null}
    </div>
    {canShare ? <>
      <div className="pat-ab-detail-field"><span className="pat-ab-detail-label">Envio ao fornecedor</span><span className="pat-ab-detail-val">{link === undefined ? "Consultando…" : link === null ? "Nenhum link enviado" : `${QUOTE_LINK_LABEL[link.status]}${link.status === "active" ? `, vale até ${new Date(link.expiresAt).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}` : ""}`}</span></div>
      {issued ? <div role="status"><Alert title="Link gerado">{`Copie agora: ele só aparece desta vez. ${issued}`}</Alert></div> : null}
      {message ? <div role="status">{message}</div> : null}
      <div className="pat-ab-detail-actions">
        {canIssue ? <Button size="sm" disabled={busy || stale} onClick={() => void act(async () => { const url = await issueQuoteLink(context, quote.id); if (alive.current) setIssued(url); })}><Link2 size={14} aria-hidden /> {link?.status === "active" ? "Gerar novo link" : "Gerar link"}</Button> : null}
        {issued ? <Button size="sm" variant="secondary" onClick={() => void navigator.clipboard.writeText(issued).then(() => setMessage("Link copiado."), () => setError("Não foi possível copiar. Selecione o link e copie."))}><Copy size={14} aria-hidden /> Copiar link</Button> : null}
        {link?.status === "active" ? <Button size="sm" variant="danger" disabled={busy || stale} onClick={() => void act(async () => { await revokeQuoteLink(context, quote.id); if (alive.current) setIssued(null); })}><Link2Off size={14} aria-hidden /> Revogar link</Button> : null}
      </div>
    </> : null}
    {voidOpen && canVoid ? (
      <Modal title="Anular cotação" open size="lg" onClose={() => { if (!busy) setVoidOpen(false); }}>
        <p>Anular a cotação «{quote.title}»?</p>
        {error ? <div role="alert"><Alert title="Anulação não registrada" tone="danger">{error}</Alert></div> : null}
        <div className="pat-ab-detail-actions">
          <Button variant="secondary" disabled={busy} onClick={() => setVoidOpen(false)}>Voltar</Button>
          <Button variant="danger" disabled={busy || stale} onClick={() => void act(async () => {
            await setPurchaseQuoteStatus(context, quote.id, "void");
            if (alive.current) { setVoidOpen(false); setIssued(null); onChanged?.(); }
          })}>Confirmar anulação</Button>
        </div>
      </Modal>
    ) : null}
  </div>;
}
