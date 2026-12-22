import { Archive, Ban, RefreshCw } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { Modal } from "../../../../components/ui";
import { archiveFiscalDocument, cancelFiscalDocument, refreshFiscalDocument } from "../fiscal-documents.service";
import {
  CANCEL_REASON_MAX,
  RECIPIENT_LABEL,
  cancelResultMessage,
  cancelUnknownMessage,
  fiscalActionRefusalMessage,
  formatBrl,
  isUnknownActionOutcome,
  newClientActionId,
  refreshInvalidMessage,
  refreshResultMessage,
  refreshUnknownMessage,
} from "../fiscal-documents.labels";
import type { FiscalApiContext, FiscalDocument, FiscalDocumentDetail, FiscalDocumentDetailWithCapabilities } from "../fiscal-documents.types";

// B-NFSE-TELA (F5) — atualizar a situação, cancelar e arquivar uma nota, no detalhe da linha da tela "Documentos fiscais"
// (o mesmo nas 3 aparências). Cada botão só aparece quando a `capability` do SERVIDOR, lida do DETALHE, é verdadeira: a
// tela não testa permissão no cliente e nunca usa as `capabilities` da resposta de uma ação (vêm sempre falsas). Depois
// de TODA ação a tela relê o detalhe e a lista (`host.onChanged`). A frase vem da situação devolvida pelo servidor: nunca
// "cancelada" sem ele dizer; e queda de rede ou 5xx é resultado DESCONHECIDO — relê o servidor antes de afirmar que falhou.

export type FiscalNotice = { readonly tone: "info" | "warning"; readonly text: string };

/** O que a tela-mãe empresta às ações: o contexto da API, a releitura e o aviso da página. */
export type FiscalActionsHost = {
  readonly context: FiscalApiContext;
  /** Relê a lista e o detalhe da nota; devolve o detalhe relido (`null` = a releitura falhou). */
  readonly onChanged: (documentId: string) => Promise<FiscalDocumentDetail | null>;
  readonly onNotice: (notice: FiscalNotice | null) => void;
};

type Outcome = { readonly tone: "info" | "warning"; readonly text: string };

export function FiscalDocumentActions({
  host,
  document,
  detail,
  children,
}: {
  readonly host: FiscalActionsHost;
  readonly document: FiscalDocument;
  readonly detail: FiscalDocumentDetailWithCapabilities;
  /** Ações que não são do servidor fiscal (ex.: abrir a ficha do processo), no mesmo bloco. */
  readonly children?: ReactNode;
}) {
  const showRefresh = detail.capabilities.canRefresh; // FISCAL_ACTION_REFRESH
  const showCancel = detail.capabilities.canCancel; // FISCAL_ACTION_CANCEL
  const showArchive = detail.capabilities.canArchive; // FISCAL_ACTION_ARCHIVE
  const [dialog, setDialog] = useState<"cancel" | "archive" | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const inflight = useRef(false);

  async function refresh() {
    if (inflight.current) return;
    inflight.current = true;
    setRefreshing(true);
    setOutcome(null);
    try {
      const result = await refreshFiscalDocument(host.context, document.id);
      await host.onChanged(document.id);
      setOutcome({ tone: "info", text: refreshResultMessage(detail.status, result.status) });
    } catch (error) {
      // Releia o servidor ANTES de escolher a frase: a nota pode ter mudado por outra pessoa.
      const reread = await host.onChanged(document.id);
      const reason = (error as { reason?: unknown } | null)?.reason;
      if (reason === "refresh_invalid_state") {
        setOutcome({ tone: "info", text: refreshInvalidMessage(reread ? { status: reread.status, archivedAt: reread.archivedAt } : null) });
      } else if (isUnknownActionOutcome(error)) {
        setOutcome({ tone: "warning", text: refreshUnknownMessage(reread ? { status: reread.status } : null) });
      } else {
        setOutcome({ tone: "warning", text: fiscalActionRefusalMessage(error) });
      }
    } finally {
      inflight.current = false;
      setRefreshing(false);
    }
  }

  // As janelas e a frase do resultado ficam montadas MESMO quando a releitura tira todos os botões (ex.: a nota virou
  // "Cancelada"): quem pediu precisa ler o resultado.
  return (
    <>
      <div className="pat-ab-detail-actions">
        {showRefresh ? (
          <button type="button" className="pat-btn" disabled={refreshing} onClick={() => void refresh()}>
            <RefreshCw size={14} aria-hidden="true" />
            {refreshing ? "Consultando…" : "Atualizar situação"}
          </button>
        ) : null}
        {showCancel ? (
          <button type="button" className="pat-btn pat-btn--perigo" onClick={() => setDialog("cancel")}>
            <Ban size={14} aria-hidden="true" />
            Cancelar nota
          </button>
        ) : null}
        {showArchive ? (
          <button type="button" className="pat-btn" onClick={() => setDialog("archive")}>
            <Archive size={14} aria-hidden="true" />
            Arquivar
          </button>
        ) : null}
        {children}
      </div>
      {outcome ? (
        <p role="status" data-acao-resultado="" style={{ fontSize: 12.5, margin: "8px 0 0", color: outcome.tone === "warning" ? "var(--color-status-warning)" : "var(--color-neutral-700)" }}>
          {outcome.text}
        </p>
      ) : null}
      {dialog === "cancel" ? <CancelDialog host={host} document={document} onClose={() => setDialog(null)} /> : null}
      {dialog === "archive" ? <ArchiveDialog host={host} document={document} onClose={() => setDialog(null)} /> : null}
    </>
  );
}

