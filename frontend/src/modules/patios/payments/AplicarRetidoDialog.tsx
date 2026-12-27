import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";

import { Button, Skeleton } from "../../../components/ui";
import { ApiError } from "../../../services/api/client";
import { Aviso, CaixaJanela, Fato } from "../cash/components/CaixaJanela";
import { formatMoney, formatRefDate } from "../charges/charges.adapter";
import { newEntryClientActionId } from "../charges/useEntryComposition";
import { settlementRefusalMessage } from "../release/release.adapter";
import { getSettlementPreview, ReleaseActionError } from "../release/release.service";
import type { SettlementPreview } from "../release/release.types";
import { withDeadline } from "../release/useSettlement";
import { applyHeldRefusalMessage, centsOf } from "./held-payments.adapter";
import { applyHeldPayment, readHeldBalance } from "./held-payments.service";
import type { AppliedHeld, HeldPayment, HeldPaymentsApiContext, PendingHeldApply } from "./held-payments.types";
import { impoundPaymentHeldReasonLabel } from "./impound-payments.adapter";
import { formatCents } from "./impound-payments.format";
import { readPendingHeld, writePendingHeld } from "./useHeldPayments";

// B-LEG-M03-06b (tela) — aplicar no processo o valor retido de um pagamento pela internet. Regras deste arquivo:
//   • o débito vem da prévia do servidor e o retido vem da lista; nenhum valor é calculado aqui, só comparado;
//   • um pedido por vez; sem decisão do servidor, a tela não diz que aplicou nem que falhou. O pedido fica preso, guardado
//     nesta aba, e só se repete IGUAL (mesma chave, mesma observação), inclusive depois de recarregar a página;
//   • o que foi quitado e o que sobrou, no fim, são lidos do servidor.
const NOTE_MAX = 1000;
const effects: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))", gap: "var(--space-4) var(--space-24)", margin: 0, paddingLeft: "var(--space-20)", fontSize: "var(--text-sm)", color: "var(--text-primary)" };

type Notice = { readonly tone: "info" | "warning" | "danger"; readonly title: string; readonly text: string };
type Phase = "loading" | "load_error" | "form" | "sending" | "unknown" | "done";
const UNCONFIRMED: Notice = {
  tone: "warning",
  title: "Ainda sem confirmação",
  text: "A resposta do servidor não chegou, e não dá para saber se o valor foi aplicado. Envie de novo: o mesmo pedido nunca quita duas vezes.",
};

/** Por que não dá para aplicar, visto na prévia. `null` = pode enviar. */
export function heldApplyBlock(heldCents: number, preview: SettlementPreview): Notice | null {
  const due = centsOf(preview.amount);
  if (preview.kind !== "payment") return { tone: "info", title: "Nada em aberto", text: "Este veículo não tem débito em aberto para quitar. O valor continua retido." };
  if (preview.currency !== "BRL" || due === null) return { tone: "warning", title: "Não dá para aplicar", text: "O débito deste veículo está em outra moeda." };
  if (heldCents < due) return { tone: "warning", title: "O valor retido não cobre o débito", text: "Só é possível aplicar quando o valor retido paga tudo o que está em aberto. Nada foi mudado." }; // HELD_COVERS_DUE
  return null;
}

