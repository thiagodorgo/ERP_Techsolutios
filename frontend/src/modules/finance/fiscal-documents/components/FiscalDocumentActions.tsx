import { Archive, Ban, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { Modal } from "../../../../components/ui";
import { archiveFiscalDocument, cancelFiscalDocument, refreshFiscalDocument } from "../fiscal-documents.service";
import {
  CANCEL_REASON_MAX,
  RECIPIENT_LABEL,
  aboutList,
  archiveUnknownMessage,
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
// "cancelada" sem ele dizer; e queda de rede ou 5xx é resultado DESCONHECIDO — relê o servidor antes de afirmar que falhou e,
// se a releitura também cair, diz que não deu para confirmar e oferece "Conferir de novo". As janelas são da PÁGINA, não da
// linha: a nota pode sair da lista com a ação (filtro ligado, arquivada), e quem pediu precisa ler o resultado.

export type FiscalNotice = { readonly tone: "info" | "warning"; readonly text: string };

/** O que a releitura trouxe: o detalhe (`null` = caiu), se a lista veio, e se a nota ainda está na lista mostrada. */
export type FiscalReread = { readonly detail: FiscalDocumentDetail | null; readonly listRead: boolean; readonly listed: boolean };

/** A janela aberta na página: cancelar ou arquivar UMA nota. */
export type FiscalActionDialogState = { readonly kind: "cancel" | "archive"; readonly document: FiscalDocument };

/** O que a tela-mãe empresta às ações: o contexto da API, a releitura, o aviso e a janela da página. */
export type FiscalActionsHost = {
  readonly context: FiscalApiContext;
  /** Relê a lista e o detalhe da nota. */
  readonly onChanged: (documentId: string) => Promise<FiscalReread>;
  readonly onNotice: (notice: FiscalNotice | null) => void;
  readonly onDialog: (dialog: FiscalActionDialogState | null) => void;
};

type Outcome = { readonly tone: "info" | "warning"; readonly text: string; readonly unconfirmed?: boolean };

/** Quem pediu já fechou a janela? O resultado que chega depois vai para o aviso da página, em vez de sumir. */
function useClosed(): { readonly current: boolean } {
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);
  return closed;
}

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
  const [refreshing, setRefreshing] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const inflight = useRef(false);

  // Com um filtro ligado, a consulta pode tirar a nota da lista e a linha fecha: a frase vai para o aviso da página.
  function say(next: Outcome, reread: FiscalReread) {
    if (reread.listed) setOutcome(next);
    else host.onNotice({ tone: next.tone, text: next.text });
  }

  /** Resultado desconhecido: só relê o servidor. */
  async function recheck() {
    if (inflight.current) return;
    inflight.current = true;
    setRefreshing(true);
    try {
      const reread = await host.onChanged(document.id);
      say({ tone: reread.detail ? "info" : "warning", text: refreshUnknownMessage(reread.detail), unconfirmed: reread.detail === null }, reread);
    } finally {
      inflight.current = false;
      setRefreshing(false);
    }
  }

  async function refresh() {
    if (inflight.current) return;
    inflight.current = true;
    setRefreshing(true);
    setOutcome(null);
    try {
      const result = await refreshFiscalDocument(host.context, document.id);
      const reread = await host.onChanged(document.id);
      say({ tone: "info", text: refreshResultMessage(detail.status, result.status) }, reread);
    } catch (error) {
      // Releia o servidor ANTES de escolher a frase: a nota pode ter mudado por outra pessoa.
      const reread = await host.onChanged(document.id);
      const reason = (error as { reason?: unknown } | null)?.reason;
      if (reason === "refresh_invalid_state") {
        say({ tone: "info", text: aboutList(refreshInvalidMessage(reread.detail), reread.listRead) }, reread);
      } else if (isUnknownActionOutcome(error)) {
        say({ tone: "warning", text: refreshUnknownMessage(reread.detail), unconfirmed: reread.detail === null }, reread);
      } else {
        say({ tone: "warning", text: aboutList(fiscalActionRefusalMessage(error), reread.listRead) }, reread);
      }
    } finally {
      inflight.current = false;
      setRefreshing(false);
    }
  }

  // A frase do resultado fica MESMO quando a releitura tira todos os botões (ex.: a nota virou "Cancelada").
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
          <button type="button" className="pat-btn pat-btn--perigo" onClick={() => host.onDialog({ kind: "cancel", document })}>
            <Ban size={14} aria-hidden="true" />
            Cancelar nota
          </button>
        ) : null}
        {showArchive ? (
          <button type="button" className="pat-btn" onClick={() => host.onDialog({ kind: "archive", document })}>
            <Archive size={14} aria-hidden="true" />
            Arquivar
          </button>
        ) : null}
        {children}
      </div>
      {outcome ? (
        <p role="status" data-acao-resultado="" style={{ fontSize: 12.5, margin: "8px 0 0", color: outcome.tone === "warning" ? "var(--color-status-warning)" : "var(--color-neutral-700)" }}>
          {outcome.text}{" "}
          {outcome.unconfirmed ? (
            <button type="button" className="pat-link" disabled={refreshing} onClick={() => void recheck()}>
              Conferir de novo
            </button>
          ) : null}
        </p>
      ) : null}
    </>
  );
}

