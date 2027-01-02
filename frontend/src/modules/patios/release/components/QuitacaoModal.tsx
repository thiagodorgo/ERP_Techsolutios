import { ArrowLeftRight, Banknote, CheckCircle2, CreditCard, FileText, Printer, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";

import { ApiError } from "../../../../services/api/client";
import { StatePanel } from "../../../../components/patterns";
import { Alert, Button, Modal, Skeleton } from "../../../../components/ui";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { accountDayHref, titleFocusHref } from "../../../finance/pages/financeiro.state";
import { formatMoney, formatRefDate } from "../../charges/charges.adapter";
import { useImpoundPayment } from "../../payments/useImpoundPayment";
import type { ProcessDetail } from "../../processes/processes.types";
import { AMOUNT_NOT_AVAILABLE_MESSAGE, hasEarlierPayments, settlementRefusalMessage } from "../release.adapter";
import type { RegisteredSettlement, ReleaseApiContext, SettlementPaymentMethod, SettlementPreview } from "../release.types";
import { useSettlement, type SettlementNotice } from "../useSettlement";
import { CaixaPatioModal } from "../cash/CaixaPatioModal";
import { cashRefusalMessage } from "../cash/yard-cash-session.adapter";
import { getYardCashBoard } from "../cash/yard-cash-session.service";
import type { YardCashLine } from "../cash/yard-cash-session.types";
import { ReciboQuitacao } from "./ReciboQuitacao";

// B-FECHA-BALCAO-QUITACAO-TELA (fatia B) — quem atende o balcão avisa que o dinheiro já entrou. Tela-modelo:
// `finance/entries/components/BaixaForm.tsx`, dentro do `Modal` grande da biblioteca. O valor, a conta e o intervalo de
// datas vêm da prévia do servidor; o fluxo de envio, reenvio e conferência mora em `useSettlement`.

const METHODS: readonly { readonly value: SettlementPaymentMethod; readonly label: string; readonly inButton: string; readonly Icon: LucideIcon }[] = [
  { value: "pix", label: "Pix recebido", inButton: "por Pix", Icon: CreditCard },
  { value: "card", label: "Maquininha de cartão", inButton: "na maquininha", Icon: CreditCard },
  { value: "counter_received", label: "Outra forma, no balcão", inButton: "em outra forma", Icon: CreditCard },
  { value: "transfer", label: "Transferência", inButton: "por transferência", Icon: ArrowLeftRight },
  { value: "boleto", label: "Boleto", inButton: "em boleto", Icon: FileText },
  { value: "cash", label: "Dinheiro (entra no caixa)", inButton: "em dinheiro", Icon: Banknote },
];
const methodOf = (value: unknown) => METHODS.find((method) => method.value === value);
const LIVE_ONLINE_CHARGE: readonly string[] = ["pending", "cancel_requested", "funds_held"];
const count = (total: number, one: string, many: string) => `${total} ${total === 1 ? one : many}`;

function Notice({ notice }: { readonly notice: SettlementNotice }) {
  return (
    <div role={notice.tone === "info" ? "status" : "alert"}>
      <Alert title={notice.title} tone={notice.tone}>
        {notice.text}
      </Alert>
    </div>
  );
}

function Fact({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function openAfter(preview: SettlementPreview, dailyPending = preview.dailyPending): string {
  if (preview.kind === "nothing_due" && dailyPending) return "Diárias pendentes de lançamento";
  if (preview.kind === "nothing_due") return `Nada, em ${formatRefDate(preview.today)}`;
  if (preview.kind === "reconciliation") return "Só um acerto, sem valor a receber";
  return `${formatMoney(preview.amount, preview.currency)}, em ${formatRefDate(preview.today)}`;
}

export function QuitacaoModal({
  process,
  context,
  canOpenStatement,
  canViewReceipt,
  canSeeOnlinePayment,
  onChanged,
  onClose,
}: {
  readonly process: ProcessDetail;
  readonly context: ReleaseApiContext;
  readonly canOpenStatement: boolean;
  readonly canViewReceipt: boolean;
  readonly canSeeOnlinePayment: boolean;
  readonly onChanged: (result: RegisteredSettlement | null) => void;
  readonly onClose: () => void;
}) {
  const { preview, stale, phase, notice, remaining, form, patchForm, submit, check, reload, refresh } = useSettlement({ context, processId: process.id, onChanged });
  const online = useImpoundPayment(process.id, canSeeOnlinePayment);
  const [missing, setMissing] = useState<"method" | "date" | null>(null);
  // A janela do caixa toma o lugar desta. O que já foi preenchido mora em `useSettlement` e volta como estava.
  const [cashLine, setCashLine] = useState<YardCashLine | null>(null);
  const [cashSearch, setCashSearch] = useState<"idle" | "busy" | string>("idle");
  const rootRef = useRef<HTMLDivElement>(null);
  // O recibo também toma o lugar desta janela. As duas chaves são as da rota do recibo, as mesmas do painel de Liberação.
  const { can } = usePermissions();
  const canPrintReceipt = can("impound:read") && can("screen:financial_receipt_detail");
  const [receiptOpen, setReceiptOpen] = useState(false);
  const receiptId = phase.name === "done" && canPrintReceipt ? phase.result.settlementId : null;
  const receiptWindow = receiptOpen && receiptId !== null;

  const sending = phase.name === "sending";
  const cashWindow = cashLine !== null;
  const close = useCallback(() => {
    if (!sending && !cashWindow && !receiptWindow) onClose();
  }, [cashWindow, onClose, receiptWindow, sending]);

  useEffect(() => {
    const onKey = (event: Event) => {
      if ((event as KeyboardEvent).key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  // O foco entra na janela a cada etapa e volta para o botão que a abriu.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    return () => opener?.focus?.();
  }, []);
  useEffect(() => {
    // Enviando ou lendo não há campo livre: o foco fica na própria janela, para não cair na página de trás.
    (rootRef.current?.querySelector<HTMLElement>("[data-foco]:not([disabled])") ?? rootRef.current)?.focus();
  }, [phase.name]);
  // Fechado o recibo, o foco volta para o botão que o abriu.
  const receiptSeen = useRef(false);
  useEffect(() => {
    if (!receiptWindow && receiptSeen.current) rootRef.current?.querySelector<HTMLElement>("[data-recibo-abrir]")?.focus();
    receiptSeen.current = receiptWindow;
  }, [receiptWindow]);

  // O Tab dá a volta dentro da janela, inclusive a partir do X do cabeçalho, que fica fora deste miolo.
  useEffect(() => {
    const keepFocusInside = (event: Event) => {
      const { key, shiftKey } = event as KeyboardEvent;
      const root = rootRef.current;
      const dialog = root?.closest<HTMLElement>("[role='dialog']");
      if (key !== "Tab" || !root || !dialog) return;
      const stops = [...dialog.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled]), textarea:not([disabled]), a")];
      const active = document.activeElement;
      const edge = shiftKey ? stops[0] : stops[stops.length - 1];
      if (active !== edge && active !== null && active !== dialog && dialog.contains(active)) return;
      event.preventDefault();
      ((shiftKey ? stops[stops.length - 1] : stops[0]) ?? root).focus();
    };
    window.addEventListener("keydown", keepFocusInside);
    return () => window.removeEventListener("keydown", keepFocusInside);
  }, []);

  const paying = preview?.kind === "payment";
  const initialDailyPending = preview?.dailyPending;
  const dailyPending = phase.name === "done" && remaining
    ? remaining.dailyPending ?? (initialDailyPending?.code === "DAILY_POSTING_PENDING" ? null : initialDailyPending)
    : initialDailyPending;
  const cashEnabled = preview !== null && preview.cashSessionOpen === true; // CASH_NEEDS_OPEN_SESSION
  // Dinheiro entra no caixa aberto agora: a data é a de hoje.
  const cash = form.paymentMethod === "cash";
  const accountMessage = paying && !preview.account ? (settlementRefusalMessage(preview.accountProblem ?? "yard_account_missing") ?? "") : null;
  const validDate = preview !== null && form.occurredAt >= preview.earliestPaidOn && form.occurredAt <= preview.today && (!cash || form.occurredAt === preview.today);
  const chosen = methodOf(form.paymentMethod);

  async function openCashWindow(): Promise<void> {
    setMissing(null);
    setCashSearch("busy");
    try {
      const line = (await getYardCashBoard(context)).find((item) => item.yardId === process.yardId);
      setCashSearch(line ? "idle" : "Este pátio não está no seu acesso. Peça ao gestor para incluir.");
      setCashLine(line ?? null);
    } catch (error) {
      const refusal = error instanceof ApiError && error.status < 500 ? cashRefusalMessage(error.reason, error.status) : null;
      setCashSearch(refusal ?? "Não foi possível abrir a janela do caixa. Tente de novo.");
    }
  }

  /** De volta do caixa, quem diz se dá para receber em dinheiro é o servidor. */
  function leaveCashWindow(): void {
    setCashLine(null);
    void reload(); // REREAD_AFTER_CASH
  }

  function handleSubmit(event: FormEvent): void {
    event.preventDefault();
    if (stale && !sending) return void refresh();
    if (!preview || accountMessage || cashSearch === "busy") return;
    if (paying && (!chosen || (cash && !cashEnabled))) return setMissing("method");
    if (paying && !validDate) return setMissing("date");
    setMissing(null);
    void submit();
  }

  const vehicle = [process.vehiclePlate ?? "Sem placa", process.vehicleBrand, process.vehicleModel].filter(Boolean).join(" · ");
  const footerClose = (
    <Button type="button" variant="secondary" onClick={close} data-foco="">
      Fechar
    </Button>
  );

  function body(): ReactNode {
    if (phase.name === "loading") return <Skeleton lines={6} />;
    if (phase.name === "load_error") {
      return (
        <>
          {phase.denied ? <StatePanel embedded tone="forbidden" title={AMOUNT_NOT_AVAILABLE_MESSAGE} detail={phase.text} /> : <Notice notice={{ tone: phase.retryable ? "danger" : "warning", title: phase.title, text: phase.text }} />}
          <footer className="quitacao__rodape">
            {phase.retryable ? (
              <Button type="button" onClick={() => void reload()}>
                Tentar de novo
              </Button>
            ) : null}
            {footerClose}
          </footer>
        </>
      );
    }
    if (phase.name === "checking") {
      return (
        <>
          <Notice notice={{ tone: "info", title: "Conferindo no servidor", text: "A tela está vendo o que ficou registrado do seu envio." }} />
          <Skeleton lines={3} />
        </>
      );
    }
    if (phase.name === "unknown") {
      return (
        <>
          <Notice notice={phase.notice} />
          {preview ? (
            <dl className="quitacao__fatos">
              <Fact label="Em aberto agora">{openAfter(preview)}</Fact>
            </dl>
          ) : null}
          <footer className="quitacao__rodape">
            <Button type="button" variant="secondary" onClick={close}>
              Fechar
            </Button>
            {phase.action === "resend" ? (
              <>
                <Button type="button" variant="secondary" onClick={() => void check("stop")}>
                  Desistir do envio
                </Button>
                {preview?.kind === "payment" ? (
                  <Button type="button" variant="secondary" onClick={() => void check("change")}>
                    Trocar a forma
                  </Button>
                ) : null}
              </>
            ) : null}
            <Button type="button" data-foco="" onClick={() => void (phase.action === "resend" ? submit() : check())}>
              {phase.action === "resend" ? "Enviar de novo" : "Conferir de novo"}
            </Button>
          </footer>
        </>
      );
    }
    if (phase.name === "closed") {
      return (
        <>
          <Notice notice={phase.notice} />
          <footer className="quitacao__rodape">{footerClose}</footer>
        </>
      );
    }
    if (phase.name === "done") {
      const { result, body: sent, late } = phase;
      const currency = preview?.currency ?? "BRL";
      const method = methodOf(sent.payment_method);
      const receiptHref = canViewReceipt ? titleFocusHref(result.titleId) : null;
      const statementHref = canOpenStatement ? accountDayHref(result.accountId, result.paidOn, result.entryId) : null;
      return (
        <>
          <p className="quitacao__registrada" role="status">
            <CheckCircle2 size={20} aria-hidden /> {late ? "O envio anterior chegou ao servidor e foi registrado" : result.replayed ? "Esta quitação já estava registrada. Nada entrou em dobro." : method ? "Quitação registrada" : "Acerto registrado"}
          </p>
          {late ? <Notice notice={{ tone: "warning", title: "Só este envio foi registrado", text: "Nada entrou em dobro. Se o pagamento entrou de outra forma, fale com o Financeiro para corrigir." }} /> : null}
          <div className="quitacao__colunas">
            <section className="quitacao__coluna">
              <h3>{result.amount !== null ? "Total recebido" : "Sem valor a receber"}</h3>
              {result.amount !== null ? <p className="quitacao__valor">{formatMoney(result.amount, currency)}</p> : null}
              <dl className="quitacao__fatos">
                {result.amount !== null ? <Fact label="Cobranças quitadas">{result.chargeCount}</Fact> : null}
                {result.estornoCount > 0 ? <Fact label="Diárias acertadas">{result.estornoCount}</Fact> : null}
                {hasEarlierPayments(result) ? <Fact label={result.amount !== null ? "Total pago neste veículo, com este" : "Já pago antes neste veículo"}>{formatMoney(result.settledTotal, currency)}</Fact> : null}
              </dl>
            </section>
            {method ? (
              <section className="quitacao__coluna">
                <h3>Pagamento</h3>
                <dl className="quitacao__fatos">
                  <Fact label="Como entrou">{method.label}</Fact>
                  <Fact label="Data do pagamento">{formatRefDate(String(sent.occurred_at ?? ""))}</Fact>
                  {preview?.account && preview.account.id === sent.account_id ? <Fact label="Conta do pátio">{preview.account.name}</Fact> : null}
                </dl>
              </section>
            ) : null}
            <section className="quitacao__coluna">
              <h3>Depois do registro</h3>
              <dl className="quitacao__fatos">
                <Fact label={dailyPending ? "Cobranças lançadas em aberto" : "Fica em aberto"}>
                  {remaining ? openAfter(remaining, dailyPending) : "Veja no cartão Quitação"}
                </Fact>
              </dl>
            </section>
          </div>
          <footer className="quitacao__rodape">
            {receiptHref ? (
              <Link to={receiptHref} className="ui-button ui-button--secondary ui-button--md">
                Ver recebimento
              </Link>
            ) : null}
            {statementHref ? (
              <Link to={statementHref} className="ui-button ui-button--secondary ui-button--md">
                Ver no extrato
              </Link>
            ) : null}
            {receiptId ? (
              <Button type="button" variant="secondary" onClick={() => setReceiptOpen(true)} data-recibo-abrir="">
                <Printer size={16} aria-hidden /> Abrir recibo
              </Button>
            ) : null}
            <Button type="button" onClick={close} data-foco="">
              Fechar
            </Button>
          </footer>
        </>
      );
    }
    if (!preview) return null;
    if (preview.kind === "nothing_due") {
      return (
        <>
          {notice ? <Notice notice={notice} /> : null}
          {dailyPending ? (
            <StatePanel embedded tone="empty" title="Sem cobrança lançada para quitar" detail={dailyPending.code === "DAILY_POSTING_PENDING"
              ? "As diárias atrasadas ainda serão lançadas."
              : "As diárias pendentes entram depois do cadastro."} />
          ) : (
            <StatePanel embedded tone="empty" title="Nada em aberto" detail={`Este veículo não tem valor a receber em ${formatRefDate(preview.today)}. Não há o que registrar.`} />
          )}
          <footer className="quitacao__rodape">{footerClose}</footer>
        </>
      );
    }

    const money = formatMoney(preview.amount, preview.currency);
    const extraDailies = preview.reversedDailyCount;
    const outdated = stale && !sending;
    const actionLabel = sending ? "Registrando…" : outdated ? "Atualizar valor" : paying ? `Registrar ${money}${chosen ? ` ${chosen.inButton}` : ""}` : "Registrar acerto";
    return (
      <form className="quitacao" onSubmit={handleSubmit} noValidate aria-label="Registrar quitação">
        {outdated ? (
          <Notice notice={{ tone: "warning", title: "Valor desatualizado", text: "Este valor foi lido há mais de 5 minutos e pode ter mudado. Atualize antes de registrar. O que você preencheu não se perde." }} />
        ) : notice ? (
          <Notice notice={notice} />
        ) : null}
        {accountMessage ? <Notice notice={{ tone: "warning", title: "Não dá para receber neste pátio", text: accountMessage }} /> : null}
        {online.payment && LIVE_ONLINE_CHARGE.includes(online.payment.status) ? (
          <Notice notice={{ tone: "warning", title: "Há uma cobrança on-line aberta para este veículo", text: "Confira se ela não foi paga antes de registrar." }} />
        ) : null}
        <div className="quitacao__colunas">
          <section className="quitacao__coluna">
            <h3>{paying ? "Total a receber" : "Sem valor a receber"}</h3>
            {paying ? <p className={outdated ? "quitacao__valor quitacao__valor--antigo" : "quitacao__valor"}>{money}</p> : null}
            <dl className="quitacao__fatos">
              {paying ? <Fact label="O que está sendo pago">{count(preview.chargeCount, "cobrança em aberto", "cobranças em aberto")}</Fact> : null}
              {paying && extraDailies > 0 ? (
                <Fact label="Fora do valor">{`${count(extraDailies, "diária a mais será acertada", "diárias a mais serão acertadas")} neste registro`}</Fact>
              ) : null}
              {!paying ? (
                <Fact label="O que falta">{extraDailies > 0 ? `Não há valor a receber. Falta acertar ${count(extraDailies, "diária", "diárias")}.` : "Não há valor a receber. Falta encerrar as cobranças já zeradas."}</Fact>
              ) : null}
            </dl>
          </section>

          <section className="quitacao__coluna">
            {paying ? (
              <>
                <h3 id="quitacao-meio">Como o pagamento entrou *</h3>
                <div className="quitacao__meios" role="radiogroup" aria-labelledby="quitacao-meio" aria-describedby="quitacao-dinheiro">
                  {METHODS.map(({ value, label, Icon }, index) => (
                    <label key={value} className="quitacao__meio">
                      <input
                        type="radio"
                        name="meio"
                        value={value}
                        checked={form.paymentMethod === value}
                        disabled={sending || (value === "cash" && !cashEnabled)}
                        data-foco={(form.paymentMethod ? form.paymentMethod === value : index === 0) ? "" : undefined}
                        onChange={() => {
                          setMissing(null);
                          patchForm(value === "cash" ? { paymentMethod: value, occurredAt: preview.today } : { paymentMethod: value });
                        }}
                      />
                      <Icon size={16} aria-hidden /> {label}
                    </label>
                  ))}
                  {!cashEnabled ? (
                    <div className="quitacao__caixa">
                      <p id="quitacao-dinheiro" className="quitacao__ajuda">
                        {settlementRefusalMessage("cash_session_required")}
                      </p>
                      {preview.cashSessionOpen === false && !accountMessage ? (
                        <Button type="button" size="sm" variant="secondary" disabled={sending || cashSearch === "busy"} onClick={() => void openCashWindow()}>
                          Abrir caixa
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                {missing === "method" ? (
                  <p className="quitacao__erro" role="alert">
                    {cash ? "O caixa está fechado. Abra o caixa ou escolha outra forma." : "Escolha como o pagamento entrou."}
                  </p>
                ) : null}
                {cashSearch !== "idle" && cashSearch !== "busy" ? (
                  <p className="quitacao__erro" role="alert">
                    {cashSearch}
                  </p>
                ) : null}
              </>
            ) : null}
            <div className={paying ? "quitacao__campos" : undefined}>
              {paying ? (
                <label className="ui-field">
                  <span>Data do pagamento *</span>
                  <input
                    className="ui-input"
                    type="date"
                    name="data"
                    min={preview.earliestPaidOn}
                    max={preview.today}
                    value={form.occurredAt}
                    disabled={sending || cash}
                    aria-invalid={missing === "date"}
                    onChange={(event) => {
                      setMissing(null);
                      patchForm({ occurredAt: event.target.value });
                    }}
                  />
                </label>
              ) : null}
              <label className="ui-field">
                <span>Observação</span>
                <textarea className="ui-input" name="observacao" maxLength={500} value={form.note} disabled={sending} data-foco={paying ? undefined : ""} onChange={(event) => patchForm({ note: event.target.value })} />
              </label>
            </div>
            {missing === "date" ? (
              <p className="quitacao__erro" role="alert">
                {preview.earliestPaidOn === preview.today
                  ? `A data do pagamento só pode ser ${formatRefDate(preview.today)}.`
                  : `Informe uma data de ${formatRefDate(preview.earliestPaidOn)} a ${formatRefDate(preview.today)}.`}
              </p>
            ) : null}
          </section>

          <section className="quitacao__coluna">
            <h3>Confira antes de registrar</h3>
            <dl className="quitacao__fatos">
              {paying ? (
                <>
                  <Fact label="Conta do pátio">{preview.account?.name ?? "Sem conta para receber"}</Fact>
                  <Fact label="Como entrou">{chosen?.label ?? "Ainda não escolhido"}</Fact>
                  <Fact label="Data do pagamento">{validDate ? formatRefDate(form.occurredAt) : "Ainda não informada"}</Fact>
                </>
              ) : null}
              {dailyPending ? (
                <Fact label="Depois do registro">
                  {dailyPending.code === "DAILY_POSTING_PENDING"
                    ? "As diárias atrasadas ainda serão lançadas."
                    : "As diárias pendentes serão cobradas após o cadastro."}
                </Fact>
              ) : (
                <Fact label="Fica em aberto">{`Nada do que é devido até ${formatRefDate(preview.today)}`}</Fact>
              )}
            </dl>
          </section>
        </div>
        <footer className="quitacao__rodape">
          <Button type="button" variant="secondary" onClick={close} disabled={sending}>
            Cancelar
          </Button>
          <Button type="submit" disabled={sending || (accountMessage !== null && !outdated)}>
            {actionLabel}
          </Button>
        </footer>
      </form>
    );
  }

  if (cashLine) return <CaixaPatioModal context={context} line={cashLine} onChanged={() => undefined} onClose={leaveCashWindow} returnLabel="Voltar para a quitação" />;
  if (receiptWindow) return <ReciboQuitacao processId={process.id} receiptId={receiptId} context={context} onClose={() => setReceiptOpen(false)} />;
  return (
    <Modal title={phase.name === "done" ? "Quitação" : "Registrar quitação"} open onClose={close} size="lg">
      <div ref={rootRef} className="quitacao" data-quitacao={phase.name} tabIndex={-1}>
        <p className="quitacao__veiculo">
          Veículo <strong>{vehicle}</strong>
        </p>
        {dailyPending ? (
          <Notice notice={{
            tone: "warning",
            title: "Há diárias que ainda não foram lançadas.",
            text: dailyPending.code === "DAILY_POSTING_PENDING"
              ? dailyPending.message
              : `${dailyPending.message} O pagamento de agora vale para as cobranças lançadas; as diárias entram depois do cadastro e serão cobradas.`,
          }} />
        ) : null}
        {body()}
      </div>
    </Modal>
  );
}

export default QuitacaoModal;
