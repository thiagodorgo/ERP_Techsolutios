import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";

import { Alert, Button, Modal, Skeleton } from "../../../../components/ui";
import { formatMoney } from "../../charges/charges.adapter";
import type { ReleaseApiContext } from "../release.types";
import { cashDay, cashMoment, cashOutLabel, cashTime, isOtherDay, parseDrawerAmount } from "./yard-cash-session.adapter";
import { useYardCashSession, type CashNotice } from "./useYardCashSession";
import type { YardCashDetail, YardCashLine } from "./yard-cash-session.types";

// B-FECHA-BALCAO-QUITACAO-TELA (C1b) — a janela do caixa: abrir, conferir e fechar. Mesmo molde do pop-up da quitação
// (três colunas, rodapé fixo, classes `quitacao__*`); o que é só do caixa leva `caixa-patio__*`.

function Notice({ notice }: { readonly notice: CashNotice }) {
  return (
    <div role={notice.tone === "danger" ? "alert" : "status"}>
      <Alert title={notice.title} tone={notice.tone}>
        {notice.text}
      </Alert>
    </div>
  );
}

function Fact({ label, children, strong = false }: { readonly label: string; readonly children: ReactNode; readonly strong?: boolean }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{strong ? <strong className="caixa-patio__total">{children}</strong> : children}</dd>
    </div>
  );
}

/** O que a linha é, quando não é uma quitação. */
function receiptTag(receipt: YardCashDetail["receipts"][number]): string {
  const named = cashOutLabel(receipt);
  const kind = named ? named.charAt(0).toLowerCase() + named.slice(1) : receipt.origin === "other_out" ? "outra saída" : receipt.amount.startsWith("-") ? "estorno" : receipt.origin === "other" ? "outra entrada" : "";
  return [kind, receipt.postClosure ? "depois do fechamento" : ""].filter(Boolean).join(", ");
}

function CashAccount({ detail, now }: { readonly detail: YardCashDetail; readonly now: Date }) {
  return (
    <section className="quitacao__coluna">
      <h3>Conta do caixa</h3>
      <dl className="quitacao__fatos">
        <Fact label="Aberto por">{`${detail.openedBy}, ${cashMoment(detail.openedAt, now)}`}</Fact>
        <Fact label="Na gaveta ao abrir">{formatMoney(detail.opening)}</Fact>
        <Fact label="Quitações em dinheiro">{formatMoney(detail.received)}</Fact>
        <Fact label="Outras entradas">{formatMoney(detail.otherInflow)}</Fact>
        <Fact label="Outras saídas">{formatMoney(detail.otherOutflow)}</Fact>
        <Fact label={detail.closedAt === null ? "Esperado na gaveta agora" : "Esperado no fechamento"} strong>
          {formatMoney(detail.expected)}
        </Fact>
      </dl>
    </section>
  );
}

function Receipts({ detail, now, more, onMore, busy }: { readonly detail: YardCashDetail; readonly now: Date; readonly more: boolean; readonly onMore: () => void; readonly busy: boolean }) {
  const { receipts, receiptTotal } = detail;
  return (
    <section className="quitacao__coluna">
      <h3>{`Entradas e estornos (${receiptTotal})`}</h3>
      {receipts.length === 0 ? (
        <p className="quitacao__ajuda">Nada entrou em dinheiro neste caixa ainda.</p>
      ) : (
        <ul className="caixa-patio__recebimentos" tabIndex={0} aria-label="Entradas e estornos em dinheiro">
          {receipts.map((receipt, index) => {
            const tag = receiptTag(receipt);
            // Outra saída sem pedido não diz de quem nem do que é (item 6 do dono): só a hora e o valor.
            const who = receipt.receivedBy === null ? tag : tag ? `${receipt.receivedBy} (${tag})` : receipt.receivedBy;
            return (
              <li key={`${receipt.occurredAt}-${index}`}>
                <span>{isOtherDay(receipt.occurredAt, now) ? `${cashDay(receipt.occurredAt)} ${cashTime(receipt.occurredAt)}` : cashTime(receipt.occurredAt)}</span>
                <span className="caixa-patio__quem" title={who}>
                  {who}
                </span>
                <b>{formatMoney(receipt.amount)}</b>
              </li>
            );
          })}
        </ul>
      )}
      {receipts.length < receiptTotal ? (
        <p className="quitacao__ajuda">
          {`Mostrando ${receipts.length} de ${receiptTotal}. Os totais ao lado contam todos.`}{" "}
          {more ? (
            <Button type="button" size="sm" variant="secondary" onClick={onMore} disabled={busy}>
              Mostrar mais
            </Button>
          ) : null}
        </p>
      ) : null}
    </section>
  );
}