/** A janela de cancelar ou de arquivar, montada pela PÁGINA: não some quando a nota sai da lista. */
export function FiscalActionDialog({ host, dialog }: { readonly host: FiscalActionsHost; readonly dialog: FiscalActionDialogState }) {
  const onClose = () => host.onDialog(null);
  return dialog.kind === "cancel" ? <CancelDialog host={host} document={dialog.document} onClose={onClose} /> : <ArchiveDialog host={host} document={dialog.document} onClose={onClose} />;
}

type ActionResult = FiscalNotice & { readonly final: boolean };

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
  const [result, setResult] = useState<ActionResult | null>(null);
  const closed = useClosed();
  const report = (next: ActionResult) => (closed.current ? host.onNotice({ tone: next.tone, text: next.text }) : setResult(next));

  function reportUnknown(reread: FiscalReread) {
    const unknown = cancelUnknownMessage(reread.detail);
    report({ text: unknown.text, tone: unknown.settled ? "info" : "warning", final: unknown.settled });
  }

  /** "Conferir de novo": só relê o servidor. */
  async function recheck() {
    if (inflight.current) return;
    inflight.current = true;
    setBusy(true);
    try {
      reportUnknown(await host.onChanged(document.id));
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  }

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
      report({ text: cancelResultMessage(response.status, response.cancelReason), tone: response.status === "CONFIRMED" ? "warning" : "info", final: true });
    } catch (error) {
      const reread = await host.onChanged(document.id);
      if (isUnknownActionOutcome(error)) reportUnknown(reread);
      else report({ text: aboutList(fiscalActionRefusalMessage(error), reread.listRead), tone: "warning", final: true });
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
        style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr)) minmax(0, 2fr)", gap: "var(--space-24)", padding: "var(--space-4) var(--space-2)" }}
      >
        <div className="pat-ab-detail-col">
          <Fact label="Número">{document.number ? `nº ${document.number}` : "ainda sem número"}</Fact>
          <Fact label="Valor">{formatBrl(document.totalAmount)}</Fact>
        </div>
        <div className="pat-ab-detail-col">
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
        </div>
        <div className="pat-ab-detail-actions" style={{ gridColumn: "1 / -1", justifyContent: "flex-end" }}>
          <button type="button" className="pat-btn" onClick={onClose}>
            {final ? "Fechar" : "Voltar"}
          </button>
          {result && !final ? (
            <button type="button" className="pat-btn" disabled={busy} onClick={() => void recheck()}>
              Conferir de novo
            </button>
          ) : null}
          {final ? null : (
            <button type="submit" className="pat-btn pat-btn--perigo" disabled={busy}>
              {busy ? "Enviando…" : result ? "Tentar de novo" : "Cancelar nota"}
            </button>
          )}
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
  const [result, setResult] = useState<ActionResult | null>(null);
  const closed = useClosed();
  const report = (next: ActionResult) => (closed.current ? host.onNotice({ tone: next.tone, text: next.text }) : setResult(next));

  function done() {
    host.onNotice({ tone: "info", text: "Nota arquivada. Ela sai da lista; o histórico continua guardado." });
    if (!closed.current) onClose();
  }

  function reportUnknown(reread: FiscalReread) {
    if (reread.detail?.archivedAt) done();
    else report({ text: archiveUnknownMessage(reread.detail), tone: "warning", final: false });
  }

  /** "Conferir de novo": só relê o servidor. */
  async function recheck() {
    if (inflight.current) return;
    inflight.current = true;
    setBusy(true);
    try {
      reportUnknown(await host.onChanged(document.id));
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  }

  async function submit() {
    if (inflight.current) return;
    inflight.current = true;
    setBusy(true);
    setResult(null);
    try {
      await archiveFiscalDocument(host.context, document.id, { clientActionId });
      await host.onChanged(document.id);
      done();
    } catch (error) {
      const reread = await host.onChanged(document.id);
      if (isUnknownActionOutcome(error)) reportUnknown(reread);
      else report({ text: aboutList(fiscalActionRefusalMessage(error), reread.listRead), tone: "warning", final: true });
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  }

  const final = result?.final === true;
  return (
    <Modal title="Arquivar nota" open onClose={onClose} size="lg">
      <div data-janela="arquivar" style={{ display: "flex", flexDirection: "column", gap: 12, padding: "4px 0" }}>
        <div className="pat-ab-detail-grid" style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
          <Fact label="Nota">{document.number ? `nº ${document.number}` : "Rejeitada"}</Fact>
          <Fact label="Valor">{formatBrl(document.totalAmount)}</Fact>
          <p style={{ fontSize: "var(--text-xs)", margin: 0 }}>A nota sai da lista. O histórico continua guardado.</p>
        </div>
        {result ? (
          <div className="pat-banner pat-banner--warning" role="status">
            <span>{result.text}</span>
          </div>
        ) : null}
        <div className="pat-ab-detail-actions" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="pat-btn" onClick={onClose}>
            {final ? "Fechar" : "Voltar"}
          </button>
          {result && !final ? (
            <button type="button" className="pat-btn" disabled={busy} onClick={() => void recheck()}>
              Conferir de novo
            </button>
          ) : null}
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