function Fact({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="pat-ab-detail-field">
      <span className="pat-ab-detail-label">{label}</span>
      <span className="pat-ab-detail-val">{children}</span>
    </div>
  );
}

/**
 * Janela de cancelar, em paisagem: a nota (número, valor, quem recebe) de um lado, o motivo do outro. UMA chave por janela
 * aberta: repetir depois de falha de rede reusa a chave E o mesmo motivo (o campo trava no primeiro envio); para mudar o
 * motivo, fecha e abre de novo (chave nova).
 */
function CancelDialog({ host, document, onClose }: { readonly host: FiscalActionsHost; readonly document: FiscalDocument; readonly onClose: () => void }) {
  const clientActionId = useRef(newClientActionId()).current;
  const sentReason = useRef<string | null>(null);
  const inflight = useRef(false);
  const [reason, setReason] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [result, setResult] = useState<{ readonly text: string; readonly tone: "info" | "warning"; readonly final: boolean } | null>(null);

  async function submit() {
    if (inflight.current) return;
    const text = sentReason.current ?? reason.trim();
    if (text.length === 0) {
      setProblem("Informe o motivo do cancelamento.");
      return;
    }
    if (text.length > CANCEL_REASON_MAX) {
      setProblem(`O motivo tem no máximo ${CANCEL_REASON_MAX} caracteres.`);
      return;
    }
    sentReason.current = text;
    inflight.current = true;
    setProblem(null);
    setSubmitted(true);
    setBusy(true);
    try {
      const response = await cancelFiscalDocument(host.context, document.id, { reason: text, clientActionId });
      await host.onChanged(document.id);
      setResult({ text: cancelResultMessage(response.status, response.cancelReason), tone: response.status === "CONFIRMED" ? "warning" : "info", final: true });
    } catch (error) {
      const reread = await host.onChanged(document.id);
      if (isUnknownActionOutcome(error)) {
        const unknown = cancelUnknownMessage(reread ? { status: reread.status, cancelReason: reread.cancelReason } : null);
        setResult({ text: unknown.text, tone: unknown.settled ? "info" : "warning", final: unknown.settled });
      } else {
        setResult({ text: fiscalActionRefusalMessage(error), tone: "warning", final: true });
      }
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  }

  const final = result?.final === true;
  return (
    <Modal title="Cancelar nota fiscal" open onClose={onClose} size="lg">
      <form
        aria-label="Cancelar nota fiscal"
        data-janela="cancelar"
        onSubmit={(event) => {
          event.preventDefault();
          if (!final) void submit();
        }}
        style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1.4fr)", gap: 24, padding: "4px 2px" }}
      >
        <div className="pat-ab-detail-col">
          <Fact label="Número">{document.number ? `nº ${document.number}` : "ainda sem número"}</Fact>
          <Fact label="Valor">{formatBrl(document.totalAmount)}</Fact>
          <Fact label="Quem recebe a nota">{document.recipientRole ? RECIPIENT_LABEL[document.recipientRole] : "—"}</Fact>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <label className="ui-field">
            <span>Motivo do cancelamento</span>
            <textarea
              className="ui-input"
              name="motivo-do-cancelamento"
              rows={4}
              maxLength={CANCEL_REASON_MAX}
              value={reason}
              readOnly={submitted}
              onChange={(event) => setReason(event.currentTarget.value)}
              placeholder="Ex.: valor lançado errado; a nota será emitida de novo."
            />
          </label>
          <span style={{ fontSize: 11.5, color: "var(--color-status-draft)" }}>
            {submitted ? "Para mudar o motivo, feche e abra de novo." : `Obrigatório, até ${CANCEL_REASON_MAX} caracteres. A prefeitura confirma o cancelamento depois.`}
          </span>
          {problem ? (
            <div className="ui-alert ui-alert--danger" role="alert">
              {problem}
            </div>
          ) : null}
          {result ? (
            <div className={result.tone === "warning" ? "pat-banner pat-banner--warning" : "pat-banner pat-banner--info"} role="status" data-cancelamento-resultado="">
              <span>{result.text}</span>
            </div>
          ) : null}
          <div className="pat-ab-detail-actions" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="pat-btn" onClick={onClose}>
              {final ? "Fechar" : "Voltar"}
            </button>
            {final ? null : (
              <button type="submit" className="pat-btn pat-btn--perigo" disabled={busy}>
                {busy ? "Enviando…" : result ? "Tentar de novo" : "Cancelar nota"}
              </button>
            )}
          </div>
        </div>
      </form>
    </Modal>
  );
}

