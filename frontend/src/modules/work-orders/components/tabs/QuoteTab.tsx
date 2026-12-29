import type { CSSProperties } from "react";
import { useCallback, useEffect, useState } from "react";
import { ClipboardCheck, Eye, Pencil, Share2 } from "lucide-react";

import { Chip } from "../../../../components/ui";

import {
  formatMoney,
  formatServiceQuoteDate,
  getServiceQuoteStatusLabel,
  getServiceQuoteStatusTone,
} from "../../../registry/service-quotes/service-quotes.adapter";
import { ServiceQuoteApproveDialog } from "../../../registry/service-quotes/components/ServiceQuoteApproveDialog";
import { ServiceQuoteFormModal } from "../../../registry/service-quotes/components/ServiceQuoteFormModal";
import {
  listServiceQuoteItems,
  listServiceQuotesFromApi,
  shareServiceQuote,
} from "../../../registry/service-quotes/service-quotes.service";
import type {
  ServiceQuoteLineList,
  ServiceQuoteRow,
  ServiceQuotesApiContext,
} from "../../../registry/service-quotes/service-quotes.types";
import { ApiError } from "../../../../services/api/client";

// Ω3F-4c — aba "Orçamento" do Hub da OS (espelho do FinancialTab). Lista os orçamentos DA OS (filtro por
// work_order_id), cada um com número/situação/validade/total (do BACKEND, o front nunca soma) e suas
// linhas. Ações gated: Analisar (draft + service_quotes:approve), Completar dados e Compartilhar
// (service_quotes:update → link). Estados §7: loading/erro/vazio. "Acesso não permitido" fica no shell.
// B-ORCAMENTO-COMPLETO — a decisão (aprovar ou recusar) mora na janela única `ServiceQuoteApproveDialog`; completar os dados,
// na `ServiceQuoteFormModal`. A aba só abre as janelas.

const card: CSSProperties = { background: "var(--surface-panel)", border: "1px solid var(--tela-fio)", borderRadius: 14 };
const th: CSSProperties = { fontSize: 11.5, color: "var(--tela-texto-4)", fontWeight: 700, textAlign: "left", padding: "8px 12px", textTransform: "uppercase", letterSpacing: ".3px" };
const td: CSSProperties = { fontSize: 12.5, color: "var(--text-strong)", padding: "9px 12px", borderTop: "1px solid var(--tela-neutro-fundo)", verticalAlign: "middle" };
const primaryBtn: CSSProperties = { display: "inline-flex", alignItems: "center", gap: 7, padding: "8px 14px", background: "var(--tela-acao)", border: "none", borderRadius: 10, fontSize: 12.5, fontWeight: 700, color: "var(--tela-sobre-cor)", cursor: "pointer", fontFamily: "inherit" };
const ghostBtn: CSSProperties = { ...primaryBtn, background: "var(--surface-panel)", color: "var(--tela-info)", border: "1px solid var(--tela-info-borda)" };

const TONE_STYLE: Record<string, { color: string; background: string }> = {
  info: { color: "var(--tela-info)", background: "var(--tela-info-fundo)" },
  success: { color: "var(--tela-ok-medio)", background: "var(--tela-ok-fundo)" },
  danger: { color: "var(--tela-perigo-marca)", background: "var(--tela-perigo-fundo)" },
  default: { color: "var(--tela-texto-2)", background: "var(--tela-neutro-fundo)" },
};

function messageForError(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    if (err.status === 422) return "Não foi possível concluir: o orçamento pode estar vencido ou sem itens.";
    if (err.status === 409) return "O orçamento já foi aprovado ou não está em situação aprovável.";
    if (err.status === 404) return "Orçamento não encontrado.";
    return err.safeMessage;
  }
  return fallback;
}

