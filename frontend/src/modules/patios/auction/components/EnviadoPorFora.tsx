import { Send } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { Button, Modal } from "../../../../components/ui";

import type { AuctionApiContext } from "../auction.types";
import { getSentOutside, markSentOutside, ReturnActionError, type SentOutside } from "../auction-return.service";

const REFUSALS: Readonly<Record<string, string>> = {
  sent_on_future: "A data do envio não pode ser no futuro.",
  sent_on_invalid: "Informe a data em que o veículo foi enviado.",
  reason_invalid: "Escreva o motivo, com até 500 letras.",
  lot_already_marked_sent: "Este lote já está marcado, com outra data ou outro motivo.",
  lot_already_sent: "Este lote já foi enviado ao leiloeiro pelo sistema.",
  lot_withdrawn: "Este lote foi retirado do leilão.",
  event_cancelled: "Este leilão foi cancelado.",
  lot_not_ready_to_send: "Este veículo não pode ir ao leiloeiro agora. Abra o processo para ver o impedimento.",
};

/** Lote entregue ao leiloeiro fora do sistema. Quem decide se cabe é o servidor; marcar não envia nada. */
export function EnviadoPorFora({ context, eventId, lotId }: { readonly context: AuctionApiContext; readonly eventId: string; readonly lotId: string }) {
  const [state, setState] = useState<SentOutside | null>(null);
  const [open, setOpen] = useState(false);
  const [sentOn, setSentOn] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());

  // Sem leitura (sem acesso ou sem conexão) a ação não aparece.
  const load = useCallback(() => getSentOutside(context, eventId, lotId).catch(() => null), [context, eventId, lotId]);
  useEffect(() => {
    let alive = true;
    void load().then((next) => { if (alive) setState(next); });
    return () => { alive = false; };
  }, [load]);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await markSentOutside(context, eventId, lotId, sentOn, reason.trim());
      setOpen(false);
      setState(await load());
    } catch (failure) {
      const code = failure instanceof ReturnActionError ? failure.reason : null;
      setError((code && REFUSALS[code]) ?? "Não foi possível confirmar a marca. Confira o lote antes de tentar de novo.");
    } finally {
      setBusy(false);
    }
  }

  if (!state || (!state.sentOn && !state.canMark)) return null;
  return (
    <div className="pat-ab-detail-actions">
      {state.sentOn ? (
        <span className="acao-dica">
          Enviado por fora em {state.sentOn.split("-").reverse().join("/")}{state.markedByName ? `, marcado por ${state.markedByName}` : ""}. Motivo: {state.reason}
        </span>
      ) : (
        <Button size="sm" variant="secondary" onClick={() => { setError(null); setOpen(true); }}>
          <Send size={14} aria-hidden /> Marcar como enviado por fora
        </Button>
      )}
      {state.sentOn ? <Link className="pat-btn" to={`/patios/leiloes?retorno=${encodeURIComponent(eventId)}`}>Retorno do leilão</Link> : null}
      {open ? (
        <Modal title="Marcar como enviado por fora" open onClose={() => { if (!busy) setOpen(false); }} size="lg">
          <form
            className="leiloes-form leiloes-envio-janela"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy && sentOn && reason.trim()) void submit();
            }}
          >
            <div className="leiloes-form__cols">
              <label className="leiloes-field" htmlFor="fora-data">
                <span className="leiloes-field__label">Data do envio</span>
                <input id="fora-data" type="date" max={today} value={sentOn} onChange={(event) => setSentOn(event.target.value)} disabled={busy} required />
                <span className="leiloes-field__hint">O sistema não envia nada ao leiloeiro. O lote passa a esperar o resultado.</span>
              </label>
              <label className="leiloes-field" htmlFor="fora-motivo">
                <span className="leiloes-field__label">Motivo</span>
                <textarea id="fora-motivo" rows={4} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} disabled={busy} required />
              </label>
            </div>
            {error ? <p className="leiloes-form__erro" role="alert">{error}</p> : null}
            <div className="leiloes-form__footer">
              <button type="button" className="pat-btn" onClick={() => setOpen(false)} disabled={busy}>Fechar</button>
              <button type="submit" className="pat-btn pat-btn--primary" disabled={busy || !sentOn || !reason.trim()}>{busy ? "Aguarde…" : "Marcar como enviado"}</button>
            </div>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}