/** Confirmação curta de arquivar (só nota rejeitada). Uma chave por janela aberta. */
function ArchiveDialog({ host, document, onClose }: { readonly host: FiscalActionsHost; readonly document: FiscalDocument; readonly onClose: () => void }) {
  const clientActionId = useRef(newClientActionId()).current;
  const inflight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ readonly text: string; readonly final: boolean } | null>(null);

  async function submit() {
    if (inflight.current) return;
    inflight.current = true;
    setBusy(true);
    setResult(null);
    const done = () => {
      host.onNotice({ tone: "info", text: "Nota arquivada. Ela sai da lista; o histórico continua guardado." });
      onClose();
    };
    try {
      await archiveFiscalDocument(host.context, document.id, { clientActionId });
      await host.onChanged(document.id);
      done();
    } catch (error) {
      const reread = await host.onChanged(document.id);
      if (isUnknownActionOutcome(error)) {
        if (reread?.archivedAt) {
          done();
        } else {
          setResult({ text: "Não foi possível confirmar se a nota foi arquivada. Ela continua na lista; tente de novo.", final: false });
        }
      } else {
        setResult({ text: fiscalActionRefusalMessage(error), final: true });
      }
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  }

  const final = result?.final === true;
  return (
    <Modal title="Arquivar nota" open onClose={onClose}>
      <div data-janela="arquivar" style={{ display: "flex", flexDirection: "column", gap: 12, padding: "4px 0" }}>
        <p style={{ fontSize: 13, margin: 0 }}>
          {`Nota ${document.number ? `nº ${document.number}` : "rejeitada"} · ${formatBrl(document.totalAmount)}. A nota sai da lista. O histórico continua guardado.`}
        </p>
        {result ? (
          <div className="pat-banner pat-banner--warning" role="status">
            <span>{result.text}</span>
          </div>
        ) : null}
        <div className="pat-ab-detail-actions" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="pat-btn" onClick={onClose}>
            {final ? "Fechar" : "Voltar"}
          </button>
          {final ? null : (
            <button type="button" className="pat-btn pat-btn--primary" disabled={busy} onClick={() => void submit()}>
              {busy ? "Arquivando…" : result ? "Tentar de novo" : "Arquivar"}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
