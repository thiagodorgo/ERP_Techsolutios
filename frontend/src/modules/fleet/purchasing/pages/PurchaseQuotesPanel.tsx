import { Copy, Link2, Link2Off } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { DenseTable, type DenseColumn } from "../../../../components/dense-list";
import { StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, Skeleton } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import type { PurchaseOrderContext } from "../purchase-orders.service";
import { getPurchaseQuote, issueQuoteLink, listPurchaseQuotes, revokeQuoteLink, type PurchaseQuoteRow, type QuoteLinkStatus } from "../purchase-quotes.service";
import { moneyLabel } from "../total";

const STATUS_LABEL: Readonly<Record<string, string>> = { draft: "Rascunho", submitted: "Aguardando aprovação", approved: "Aprovada", rejected: "Recusada", void: "Anulada" };
export const QUOTE_LINK_LABEL: Readonly<Record<QuoteLinkStatus, string>> = { active: "Link ativo", used: "Link já usado", revoked: "Link revogado", expired: "Link vencido" };

function failureMessage(cause: unknown): string {
  if (cause instanceof ApiError && cause.status === 403) return "O seu acesso não permite este ato.";
  if (typeof navigator !== "undefined" && navigator.onLine === false) return "Sem conexão. Ligue a internet e tente novamente.";
  return "Não foi possível concluir. Tente novamente.";
}

/** Cotações de compra: a linha abre o detalhe, onde se envia o link ao fornecedor, vê a situação e revoga. */
export function PurchaseQuotesPanel({ context, canShare }: { readonly context: PurchaseOrderContext; readonly canShare: boolean }) {
  const [items, setItems] = useState<PurchaseQuoteRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const reading = useRef(0);
  const quotes = useMemo(() => items ?? [], [items]);

  // Trocar de organização ou de pessoa descarta a resposta anterior.
  const load = useCallback(async () => {
    const mine = ++reading.current;
    setError(null); setItems(null); setOpenId(null);
    try {
      const rows = await listPurchaseQuotes(context);
      if (mine === reading.current) setItems(rows);
    } catch (cause) {
      if (mine === reading.current) setError(failureMessage(cause));
    }
  }, [context]);
  useEffect(() => { void load(); return () => { reading.current += 1; }; }, [load]);

  const columns: DenseColumn<PurchaseQuoteRow>[] = [
    { key: "title", header: "Cotação", width: "35%", render: (quote) => <strong title={quote.title}>{quote.title}</strong> },
    { key: "supplier", header: "Fornecedor", width: "30%", render: (quote) => quote.supplierName ?? "—" },
    { key: "total", header: "Total", width: "15%", align: "right", render: (quote) => moneyLabel(quote.total) },
    { key: "status", header: "Situação", width: "20%", render: (quote) => <Chip>{STATUS_LABEL[quote.status] ?? "Em andamento"}</Chip> },
  ];

  if (error) return <StatePanel tone="error" title="Não foi possível carregar as cotações" detail={error} actions={<StatePanelAction label="Tentar novamente" onClick={() => void load()} />} />;
  if (!items) return <Skeleton lines={5} />;
  if (!items.length) return <StatePanel tone="empty" title="Nenhuma cotação de compra" detail="As cotações cadastradas aparecem aqui." />;
  return <Card title="Cotações">
    <DenseTable rows={quotes} keyForRow={(quote) => quote.id} columns={columns} sort={null} onSort={() => undefined} onRowClick={(quote) => setOpenId((current) => (current === quote.id ? null : quote.id))} expandedKey={openId} renderDetail={(quote) => <QuoteDetail key={quote.id} context={context} quote={quote} canShare={canShare} />} />
  </Card>;
}

export function QuoteDetail({ context, quote, canShare }: { readonly context: PurchaseOrderContext; readonly quote: PurchaseQuoteRow; readonly canShare: boolean }) {
  const [link, setLink] = useState<PurchaseQuoteRow["shareLink"]>(undefined);
  const [issued, setIssued] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(true);
  // Mesmo predicado do servidor para emitir: compartilhar E ver o custo. Revogar pede só compartilhar.
  const [canIssue, setCanIssue] = useState(false);
  const alive = useRef(true);

  const reread = useCallback(async () => {
    try {
      const detail = await getPurchaseQuote(context, quote.id);
      if (!alive.current) return;
      setLink(detail.shareLink ?? null); setCanIssue(detail.costsVisible === true); setStale(false);
    } catch (cause) {
      if (alive.current) { setStale(true); setError(failureMessage(cause)); }
    }
  }, [context, quote.id]);
  useEffect(() => { alive.current = true; if (canShare) void reread(); return () => { alive.current = false; }; }, [canShare, reread]);

  async function act(run: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError(null); setMessage(null);
    try { await run(); } catch (cause) { if (alive.current) setError(failureMessage(cause)); }
    if (alive.current) { await reread(); setBusy(false); }
  }

  return <div className="pat-ab-detail-content" aria-busy={busy || undefined}>
    {quote.items.map((item) => <div key={item.id} className="pat-ab-detail-field"><span className="pat-ab-detail-label">{item.description}</span><span className="pat-ab-detail-val">{item.quantity} × {moneyLabel(item.unitValue)}</span></div>)}
    {canShare ? <>
      <div className="pat-ab-detail-field"><span className="pat-ab-detail-label">Envio ao fornecedor</span><span className="pat-ab-detail-val">{link === undefined ? "Consultando…" : link === null ? "Nenhum link enviado" : `${QUOTE_LINK_LABEL[link.status]}${link.status === "active" ? `, vale até ${new Date(link.expiresAt).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}` : ""}`}</span></div>
      {error ? <div role="alert"><Alert title="Ação não concluída" tone="danger">{error}</Alert></div> : null}
      {issued ? <div role="status"><Alert title="Link gerado">{`Copie agora: ele só aparece desta vez. ${issued}`}</Alert></div> : null}
      {message ? <div role="status">{message}</div> : null}
      <div className="pat-ab-detail-actions">
        {canIssue ? <Button size="sm" disabled={busy || stale} onClick={() => void act(async () => { const url = await issueQuoteLink(context, quote.id); if (alive.current) setIssued(url); })}><Link2 size={14} aria-hidden /> {link?.status === "active" ? "Gerar novo link" : "Gerar link"}</Button> : null}
        {issued ? <Button size="sm" variant="secondary" onClick={() => void navigator.clipboard.writeText(issued).then(() => setMessage("Link copiado."), () => setError("Não foi possível copiar. Selecione o link e copie."))}><Copy size={14} aria-hidden /> Copiar link</Button> : null}
        {link?.status === "active" ? <Button size="sm" variant="danger" disabled={busy || stale} onClick={() => void act(async () => { await revokeQuoteLink(context, quote.id); if (alive.current) setIssued(null); })}><Link2Off size={14} aria-hidden /> Revogar link</Button> : null}
      </div>
    </> : null}
  </div>;
}