export function CaixaPatioModal({
  context,
  line,
  onChanged,
  onClose,
  onOpened,
  returnLabel,
}: {
  readonly context: ReleaseApiContext;
  readonly line: YardCashLine;
  readonly onChanged: () => void;
  readonly onClose: () => void;
  /** O caixa acabou de abrir por esta janela: quem a abriu fecha a janela e mostra o aviso. */
  readonly onOpened?: (notice: CashNotice) => void;
  /** Quem abriu a janela no meio de outra tarefa: com o caixa aberto, voltar a ela é a ação principal, e não fechar o caixa. */
  readonly returnLabel?: string;
}) {
  const { phase, detail, notice, sending, needsReason, open, close: closeCash, check, showMore, canShowMore } = useYardCashSession({ context, line, onChanged, onOpened });
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState<"amount" | "reason" | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const now = new Date();

  const busy = sending || phase.name === "checking";
  const dismiss = useCallback(() => {
    if (!busy) onClose();
  }, [busy, onClose]);

  useEffect(() => {
    const onKey = (event: Event) => {
      if ((event as KeyboardEvent).key === "Escape") dismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dismiss]);

  // O foco entra na janela a cada etapa e volta para o cartão que a abriu.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    return () => opener?.focus?.();
  }, []);
  useEffect(() => {
    rootRef.current?.querySelector<HTMLElement>("[data-foco]")?.focus();
  }, [phase.name]);
  // O valor de abrir não serve para fechar, nem o contrário.
  const formName = phase.name === "open_form" || phase.name === "session" ? phase.name : null;
  const lastForm = useRef(formName);
  useEffect(() => {
    if (formName === null) return;
    if (lastForm.current !== null && lastForm.current !== formName) {
      setAmount("");
      setReason("");
      setMissing(null);
    }
    lastForm.current = formName;
  }, [formName]);

  function keepFocusInside(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (event.key !== "Tab") return;
    const dialog = rootRef.current?.closest("[role='dialog']");
    const stops = [...(dialog?.querySelectorAll<HTMLElement>("button, input, textarea, ul") ?? [])].filter((el) => !(el as HTMLButtonElement).disabled);
    const edge = event.shiftKey ? stops[0] : stops[stops.length - 1];
    if (stops.length > 0 && document.activeElement === edge) {
      event.preventDefault();
      (event.shiftKey ? stops[stops.length - 1] : stops[0]).focus();
    }
  }

  const typed = parseDrawerAmount(amount);
  // Só compara com o esperado do servidor, para pedir o motivo; o valor da diferença quem calcula é ele.
  const differs = phase.name === "session" && detail !== null && (needsReason || (typed !== null && typed !== detail.expected));

  function handleSubmit(event: FormEvent): void {
    event.preventDefault();
    if (typed === null) return setMissing("amount");
    if (phase.name === "session") {
      // O servidor pode ter pedido o motivo com um esperado mais novo; se agora bate, não se cobra.
      if (typed !== detail?.expected && reason.trim() === "") return setMissing("reason");
      setMissing(null);
      return void closeCash(typed, reason.trim());
    }
    setMissing(null);
    void open(typed);
  }

  const amountField = (label: string, focus = true) => (
    <>
      <label className="ui-field">
        <span>{`${label} *`}</span>
        <input
          className="ui-input"
          name="valor"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0,00"
          value={amount}
          disabled={sending}
          aria-invalid={missing === "amount"}
          data-foco={focus ? "" : undefined}
          onChange={(event) => {
            setMissing(null);
            setAmount(event.target.value);
          }}
        />
      </label>
      {missing === "amount" ? (
        <p className="quitacao__erro" role="alert">
          Informe o valor em reais, como 150,00. Se não há dinheiro, escreva 0.
        </p>
      ) : null}
    </>
  );
  const dismissButton = (label: string, focus = false) => (
    <Button type="button" variant="secondary" onClick={dismiss} disabled={busy} data-foco={focus ? "" : undefined}>
      {label}
    </Button>
  );

  function body(): ReactNode {
    if (phase.name === "loading") return <Skeleton lines={6} />;
    if (phase.name === "checking") {
      return (
        <>
          <Notice notice={{ tone: "info", title: "Conferindo no servidor", text: "A tela está vendo o que ficou registrado." }} />
          <Skeleton lines={3} />
        </>
      );
    }
    if (phase.name === "load_error" || phase.name === "unknown") {
      const retry = phase.name === "unknown" || phase.retryable;
      return (
        <>
          <Notice notice={phase.notice} />
          <footer className="quitacao__rodape">
            {dismissButton("Fechar janela", !retry)}
            {retry ? (
              <Button type="button" onClick={() => void check()} disabled={sending} data-foco="">
                {phase.name === "unknown" ? "Conferir de novo" : "Tentar de novo"}
              </Button>
            ) : null}
          </footer>
        </>
      );
    }
    if (phase.name === "open_form") {
      return (
        <form className="quitacao" onSubmit={handleSubmit} noValidate aria-label="Abrir caixa">
          {notice ? <Notice notice={notice} /> : null}
          <div className="quitacao__colunas">
            <section className="quitacao__coluna">
              <h3>Onde o dinheiro entra</h3>
              <dl className="quitacao__fatos">
                <Fact label="Conta do pátio">{line.accountName ?? "Sem conta para receber"}</Fact>
                {line.previous !== null ? (
                  <Fact label="Fechamento anterior">
                    {`${formatMoney(line.previous.counted)}, ${line.previous.closedBy} ${cashMoment(line.previous.closedAt, now)}`}
                  </Fact>
                ) : null}
              </dl>
            </section>
            <section className="quitacao__coluna">
              <h3>Dinheiro na gaveta ao abrir</h3>
              {amountField("Valor contado")}
              <p className="quitacao__ajuda">Conte o troco que já está na gaveta. Se ela está vazia, escreva 0.</p>
            </section>
            <section className="quitacao__coluna">
              <h3>Quem abre</h3>
              <p className="quitacao__ajuda">Você ficará registrado como quem abriu o caixa. O pátio tem um caixa por vez, e cada recebimento leva o nome de quem recebeu.</p>
            </section>
          </div>
          <footer className="quitacao__rodape">
            {dismissButton("Cancelar")}
            <Button type="submit" disabled={sending}>
              {sending ? "Abrindo…" : "Abrir caixa"}
            </Button>
          </footer>
        </form>
      );
    }
    if (detail === null) return null;
    const receipts = <Receipts detail={detail} now={now} more={canShowMore} onMore={() => void showMore()} busy={sending} />;
    if (phase.name === "closed") {
      return (
        <>
          {notice ? <Notice notice={notice} /> : <Notice notice={{ tone: "info", title: "Fechamento registrado", text: "Para receber em dinheiro de novo, abra outro caixa." }} />}
          <div className="quitacao__colunas">
            <CashAccount detail={detail} now={now} />
            {receipts}
            <section className="quitacao__coluna">
              <h3>Fechamento</h3>
              <dl className="quitacao__fatos">
                <Fact label="Fechado por">{detail.closedAt === null ? "—" : `${detail.closedBy ?? "Não informado"}, ${cashMoment(detail.closedAt, now)}`}</Fact>
                <Fact label="Contado na gaveta">{formatMoney(detail.counted)}</Fact>
                <Fact label="Diferença" strong>
                  {detail.difference !== null && /^-?0+\.00$/.test(detail.difference) ? "Nenhuma" : formatMoney(detail.difference)}
                </Fact>
                {detail.differenceJustification !== null ? (
                  <Fact label="Motivo da diferença">
                    <span className="caixa-patio__motivo">{detail.differenceJustification}</span>
                  </Fact>
                ) : null}
              </dl>
            </section>
          </div>
          <footer className="quitacao__rodape">{dismissButton("Fechar janela", true)}</footer>
        </>
      );
    }
    return (
      <form className="quitacao" onSubmit={handleSubmit} noValidate aria-label="Fechar caixa">
        {notice ? <Notice notice={notice} /> : null}
        {isOtherDay(detail.openedAt, now) ? <p className="caixa-patio__aviso">{`Aberto desde ${cashDay(detail.openedAt)}. Feche e abra um novo.`}</p> : null}
        <div className="quitacao__colunas">
          <CashAccount detail={detail} now={now} />
          {receipts}
          <section className="quitacao__coluna">
            <h3>Fechar o caixa</h3>
            {amountField("Valor contado na gaveta", !returnLabel)}
            {differs ? (
              <>
                <p className="caixa-patio__aviso">O contado não bate com o esperado. Conte de novo ou explique.</p>
                <label className="ui-field">
                  <span>Motivo da diferença *</span>
                  <textarea
                    className="ui-input"
                    name="motivo"
                    maxLength={500}
                    value={reason}
                    disabled={sending}
                    aria-invalid={missing === "reason"}
                    onChange={(event) => {
                      setMissing(null);
                      setReason(event.target.value);
                    }}
                  />
                </label>
              </>
            ) : null}
            {missing === "reason" ? (
              <p className="quitacao__erro" role="alert">
                Escreva o motivo da diferença.
              </p>
            ) : null}
            <p className="quitacao__ajuda">Você ficará registrado como quem fechou. Depois de fechado, nada mais entra neste caixa.</p>
          </section>
        </div>
        <footer className="quitacao__rodape">
          {returnLabel ? null : dismissButton("Voltar")}
          <Button type="submit" variant={returnLabel ? "secondary" : "primary"} disabled={sending}>
            {sending ? "Fechando…" : "Fechar caixa"}
          </Button>
          {returnLabel ? (
            <Button type="button" onClick={dismiss} disabled={busy} data-foco="">
              {returnLabel}
            </Button>
          ) : null}
        </footer>
      </form>
    );
  }

  const title = phase.name === "open_form" ? "Abrir caixa" : phase.name === "closed" ? "Caixa fechado" : "Caixa do pátio";
  return (
    <Modal title={title} open onClose={dismiss} size="lg">
      <div ref={rootRef} className="quitacao caixa-patio__janela" data-caixa-janela={phase.name} onKeyDown={keepFocusInside}>
        <p className="quitacao__veiculo">
          <strong>{line.yardName}</strong>
        </p>
        {body()}
      </div>
    </Modal>
  );
}

export default CaixaPatioModal;
