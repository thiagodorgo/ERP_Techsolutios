import { Banknote, CheckCircle2, Copy } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";

import { ApiError } from "../../../../services/api/client";
import type { FinancialAccount } from "../../accounts/financial-accounts.types";
import { formatBRL } from "../../titles/financial-titles.adapter";
import type { BaixaPaymentMethod, FinancialTitle, PayFinancialTitlePayload } from "../../titles/financial-titles.types";
import { financeErrorMessage, financeErrorReason } from "../finance-errors";
import type { HistoryCategory } from "../../classifications/financial-categories.types";
import type { TitleCheque, UnlinkResult } from "../financial-entries.types";
import { abatementProblem, BAIXA_PAYMENT_METHODS, formatMoneyInput, parseMoneyInput, newClientActionId, payPayloadFor, suggestedAmount, titleOpenBalance } from "../useFinanceActions";
import { DesvincularChequeModal } from "./DesvincularChequeModal";
import { saoPauloDay } from "../../../../lib/sao-paulo-day";
import { EntryYardField, entryYardSelectionRequired } from "./EntryYardField";

// B-SAN3-12b — a BAIXA (registrar recebimento/pagamento) de um título, pela rota real POST /financial-titles/:id/pay (F1).
//   • F2: o `client_action_id` nasce quando o formulário abre e se repete em TODO reenvio dele; formulário novo, id novo.
//   • F3: depois de qualquer não-sucesso (409, 422, rede) a tela RELÊ o título antes de falar, e o reenvio fica travado
//     até a releitura voltar. Se a releitura mostra que o servidor já registrou, a tela diz isso — não pede outra baixa.
//   • F5: os meios são Pix, Transferência, Boleto, Dinheiro e Cartão — nunca cheque; o aviso fixo do cheque fica.
//   • F6/F21: 422 `title_has_pending_cheque` vira o bloco do cheque (valor e nº, lidos de GET /cheques?title_id=), SEM
//     campo de valor. Com `cheques:unlink_title`: "Desvincular o cheque" (justificativa → POST /unlink-title → a baixa
//     reabre). Sem: o pedido pronto para o administrador (v1 sem fila persistida — `P-SAN3-12-FILA-PEDIDO-DESVINCULO`).
//   • E2/R5 (R-res-3 e R-res-6 do plano): depois de desvincular um cheque REGISTRADO, quem tem `cheques:update` vê
//     "Cancelar o cheque nº X" em dois passos (POST /cheques/:id/cancel, sem corpo) — assim o mesmo dinheiro não entra
//     duas vezes. Cheque já depositado não oferece cancelar (ainda pode compensar); quem não tem a permissão recebe o aviso
//     para pedir a quem administra os cheques.

type ChequeFollowUp = {
  readonly cheque: TitleCheque;
  readonly stage: "offer" | "confirm" | "sending";
  readonly error: string | null;
};

type Phase = "form" | "sending" | "rereading" | "reread_failed" | "pending_cheque" | "done" | "already" | "closed";

export type BaixaActions = {
  readonly pay: (titleId: string, payload: PayFinancialTitlePayload) => Promise<FinancialTitle | null>;
  readonly rereadTitle: (titleId: string) => Promise<FinancialTitle>;
  readonly listPendingCheques: (titleId: string) => Promise<TitleCheque[]>;
  readonly unlinkCheque: (chequeId: string, justification: string) => Promise<UnlinkResult>;
  readonly cancelCheque: (chequeId: string) => Promise<void>;
};

const amountInput = (value: number | null): string => (value === null ? "" : formatMoneyInput(value));