export function AplicarRetidoDialog({ payment, context, storageKey, onChanged, onClose }: {
  readonly payment: HeldPayment;
  readonly context: HeldPaymentsApiContext;
  readonly storageKey: string;
  /** O servidor respondeu, ou pode ter gravado: quem abriu relê a lista. */
  readonly onChanged: () => void;
  readonly onClose: () => void;
}) {
  const [resumed] = useState(() => readPendingHeld(storageKey));
  const [clientActionId] = useState(() => resumed?.body.client_action_id ?? newEntryClientActionId());
  const [note, setNote] = useState(resumed?.body.note ?? "");
  const [phase, setPhase] = useState<Phase>(resumed ? "unknown" : "loading");
  const [preview, setPreview] = useState<SettlementPreview | null>(null);
  const [notice, setNotice] = useState<Notice | null>(resumed ? UNCONFIRMED : null);
  const [applied, setApplied] = useState<AppliedHeld | null>(null);
  /** Saldo que continua retido: `undefined` = lendo, `null` = não deu para ler. */
  const [left, setLeft] = useState<number | null | undefined>(undefined);
  const sent = useRef<PendingHeldApply | null>(resumed);
  /** Algum envio ficou sem resposta: recusa de acesso depois disso não prova que o primeiro não entrou. */
  const lost = useRef(resumed !== null);
  const inFlight = useRef(false);
  const alive = useRef(false);

  const loadPreview = useCallback(async () => {
    setPhase("loading");
    try {
      const next = await withDeadline(getSettlementPreview(context, payment.processId));
      if (!alive.current) return;
      setPreview(next);
      setPhase("form");
    } catch (error) {
      if (!alive.current) return;
      const known = error instanceof ReleaseActionError ? settlementRefusalMessage(error.reason, error.status) : null;
      setPreview(null);
      setPhase("load_error");
      setNotice((current) => current ?? { tone: "danger", title: "Não foi possível ler o débito", text: known ?? "Verifique a conexão e tente de novo. Nada foi mudado." });
    }
  }, [context, payment.processId]);

  const started = useRef(false);
  useEffect(() => {
    alive.current = true;
    if (!started.current && !resumed) void loadPreview();
    started.current = true;
    return () => {
      alive.current = false;
    };
  }, [loadPreview, resumed]);

  const block = preview ? heldApplyBlock(payment.heldCents, preview) : null;
  const sending = phase === "sending";
  const due = phase === "unknown" || (sending && lost.current) ? sent.current?.due : preview ? formatMoney(preview.amount, preview.currency) : undefined;

  async function send(): Promise<void> {
    if (inFlight.current) return; // ONE_SEND
    if (!sent.current) {
      if (phase !== "form" || !preview || block) return;
      if (!clientActionId) return setNotice({ tone: "danger", title: "Não foi possível enviar", text: "Este navegador não conseguiu identificar o envio. Atualize a página e tente de novo." });
      const text = note.trim();
      sent.current = { body: { client_action_id: clientActionId, ...(text ? { note: text } : {}) }, due: formatMoney(preview.amount, preview.currency) };
    }
    inFlight.current = true;
    writePendingHeld(storageKey, sent.current); // SAME_BODY
    setPhase("sending");
    setNotice(null);
    try {
      const receipt = await withDeadline(applyHeldPayment(context, payment.processId, payment.id, sent.current.body));
      writePendingHeld(storageKey, null);
      if (alive.current) finish(receipt);
    } catch (error) {
      refuse(error);
    } finally {
      inFlight.current = false;
    }
  }

  function finish(receipt: AppliedHeld): void {
    setApplied(receipt);
    setPhase("done");
    onChanged();
    withDeadline(readHeldBalance(context, payment.processId, payment.id)).then(
      (cents) => alive.current && setLeft(cents),
      () => alive.current && setLeft(null),
    );
  }

  function refuse(error: unknown): void {
    // 503 com este motivo é recusa: o servidor nem começou. Os outros 5xx, o prazo e a rede não dizem se gravou.
    const decided = error instanceof ApiError && ((error.status >= 400 && error.status < 500 && error.status !== 408) || error.reason === "settlement_unavailable");
    if (!decided || (lost.current && [401, 403, 404, 429].includes(error.status))) {
      lost.current = true;
      if (!alive.current) return;
      setPhase("unknown");
      setNotice(UNCONFIRMED);
      return;
    }
    lost.current = false;
    sent.current = null;
    writePendingHeld(storageKey, null);
    if (!alive.current) return;
    setNotice({ tone: "danger", title: "O valor não foi aplicado", text: applyHeldRefusalMessage(error.reason, error.status) });
    onChanged();
    void loadPreview(); // o débito pode ter mudado: a janela volta com o valor de agora
  }

  function leave(): void {
    if (phase === "unknown") onChanged();
    onClose();
  }

  const subtitle = `${payment.plate ?? "Veículo sem placa"} · ${impoundPaymentHeldReasonLabel(payment.reason) ?? "Motivo não informado"}`;
  if (phase === "done" && applied) {
    return (
      <CaixaJanela title="Valor aplicado" subtitle={subtitle} step="done" onClose={onClose}>
        <Aviso notice={{ tone: "info", title: "Débito quitado", text: "O valor retido quitou as cobranças em aberto deste veículo. O recibo está no dossiê." }} />
        <dl className="quitacao__fatos cx-janela__linha" data-resultado="">
          <Fato label="Débito quitado" strong>{formatMoney(applied.amount, applied.currency)}</Fato>
          <Fato label="Data do lançamento">{applied.postingDate ? formatRefDate(applied.postingDate) : "Não informada"}</Fato>
          <Fato label="Continua retido">{left === undefined ? "Lendo…" : left === null ? "Não foi possível ler agora. Confira na lista." : left === 0 ? "Nada" : formatCents(left)}</Fato>
        </dl>
        <footer className="quitacao__rodape">
          <Link className="ui-button ui-button--secondary ui-button--md" to={`/patios/processos/${encodeURIComponent(payment.processId)}`}>Abrir dossiê</Link>
          <Button type="button" data-foco="" onClick={onClose}>Fechar</Button>
        </footer>
      </CaixaJanela>
    );
  }

  const heldCents = payment.heldCents;
  const difference = !preview || block ? null : heldCents === centsOf(preview.amount)
    ? "Nenhuma: o valor retido é igual ao débito."
    : "O valor retido é maior que o débito. O que sobrar continua retido, e o valor exato aparece depois da confirmação.";
  const canSend = phase === "unknown" || (phase === "form" && !block);

  return (
    <CaixaJanela title="Aplicar no processo" subtitle={subtitle} busy={sending} step={phase === "loading" ? "loading" : phase === "load_error" ? "load_error" : phase === "sending" ? "sending" : phase === "unknown" ? "unknown" : "form"} onClose={leave}>
      <form
        className="quitacao"
        noValidate
        aria-label="Aplicar no processo"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        {notice ? <Aviso notice={notice} /> : null}
        {phase === "form" && block && !notice ? <Aviso notice={block} /> : null}
        {phase === "loading" ? <div role="status" aria-label="Lendo o débito do veículo"><Skeleton lines={3} /></div> : null}
        {phase !== "loading" && phase !== "load_error" ? (
          <>
            <div className="quitacao__colunas cx-janela__duas">
              <section className="quitacao__coluna">
                <dl className="quitacao__fatos cx-janela__linha">
                  <Fato label="Valor retido" strong>{formatCents(heldCents)}</Fato>
                  <Fato label="Débito em aberto" strong>{due ?? "—"}</Fato>
                  {preview && !block ? <Fato label="Cobranças que serão quitadas">{preview.chargeCount}</Fato> : null}
                  {difference ? <Fato label="Diferença">{difference}</Fato> : null}
                </dl>
              </section>
              {block ? null : (
                <section className="quitacao__coluna">
                  <label className="ui-field">
                    <span>Observação (opcional)</span>
                    <textarea className="ui-input" name="observacao" rows={3} maxLength={NOTE_MAX} value={note} disabled={phase !== "form"} onChange={(event) => setNote(event.target.value)} />
                  </label>
                  <p className="quitacao__ajuda">Seu nome, a data e a observação ficam registrados.</p>
                </section>
              )}
            </div>
            {block ? null : (
              <section className="quitacao__coluna">
                <h3>O que vai acontecer</h3>
                <ul style={effects}>
                  <li>Todas as cobranças em aberto deste veículo serão quitadas.</li>
                  <li>O dinheiro já entrou no Financeiro: não haverá um novo recebimento.</li>
                  <li>O recibo da quitação fica no dossiê do veículo.</li>
                  <li>Uma quitação feita com pagamento pela internet não é estornada no balcão.</li>
                </ul>
              </section>
            )}
          </>
        ) : null}
        <footer className="quitacao__rodape">
          <Button type="button" variant="secondary" disabled={sending} onClick={leave}>{phase === "unknown" ? "Conferir a lista" : canSend || sending ? "Cancelar" : "Fechar"}</Button>
          {phase === "load_error" ? <Button type="button" data-foco="" onClick={() => { setNotice(null); void loadPreview(); }}>Tentar de novo</Button> : null}
          {canSend || sending ? <Button type="submit" data-foco="" disabled={sending}>{sending ? "Aplicando…" : phase === "unknown" ? "Enviar de novo" : "Aplicar no processo"}</Button> : null}
        </footer>
      </form>
    </CaixaJanela>
  );
}

export default AplicarRetidoDialog;