export function QuoteTab({
  workOrderId,
  context,
  permissions,
}: {
  workOrderId: string;
  context: ServiceQuotesApiContext;
  permissions: readonly string[];
}) {
  const [quotes, setQuotes] = useState<ServiceQuoteRow[] | null>(null);
  const [itemsByQuote, setItemsByQuote] = useState<Record<string, ServiceQuoteLineList>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [approving, setApproving] = useState<ServiceQuoteRow | null>(null);
  const [completing, setCompleting] = useState<ServiceQuoteRow | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [approvedByQuote, setApprovedByQuote] = useState<Record<string, string>>({});
  const [sharedByQuote, setSharedByQuote] = useState<Record<string, string>>({});

  const canApprove = permissions.includes("service_quotes:approve");
  const canUpdate = permissions.includes("service_quotes:update");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listServiceQuotesFromApi(context, { workOrderId });
      setQuotes(data.items);
      // Carrega as linhas de cada orçamento em paralelo (total agregado do backend).
      const entries = await Promise.all(
        data.items.map(async (quote) => {
          try {
            return [quote.id, await listServiceQuoteItems(context, quote.id)] as const;
          } catch {
            return [quote.id, { items: [], totalAmount: 0, currency: quote.frozenCurrency } as ServiceQuoteLineList] as const;
          }
        }),
      );
      setItemsByQuote(Object.fromEntries(entries));
    } catch {
      setError("Não foi possível carregar os orçamentos desta ordem de serviço.");
    } finally {
      setLoading(false);
    }
  }, [context, workOrderId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Uma janela por vez: decidir ou completar os dados.
  const openQuote = (quote: ServiceQuoteRow, gesture: "decide" | "complete") => {
    setActionError(null);
    setActionNotice(null);
    setApproving(gesture === "decide" ? quote : null);
    setCompleting(gesture === "complete" ? quote : null);
  };

  const closeQuote = (text: string) => {
    setApproving(null);
    setCompleting(null);
    setActionNotice(text);
    void load();
  };

  const share = async (quote: ServiceQuoteRow) => {
    setBusyId(quote.id);
    setActionError(null);
    try {
      const result = await shareServiceQuote(context, quote.id);
      if (result.sharePath) setSharedByQuote((prev) => ({ ...prev, [quote.id]: result.sharePath! }));
      else setActionError("O orçamento não retornou um link de compartilhamento.");
    } catch (err) {
      setActionError(messageForError(err, "Não foi possível compartilhar o orçamento."));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ ...card, padding: 20 }}>
        <div style={{ fontSize: 15, fontWeight: 800 }}>Orçamentos da OS</div>
        <div style={{ fontSize: 12.5, color: "var(--tela-texto-3)", marginTop: 3 }}>Documentos de preço congelado vinculados a esta ordem de serviço.</div>
      </div>

      {error ? (
        <div style={{ ...card, padding: "12px 16px", background: "var(--tela-perigo-fundo)", borderColor: "var(--tela-perigo-borda)", fontSize: 12.5, color: "var(--tela-perigo)" }}>{error}</div>
      ) : null}

      {actionError ? (
        <div style={{ ...card, padding: "12px 16px", background: "var(--tela-perigo-fundo)", borderColor: "var(--tela-perigo-borda)", fontSize: 12.5, color: "var(--tela-perigo)" }}>{actionError}</div>
      ) : null}

      {actionNotice ? (
        <div role="status" style={{ ...card, padding: "12px 16px", background: "var(--tela-info-fundo)", borderColor: "var(--tela-info-borda)", fontSize: 12.5, color: "var(--tela-info-forte)" }}>{actionNotice}</div>
      ) : null}

      {loading ? (
        <div style={{ ...card, padding: 20, fontSize: 13, color: "var(--tela-texto-4)" }}>Carregando orçamentos…</div>
      ) : !quotes || quotes.length === 0 ? (
        <div style={{ ...card, padding: "28px 20px", textAlign: "center", borderStyle: "dashed" }}>
          <div style={{ fontSize: 13.5, fontWeight: 700, color: "var(--tela-texto)" }}>Nenhum orçamento para esta OS</div>
          <div style={{ fontSize: 12.5, color: "var(--tela-texto-4)", marginTop: 4 }}>Crie um orçamento e vincule-o a esta ordem de serviço para vê-lo aqui.</div>
        </div>
      ) : (
        quotes.map((quote) => (
          <QuoteCard
            key={quote.id}
            quote={quote}
            items={itemsByQuote[quote.id] ?? null}
            canApprove={canApprove}
            canUpdate={canUpdate}
            busy={busyId === quote.id}
            approvedWorkOrderId={approvedByQuote[quote.id] ?? quote.createdWorkOrderId ?? null}
            sharePath={sharedByQuote[quote.id] ?? null}
            onOpen={(gesture) => openQuote(quote, gesture)}
            onShare={() => void share(quote)}
          />
        ))
      )}

      {approving ? (
        <ServiceQuoteApproveDialog
          context={context}
          key={approving.id}
          quote={approving}
          canDecide={canApprove}
          canEdit={canUpdate}
          workOrderLabel="Esta ordem de serviço"
          onApproved={(createdWorkOrderId) => {
            if (createdWorkOrderId) setApprovedByQuote((prev) => ({ ...prev, [approving.id]: createdWorkOrderId }));
            closeQuote("Orçamento aprovado. A ordem de serviço foi criada.");
          }}
          onRejected={() => closeQuote("Orçamento recusado.")}
          onComplete={(quote) => openQuote(quote, "complete")}
          onStale={closeQuote}
          onClose={() => setApproving(null)}
        />
      ) : null}

      {completing ? (
        <ServiceQuoteFormModal
          key={completing.id}
          context={context}
          quote={completing}
          workOrders={[{ id: workOrderId, label: "Esta ordem de serviço" }]}
          onClose={() => setCompleting(null)}
          onSaved={(saved) => {
            closeQuote("Dados do orçamento salvos.");
            if (saved && canApprove) openQuote(saved, "decide");
          }}
          onStale={closeQuote}
        />
      ) : null}
    </div>
  );
}