function requestText(title: FinancialTitle, cheques: readonly TitleCheque[]): string {
  const doc = title.document ? `${title.document} (${title.partyName})` : title.partyName;
  const lista = cheques.map((c) => `cheque nº ${c.chequeNumber}${c.bank ? ` (${c.bank})` : ""} de ${formatBRL(c.amount)}`).join("; ");
  return [
    "Pedido de troca da vinculação do cheque",
    `Título: ${doc}, saldo em aberto ${formatBRL(titleOpenBalance(title))}.`,
    `Cheque vinculado aguardando compensação: ${lista}.`,
    "Motivo: o pagamento será feito por outro meio. Peço que o cheque seja desvinculado do título.",
  ].join("\n");
}

export function BaixaForm({
  title,
  accounts,
  initialAccountId = null,
  canUnlinkCheque,
  canCancelCheque,
  actions,
  history,
  accountsLoading = false,
  classificationsPath = null,
  onDone,
  onClose,
}: {
  readonly title: FinancialTitle;
  readonly accounts: readonly FinancialAccount[];
  /** Conta sugerida pela aparência B; só é aceita quando continua ativa e pode ser trocada. */
  readonly initialAccountId?: string | null;
  readonly canUnlinkCheque: boolean;
  /** `cheques:update` — o gate exato da rota POST /cheques/:id/cancel (CE-G2). */
  readonly canCancelCheque: boolean;
  readonly actions: BaixaActions;
  /** B-LEG-M12-08H — estado da lista fechada de históricos (obrigatória na tela). */
  readonly history: {
    readonly items: readonly HistoryCategory[];
    readonly loading: boolean;
    readonly error: string | null;
    readonly forbidden: boolean;
  };
  /** As contas ainda não chegaram: a tela não diz que faltam nem deixa enviar. */
  readonly accountsLoading?: boolean;
  /** Onde cadastrar o histórico; `null` para quem não abre essa tela. */
  readonly classificationsPath?: string | null;
  readonly onDone: (title: FinancialTitle) => void;
  readonly onClose: () => void;
}) {
  const receivable = title.direction === "receivable";
  const activeAccounts = accounts.filter((account) => account.active);
  const [clientActionId] = useState(newClientActionId);
  const [current, setCurrent] = useState(title);
  const [accountId, setAccountId] = useState(() => (activeAccounts.some((account) => account.id === initialAccountId) ? (initialAccountId as string) : ""));
  const [financialCategoryId, setFinancialCategoryId] = useState("");
  const [amountText, setAmountText] = useState(() => amountInput(titleOpenBalance(title)));
  // Valor que a pessoa digitou não é trocado pela tela: a sugestão nova aparece num aviso, com botão para aceitar.
  const [amountTyped, setAmountTyped] = useState(false);
  const [balanceChanged, setBalanceChanged] = useState(false);
  const [abatementText, setAbatementText] = useState("");
  const [abatementReason, setAbatementReason] = useState("");
  const today = saoPauloDay(new Date().toISOString()) ?? "";
  const [date, setDate] = useState(today);
  const [yardId, setYardId] = useState("");
  const [method, setMethod] = useState<BaixaPaymentMethod>("pix");
  const [phase, setPhase] = useState<Phase>("form");
  const [message, setMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cheques, setCheques] = useState<readonly TitleCheque[]>([]);
  const [unlinking, setUnlinking] = useState<TitleCheque | null>(null);
  const [followUp, setFollowUp] = useState<ChequeFollowUp | null>(null);
  const [copied, setCopied] = useState(false);

  const locked = phase === "sending" || phase === "rereading" || phase === "reread_failed";
  const account = activeAccounts.find((item) => item.id === accountId);
  const needsYard = !current.yardId && entryYardSelectionRequired(account);

  async function reread(): Promise<FinancialTitle | null> {
    try {
      const fresh = await actions.rereadTitle(title.id);
      setCurrent(fresh);
      if (!amountTyped) setAmountText(amountInput(suggestedAmount(titleOpenBalance(fresh), abatementText)));
      else if (titleOpenBalance(fresh) !== titleOpenBalance(current)) setBalanceChanged(true);
      return fresh;
    } catch {
      return null;
    }
  }

  async function settleAfterFailure(error: unknown, before: FinancialTitle) {
    setPhase("rereading");
    const fresh = await reread();
    if (!fresh) {
      setMessage(financeErrorMessage(error));
      setPhase("reread_failed");
      return;
    }
    // E2/R6 — a ordem é: releitura → razão → só então o `paidAmount`. "Já está registrada" só nasce de (i) 409
    // `duplicate_payment` (o servidor confirma que ESTE client_action_id já foi gravado) ou (ii) falha sem status HTTP
    // (rede/timeout) ou 5xx COM a releitura mostrando o pagamento. Recusa 4xx definitiva nunca vira "já registrada".
    const reason = financeErrorReason(error);
    const status = error instanceof ApiError ? error.status : null;
    if (reason === "duplicate_payment" || ((status === null || status >= 500) && fresh.paidAmount > before.paidAmount)) {
      setPhase("already");
      onDone(fresh);
      return;
    }
    if (reason === "title_has_pending_cheque") {
      let pending: TitleCheque[] = [];
      try {
        pending = await actions.listPendingCheques(title.id);
      } catch {
        pending = [];
      }
      setCheques(pending);
      setMessage(null);
      setPhase("pending_cheque");
      return;
    }
    const changed = fresh.paidAmount !== before.paidAmount || fresh.status !== before.status;
    setMessage(
      financeErrorMessage(error) +
        (changed ? ` O título mudou desde que você abriu: pago ${formatBRL(fresh.paidAmount)} de ${formatBRL(fresh.amount)}.` : ""),
    );
    setPhase(reason === "title_already_paid" || reason === "title_cancelled" || fresh.status === "paid" || fresh.status === "cancelled" ? "closed" : "form");
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (phase !== "form" || accountsLoading) return;
    if (needsYard && !yardId) {
      setMessage("Escolha o pátio da baixa.");
      return;
    }
    const problem = abatementProblem({ amountText, abatementText, abatementReason }, titleOpenBalance(current));
    if (problem) {
      setMessage(problem);
      return;
    }
    const payload = payPayloadFor({
      accountId, yardId: needsYard ? yardId : undefined, amountText, date, method, financialCategoryId, abatementText, abatementReason,
    }, clientActionId);
    if (!payload) {
      setMessage(!accountId ? "Escolha a conta." : !financialCategoryId ? "Escolha o histórico bancário." : "Informe um valor maior que zero e a data.");
      return;
    }
    setMessage(null);
    setPhase("sending");
    const before = current;
    try {
      const paid = await actions.pay(title.id, payload);
      setPhase("done");
      onDone(paid ?? current);
    } catch (error) {
      await settleAfterFailure(error, before);
    }
  }

  async function retryReread() {
    setPhase("rereading");
    const fresh = await reread();
    setPhase(fresh ? "form" : "reread_failed");
  }

  async function confirmUnlink(cheque: TitleCheque, justification: string) {
    const result = await actions.unlinkCheque(cheque.id, justification);
    setUnlinking(null);
    await reread();
    const numero = cheque.chequeNumber;
    const deposited = result.stillDepositable || cheque.status === "deposited" || result.cheque.status === "deposited";
    if (deposited) {
      setFollowUp(null);
      setNotice(`Cheque nº ${numero} desvinculado deste título. Atenção: ele já estava depositado e ainda pode compensar — confira com o banco antes de receber por outro meio.`);
    } else {
      setFollowUp(canCancelCheque ? { cheque, stage: "offer", error: null } : null);
      setNotice(
        `Cheque nº ${numero} desvinculado deste título. Se ele não vai mais ser usado, cancele-o agora: assim o dinheiro não entra duas vezes.` +
          (canCancelCheque ? "" : ` Peça a quem administra os cheques para cancelar o cheque nº ${numero}.`),
      );
    }
    setPhase("form");
  }

  async function confirmCancelCheque(target: TitleCheque) {
    setFollowUp({ cheque: target, stage: "sending", error: null });
    try {
      await actions.cancelCheque(target.id);
      setFollowUp(null);
      setNotice(`Cheque nº ${target.chequeNumber} cancelado. Ele não entra mais no caixa.`);
    } catch (error) {
      setFollowUp({ cheque: target, stage: "offer", error: financeErrorMessage(error) });
    }
  }

  async function copyRequest(text: string) {
    try {
      await globalThis.navigator?.clipboard?.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  if (phase === "done" || phase === "already" || phase === "closed") {
    const text =
      phase === "done"
        ? receivable
          ? "Recebimento registrado. O lançamento já está no extrato da conta."
          : "Pagamento registrado. O lançamento já está no extrato da conta."
        : phase === "already"
          ? "Esta baixa já está registrada no servidor. Nada foi lançado em dobro."
          : (message ?? "Este título não recebe mais baixa.");
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div className={phase === "closed" ? "ui-alert ui-alert--danger" : "ui-alert"} role={phase === "closed" ? "alert" : "status"}>
          {phase === "closed" ? null : <CheckCircle2 size={16} aria-hidden="true" />} {text}
        </div>
        <div className="pat-ab-detail-actions" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="pat-btn pat-btn--primary" onClick={onClose}>
            Fechar
          </button>
        </div>
      </div>
    );
  }

  if (phase === "pending_cheque") {
    const pedido = requestText(current, cheques);
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div className="pat-banner pat-banner--warning" role="alert" style={{ alignItems: "flex-start" }}>
          <Banknote size={16} aria-hidden="true" />
          <div>
            <b>Há um cheque vinculado aguardando compensação.</b>
            <p>O título baixa sozinho quando o cheque compensar. Para receber por outro meio, é preciso trocar a vinculação do cheque — ação do administrador, com justificativa e registro na auditoria.</p>
          </div>
        </div>
        {cheques.length > 0 ? (
          <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: 6 }}>
            {cheques.map((cheque) => (
              <li key={cheque.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, fontSize: 13, border: "1px dashed var(--tela-info-borda-2)", borderRadius: 8, padding: "8px 10px" }}>
                <span>{`Cheque nº ${cheque.chequeNumber}${cheque.bank ? ` · ${cheque.bank}` : ""} · ${cheque.status === "deposited" ? "depositado" : "registrado"}`}</span>
                <b>{formatBRL(cheque.amount)}</b>
                {canUnlinkCheque ? (
                  <button type="button" className="pat-btn" aria-label={`Desvincular o cheque nº ${cheque.chequeNumber}`} onClick={() => setUnlinking(cheque)}>
                    Desvincular o cheque
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p style={{ fontSize: 13, color: "var(--tela-texto-3)", margin: 0 }}>Não foi possível listar o cheque agora. Tente de novo.</p>
        )}
        {!canUnlinkCheque ? (
          <label className="ui-field">
            <span>Pedido pronto para enviar ao administrador</span>
            <textarea className="ui-input" name="pedido" rows={5} readOnly value={pedido} />
            <span style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 6 }}>
              <button type="button" className="pat-btn" onClick={() => void copyRequest(pedido)}>
                <Copy size={14} aria-hidden="true" /> Copiar pedido
              </button>
              {copied ? <span className="pat-cell-muted">Pedido copiado.</span> : null}
            </span>
          </label>
        ) : null}
        <div className="pat-ab-detail-actions" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="pat-btn" onClick={onClose}>
            Fechar
          </button>
        </div>
        {unlinking ? (
          <DesvincularChequeModal key={unlinking.id} cheque={unlinking} onClose={() => setUnlinking(null)} onConfirm={(justification) => confirmUnlink(unlinking, justification)} />
        ) : null}
      </div>
    );
  }

  const open = titleOpenBalance(current);
  const suggested = suggestedAmount(open, abatementText);
  const withAbatement = open !== null && suggested !== null && suggested < open;
  const keptTyped = amountTyped && suggested !== null && (withAbatement || balanceChanged) && parseMoneyInput(amountText) !== suggested;
  return (
    <form onSubmit={submit} aria-label={receivable ? "Registrar recebimento" : "Registrar pagamento"} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <p style={{ fontSize: 13, color: "var(--tela-texto)", margin: 0 }}>
        {`${current.document ? `${current.document} · ` : ""}${current.partyName} · saldo em aberto ${formatBRL(open)}`}
      </p>
      {notice ? (
        <div className="ui-alert" role="status">
          {notice}
        </div>
      ) : null}
      {followUp ? (
        <div role="group" aria-label={`Cancelar o cheque nº ${followUp.cheque.chequeNumber}`} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {followUp.error ? (
            <div className="ui-alert ui-alert--danger" role="alert">
              {followUp.error}
            </div>
          ) : null}
          <div className="pat-ab-detail-actions">
            {followUp.stage === "offer" ? (
              <button type="button" className="pat-btn" onClick={() => setFollowUp({ ...followUp, stage: "confirm", error: null })}>
                {`Cancelar o cheque nº ${followUp.cheque.chequeNumber}`}
              </button>
            ) : (
              <>
                <button type="button" className="pat-btn pat-btn--primary" disabled={followUp.stage === "sending"} onClick={() => void confirmCancelCheque(followUp.cheque)}>
                  Confirmar o cancelamento
                </button>
                <button type="button" className="pat-btn" disabled={followUp.stage === "sending"} onClick={() => setFollowUp({ ...followUp, stage: "offer", error: null })}>
                  Manter o cheque
                </button>
              </>
            )}
          </div>
        </div>
      ) : null}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 245px), 1fr))", alignItems: "start", gap: 12 }}>
        <label className="ui-field">
          <span>Valor (R$)</span>
          <input className="ui-input" name="valor" inputMode="decimal" value={amountText} disabled={locked} onChange={(event) => { setAmountTyped(true); setAmountText(event.target.value); }} />
          <small style={{ color: "var(--tela-texto-3)", fontWeight: "normal" }}>{withAbatement && !amountTyped ? "Ajustado: o saldo em aberto menos o abatimento." : `Padrão: o saldo em aberto. Para ${receivable ? "receber" : "pagar"} só uma parte, informe um valor menor.`}</small>
        </label>
        <label className="ui-field">
          <span>{receivable ? "Data do recebimento" : "Data do pagamento"}</span>
          <input className="ui-input" name="data" type="date" max={today} value={date} disabled={locked} onChange={(event) => setDate(event.target.value)} />
        </label>
        <label className="ui-field">
          <span>Histórico bancário</span>
          <select className="ui-input" name="historico" value={financialCategoryId} disabled={locked || history.loading} onChange={(event) => setFinancialCategoryId(event.target.value)}>
            <option value="">Escolha o histórico</option>
            {history.items.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          {history.loading ? <small>Carregando históricos…</small> : null}
          {history.forbidden ? <small>Seu perfil não pode consultar os históricos.</small> : null}
          {history.error ? <small>{history.error}</small> : null}
          {!history.loading && !history.forbidden && !history.error && history.items.length === 0 ? (
            <small>
              Nenhum histórico cadastrado. Cadastre em{" "}
              {classificationsPath ? <Link to={classificationsPath}>Classificações do financeiro</Link> : "Classificações do financeiro"}.
            </small>
          ) : null}
        </label>
        <label className="ui-field">
          <span>{receivable ? "Conta que recebeu" : "Conta de saída"}</span>
          <select className="ui-input" name="conta" value={accountId} disabled={locked} onChange={(event) => {
            setAccountId(event.target.value);
            setYardId("");
          }}>
            <option value="">{accountsLoading ? "Carregando contas…" : "Escolha a conta"}</option>
            {activeAccounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </select>
        </label>
        {needsYard ? <EntryYardField accountId={accountId} value={yardId} disabled={locked} onChange={setYardId} /> : null}
        <label className="ui-field">
          <span>Meio de pagamento</span>
          <select className="ui-input" name="meio" value={method} disabled={locked} onChange={(event) => setMethod(event.target.value as BaixaPaymentMethod)}>
            {BAIXA_PAYMENT_METHODS.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <label className="ui-field">
          <span>Abatimento (R$)</span>
          <input
            className="ui-input"
            name="abatimento"
            inputMode="decimal"
            placeholder="Sem abatimento"
            value={abatementText}
            disabled={locked}
            onChange={(event) => {
              const text = event.target.value;
              setAbatementText(text);
              if (!amountTyped) setAmountText(amountInput(suggestedAmount(open, text)));
            }}
          />
        </label>
        {abatementText.trim() ? (
          <label className="ui-field">
            <span>Motivo do abatimento</span>
            <input className="ui-input" name="motivo-abatimento" maxLength={500} value={abatementReason} disabled={locked} onChange={(event) => setAbatementReason(event.target.value)} />
          </label>
        ) : null}
      </div>
      {keptTyped ? (
        <div className="pat-banner pat-banner--warning" role="status">
          <span>{`O valor digitado foi mantido. ${withAbatement ? "Com o abatimento, para quitar o título faltam" : "O saldo em aberto mudou para"} ${formatBRL(suggested)}.`}</span>
          <button
            type="button"
            className="pat-btn"
            disabled={locked}
            onClick={() => {
              setAmountText(amountInput(suggested));
              setAmountTyped(false);
              setBalanceChanged(false);
            }}
          >
            {`Usar ${formatBRL(suggested)}`}
          </button>
        </div>
      ) : null}
      <div role="note" style={{ display: "flex", alignItems: "flex-start", gap: "var(--space-8)", fontSize: "var(--text-xs)", color: "var(--tela-info-texto)" }}>
        <Banknote size={16} aria-hidden="true" />
        <span>
          <b>{receivable ? "Recebeu em cheque?" : "Vai pagar com cheque?"}</b> Cheque não é baixado aqui. Vincule o cheque ao título em Cheques. A compensação baixa o título uma vez.
        </span>
      </div>
      {phase === "rereading" ? (
        <div className="ui-alert" role="status">
          Conferindo a situação do título antes de responder…
        </div>
      ) : null}
      {message ? (
        <div className="ui-alert ui-alert--danger" role="alert">
          {message}
          {phase === "reread_failed" ? (
            <>
              {" "}
              Não foi possível confirmar a situação do título.{" "}
              <button type="button" className="pat-link" onClick={() => void retryReread()}>
                Conferir de novo
              </button>
            </>
          ) : null}
        </div>
      ) : null}
      {activeAccounts.length === 0 && !accountsLoading ? <p style={{ fontSize: 12, color: "var(--tela-aviso)", margin: 0 }}>Nenhuma conta ativa: cadastre uma conta antes de registrar a baixa.</p> : null}
      <div className="pat-ab-detail-actions" style={{ justifyContent: "flex-end" }}>
        <button type="button" className="pat-btn" onClick={onClose} disabled={phase === "sending"}>
          Cancelar
        </button>
        <button type="submit" className="pat-btn pat-btn--primary" disabled={locked || accountsLoading}>
          {phase === "sending" ? "Registrando…" : receivable ? "Registrar recebimento" : "Registrar pagamento"}
        </button>
      </div>
      {message && phase === "form" ? <p style={{ fontSize: 12, color: "var(--tela-texto-3)", margin: 0 }}>O reenvio usa a mesma identificação desta baixa: o servidor não lança em dobro.</p> : null}
    </form>
  );
}
