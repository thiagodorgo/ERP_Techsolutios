import { useEffect, useRef, useState, type CSSProperties } from "react";

import { Button } from "../../../../components/ui";
import { Aviso, CaixaJanela, Fato } from "../../cash/components/CaixaJanela";
import { formatMoney } from "../../charges/charges.adapter";
import { newEntryClientActionId } from "../../charges/useEntryComposition";
import { formatReceiptInstant, receiptMethodLabel, settlementReversalRefusalMessage } from "../release.adapter";
import { ReleaseActionError, reverseSettlement } from "../release.service";
import type { ReleaseApiContext, SettlementReceipt } from "../release.types";
import { withDeadline } from "../useSettlement";

// B-LEG-M03-08c — estornar a quitação lançada errada, a partir do recibo. Tela-modelo: as janelas do Caixa (`CaixaJanela`),
// em paisagem. Regras deste arquivo:
//   • um pedido por janela: a chave nasce com ela, e o segundo clique não envia nada;
//   • sem decisão do servidor, a tela não diz que estornou nem que falhou. O pedido fica preso e só se repete IGUAL;
//   • nada muda no recibo antes da resposta. Quem relê é a janela do recibo.
const REASON_MIN = 3;
const REASON_MAX = 500;
const consequences: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))", gap: "var(--space-4) var(--space-24)", margin: 0, paddingLeft: "var(--space-20)", fontSize: "var(--text-sm)", color: "var(--text-primary)" };

type Notice = { readonly tone: "warning" | "danger"; readonly title: string; readonly text: string };
type Phase = "form" | "sending" | "unknown";
const UNCONFIRMED: Notice = {
  tone: "warning",
  title: "Ainda sem confirmação",
  text: "A resposta do servidor não chegou, e não dá para saber se o estorno foi registrado. Envie de novo: o mesmo pedido nunca estorna duas vezes.",
};

export function EstornarQuitacaoDialog({
  processId,
  receipt,
  context,
  onReversed,
  onAlreadyReversed,
  onUnconfirmedClose,
  onPlaceChanged,
  onClose,
}: {
  readonly processId: string;
  readonly receipt: SettlementReceipt;
  readonly context: ReleaseApiContext;
  readonly onReversed: (reversedAt: string) => void;
  readonly onAlreadyReversed: () => void;
  /** Fechou sem saber se valeu: quem abriu relê o recibo. */
  readonly onUnconfirmedClose: () => void;
  /** O servidor viu o veículo em outra situação: quem abriu relê o processo. */
  readonly onPlaceChanged: () => void;
  readonly onClose: () => void;
}) {
  const [clientActionId] = useState(newEntryClientActionId);
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState(false);
  const [phase, setPhase] = useState<Phase>("form");
  const [notice, setNotice] = useState<Notice | null>(null);
  const inFlight = useRef(false);
  /** Algum envio ficou sem resposta: recusa de acesso depois disso não prova que o primeiro não entrou. */
  const lost = useRef(false);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const amount = formatMoney(receipt.paidAmount, receipt.currency);
  const sending = phase === "sending";

  async function send(): Promise<void> {
    if (inFlight.current) return; // ONE_SEND
    const why = reason.trim();
    if ([...why].length < REASON_MIN) return setMissing(true); // REASON_REQUIRED
    if (!clientActionId) return setNotice({ tone: "danger", title: "Não foi possível enviar", text: "Este navegador não conseguiu identificar o envio. Atualize a página e tente de novo." });
    inFlight.current = true;
    setPhase("sending");
    setNotice(null);
    try {
      const answer = await withDeadline(reverseSettlement(context, processId, receipt.id, { client_action_id: clientActionId, reason: why }));
      if (alive.current) onReversed(answer.reversedAt);
    } catch (error) {
      if (alive.current) refuse(error);
    } finally {
      inFlight.current = false;
    }
  }

  function refuse(error: unknown): void {
    const decided = error instanceof ReleaseActionError && error.status >= 400 && error.status < 500;
    if (!decided || (lost.current && [401, 403, 404, 408, 429].includes(error.status))) {
      lost.current = true;
      setPhase("unknown");
      setNotice(UNCONFIRMED);
      return;
    }
    if (error.reason === "settlement_already_reversed") return onAlreadyReversed();
    lost.current = false;
    setPhase("form");
    setNotice({ tone: "danger", title: "A quitação não foi estornada", text: settlementReversalRefusalMessage(error.reason, error.status) });
    if (error.reason === "reversal_not_allowed") onPlaceChanged();
  }

  const leave = () => (phase === "unknown" ? onUnconfirmedClose() : onClose());

  return (
    <CaixaJanela title="Estornar quitação" busy={sending} onClose={leave}>
      <form
        className="quitacao"
        noValidate
        aria-label="Estornar quitação"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        {notice ? <Aviso notice={notice} /> : null}
        <div className="quitacao__colunas cx-janela__duas">
          <section className="quitacao__coluna">
            <dl className="quitacao__fatos cx-janela__linha">
              <Fato label="Valor recebido" strong>{amount}</Fato>
              <Fato label="Data do recebimento">{formatReceiptInstant(receipt.paidAt, receipt.entry.timezone)}</Fato>
              <Fato label="Como o pagamento entrou">{receiptMethodLabel(receipt.paymentMethod)}</Fato>
              <Fato label="Quem pagou">{receipt.payerName}</Fato>
            </dl>
          </section>
          <section className="quitacao__coluna">
            <label className="ui-field">
              <span>Motivo do estorno *</span>
              <textarea
                className="ui-input"
                name="motivo"
                rows={3}
                maxLength={REASON_MAX}
                value={reason}
                disabled={phase !== "form"}
                required
                aria-required="true"
                aria-invalid={missing}
                data-foco=""
                placeholder="Ex.: quitação lançada no veículo errado."
                onChange={(event) => {
                  setMissing(false);
                  setReason(event.target.value);
                }}
              />
            </label>
            {missing ? <p className="quitacao__erro" role="alert">Escreva o motivo, com pelo menos 3 letras.</p> : null}
            <p className="quitacao__ajuda">Seu nome, a data e o motivo ficam registrados.</p>
          </section>
        </div>
        <section className="quitacao__coluna">
          <h3>O que vai acontecer</h3>
          <ul style={consequences}>
            <li>{`O recebimento de ${amount} será devolvido no Financeiro.`}</li>
            <li>As cobranças deste recibo voltam a ficar em aberto.</li>
            <li>Se este pagamento parou as diárias, elas voltam a contar desde aquele dia.</li>
            <li>O veículo não poderá sair até uma nova quitação.</li>
            <li>O recibo continua guardado, marcado como estornado.</li>
            {receipt.paymentMethod === "cash" ? <li>Se o valor foi recebido, devolva-o a quem pagou.</li> : null}
          </ul>
        </section>
        <footer className="quitacao__rodape">
          <Button type="button" variant="secondary" disabled={sending} onClick={leave}>
            {phase === "unknown" ? "Conferir o recibo" : "Cancelar"}
          </Button>
          <Button type="submit" variant="danger" disabled={sending}>
            {sending ? "Estornando…" : phase === "unknown" ? "Enviar de novo" : "Estornar quitação"}
          </Button>
        </footer>
      </form>
    </CaixaJanela>
  );
}

export default EstornarQuitacaoDialog;