export function QuoteCard({
  quote,
  items,
  canApprove,
  canUpdate,
  busy,
  approvedWorkOrderId,
  sharePath,
  onOpen,
  onShare,
}: {
  quote: ServiceQuoteRow;
  items: ServiceQuoteLineList | null;
  canApprove: boolean;
  canUpdate: boolean;
  busy: boolean;
  approvedWorkOrderId: string | null;
  sharePath: string | null;
  onOpen: (gesture: "decide" | "complete") => void;
  onShare: () => void;
}) {
  const tone = TONE_STYLE[getServiceQuoteStatusTone(quote.status)] ?? TONE_STYLE.default;
  // §11.2 (cognicao J-Ω3F-4C) — sem andaime técnico: quando o backend não traz número, rótulo de negócio
  // neutro (nunca fragmento de UUID cru, nem no hover).
  const title = quote.number ?? "Orçamento sem número";
  const lineItems = items?.items ?? [];
  const draft = quote.status === "draft";
  const incomplete = draft && quote.missingFields.length > 0;
  const [copied, setCopied] = useState(false);

  return (
    <div style={{ ...card, padding: 18 }}>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span style={{ fontSize: 14.5, fontWeight: 800 }}>{title}</span>
            <span style={{ fontSize: 11, fontWeight: 700, padding: "3px 10px", borderRadius: 99, color: tone.color, background: tone.background }}>
              {getServiceQuoteStatusLabel(quote.status)}
            </span>
            {incomplete ? <Chip tone="warning">Faltam dados</Chip> : null}
          </div>
          <div style={{ fontSize: 12, color: "var(--tela-texto-3)", marginTop: 4 }}>
            Validade: {formatServiceQuoteDate(quote.validUntil)}
          </div>
        </div>
        <div style={{ textAlign: "right" }}>
          <div style={{ fontSize: 11, color: "var(--tela-texto-4)", fontWeight: 700, textTransform: "uppercase", letterSpacing: ".3px" }}>Total</div>
          <div style={{ fontSize: 17, fontWeight: 800, fontVariantNumeric: "tabular-nums" }}>{formatMoney(quote.frozenTotal, quote.frozenCurrency)}</div>
        </div>
      </div>

      {lineItems.length > 0 ? (
        <div style={{ marginTop: 14, overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 520 }}>
            <thead>
              <tr>
                <th style={th}>Descrição</th>
                <th style={{ ...th, textAlign: "right" }}>Qtd</th>
                <th style={{ ...th, textAlign: "right" }}>Valor unit.</th>
                <th style={{ ...th, textAlign: "right" }}>Total</th>
              </tr>
            </thead>
            <tbody>
              {lineItems.map((item) => (
                <tr key={item.id}>
                  <td style={td}>
                    <div style={{ fontWeight: 600 }}>{item.description}</div>
                    {item.notes ? <div style={{ fontSize: 11, color: "var(--tela-texto-4)", marginTop: 2 }}>{item.notes}</div> : null}
                  </td>
                  <td style={{ ...td, textAlign: "right" }}>{item.quantity}</td>
                  <td style={{ ...td, textAlign: "right" }}>{formatMoney(item.unitAmount, item.currency)}</td>
                  <td style={{ ...td, textAlign: "right", fontWeight: 700 }}>{formatMoney(item.totalAmount, item.currency)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td style={{ ...td, fontWeight: 800 }} colSpan={3}>Total do orçamento</td>
                <td style={{ ...td, textAlign: "right", fontWeight: 800 }}>{formatMoney(items?.totalAmount ?? 0, items?.currency ?? quote.frozenCurrency)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      ) : (
        <div style={{ marginTop: 12, fontSize: 12, color: "var(--tela-texto-4)" }}>Este orçamento não tem linhas de item.</div>
      )}

      {approvedWorkOrderId ? (
        <div style={{ marginTop: 14, padding: "10px 13px", background: "var(--tela-ok-fundo)", border: "1px solid var(--tela-ok-borda)", borderRadius: 9, fontSize: 12.5, color: "var(--tela-ok-forte)" }}>
          OS gerada a partir deste orçamento: <a href={`/work-orders/${approvedWorkOrderId}`} style={{ color: "var(--tela-ok)", fontWeight: 700 }}>abrir OS</a>
        </div>
      ) : null}

      {sharePath ? (
        <div style={{ marginTop: 12 }}>
          <div style={{ fontSize: 11.5, color: "var(--tela-texto-3)", fontWeight: 600, marginBottom: 4 }}>Link de compartilhamento</div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input readOnly value={sharePath} style={{ flex: 1, minWidth: 220, padding: "8px 10px", border: "1px solid var(--tela-fio-forte)", borderRadius: 8, fontSize: 12.5, fontFamily: "inherit" }} />
            <button
              type="button"
              style={ghostBtn}
              onClick={() => {
                if (typeof navigator !== "undefined" && navigator.clipboard) {
                  void navigator.clipboard.writeText(sharePath);
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 2000);
                }
              }}
            >
              {copied ? "Copiado!" : "Copiar link"}
            </button>
          </div>
        </div>
      ) : null}

      {!draft || canApprove || canUpdate ? (
        <div style={{ display: "flex", gap: 8, marginTop: 14, flexWrap: "wrap" }}>
          {draft && canApprove ? (
            <button type="button" style={primaryBtn} disabled={busy} onClick={() => onOpen("decide")}>
              <ClipboardCheck size={15} aria-hidden /> Analisar
            </button>
          ) : null}
          {incomplete && canUpdate ? (
            <button type="button" style={ghostBtn} disabled={busy} onClick={() => onOpen("complete")}>
              <Pencil size={15} aria-hidden /> Completar dados
            </button>
          ) : null}
          {!draft ? (
            <button type="button" style={ghostBtn} disabled={busy} onClick={() => onOpen("decide")}>
              <Eye size={15} aria-hidden /> Ver
            </button>
          ) : null}
          {canUpdate ? (
            <button type="button" style={ghostBtn} disabled={busy} onClick={onShare}>
              <Share2 size={15} aria-hidden /> Compartilhar
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export default QuoteTab;
