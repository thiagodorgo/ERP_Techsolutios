import { useState, type FormEvent } from "react";

import { Modal } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import type { FinancialAccount } from "../../accounts/financial-accounts.types";
import type { HistoryCategory } from "../../classifications/financial-categories.types";
import { financeErrorMessage, financeErrorReason, isNetworkError, LOOSE_ENTRY_UNCERTAIN_MESSAGE } from "../finance-errors";
import type { CreateFinancialEntryPayload, CreateFinancialEntryResult, FinancialEntry } from "../financial-entries.types";
import { BAIXA_PAYMENT_METHODS, formatMoneyInput, newClientActionId, parseMoneyInput } from "../useFinanceActions";
import { saoPauloDay } from "../../../../lib/sao-paulo-day";
import { EntryYardField, entryYardSelectionRequired } from "./EntryYardField";

// B-LEG-M12-08H — LANÇAMENTO AVULSO (POST /financial-entries). Pop-up paisagem (D-POPUP-PAISAGEM): grade 2 colunas,
// ações visíveis, sem overflow no viewport. O `client_action_id` nasce ao abrir e se repete em todo reenvio; o fluxo
// só fecha no sucesso (erro mantém o formulário e não altera a lista).
// B-GRV-AVULSO-REENVIO — reenvio com a mesma chave devolve 200 `replayed: true`: o formulário AVISA que nada foi
// duplicado e troca a ação por "Fechar" (E-01). No reenvio repetido, no conflito e na falha sem resposta útil, chama
// `onUncertain`: a página relê a lista sem fechar o formulário.

type EntryDirection = "in" | "out";

export function LancamentoAvulsoForm({
  accounts,
  initialAccountId = "",
  canReadYards = false,
  history,
  onCreate,
  onCreated,
  onUncertain,
  onClose,
}: {
  readonly accounts: readonly FinancialAccount[];
  readonly canReadYards?: boolean;
  /** Aberto de dentro do extrato de uma conta: ela já vem escolhida. */
  readonly initialAccountId?: string;
  readonly history: {
    readonly items: readonly HistoryCategory[];
    readonly loading: boolean;
    readonly error: string | null;
    readonly forbidden: boolean;
  };
  readonly onCreate: (payload: CreateFinancialEntryPayload) => Promise<CreateFinancialEntryResult>;
  readonly onCreated: (entry: FinancialEntry) => void;
  /** B-GRV-AVULSO-REENVIO — a lista pode estar atrasada (repetido, conflito ou falha incerta): a página relê sem fechar. */
  readonly onUncertain: () => void;
  readonly onClose: () => void;
}) {
  const activeAccounts = accounts.filter((account) => account.active);
  const [clientActionId] = useState(newClientActionId);
  const [direction, setDirection] = useState<EntryDirection>("in");
  const [amountText, setAmountText] = useState("");
  const today = saoPauloDay(new Date().toISOString()) ?? "";
  const [date, setDate] = useState(today);
  const [yardId, setYardId] = useState("");
  const [accountId, setAccountId] = useState(initialAccountId);
  const [method, setMethod] = useState("pix");
  const [financialCategoryId, setFinancialCategoryId] = useState("");
  const [description, setDescription] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // B-GRV-AVULSO-REENVIO (E-01) — a chave de envio já existia: o servidor repetiu a resposta, não gravou de novo.
  const [replayed, setReplayed] = useState(false);
  const locked = sending || replayed;
  const account = activeAccounts.find((item) => item.id === accountId);
  const yardIds = account?.yardIds ?? [];
  const needsYard = entryYardSelectionRequired(account);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending || replayed) return;
    const amount = parseMoneyInput(amountText);
    if (!accountId) {
      setError("Escolha a conta do lançamento.");
      return;
    }
    if (!financialCategoryId) {
      setError("Escolha o histórico bancário.");
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      setError("Informe um valor maior que zero.");
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      setError("Informe uma data válida.");
      return;
    }
    if (needsYard && (!canReadYards || !yardIds.includes(yardId))) {
      setError(canReadYards ? "Escolha o pátio do lançamento." : "Seu perfil não permite escolher um pátio para esta conta.");
      return;
    }
    const payload: CreateFinancialEntryPayload = {
      account_id: accountId,
      ...(needsYard ? { yard_id: yardId } : {}),
      direction,
      amount,
      payment_method: method,
      occurred_at: date,
      client_action_id: clientActionId,
      financial_category_id: financialCategoryId,
      ...(description.trim() ? { description: description.trim() } : {}),
    };
    setSending(true);
    setError(null);
    try {
      const outcome = await onCreate(payload);
      if (outcome.replayed) {
        // E-01: já estava gravado. Relê a lista (o lançamento pode não estar nela), avisa e só deixa fechar.
        setReplayed(true);
        setSending(false);
        onUncertain();
        return;
      }
      onCreated(outcome.entry);
    } catch (caught) {
      // Sem resposta útil = pode ter gravado; conflito = há um lançamento gravado que a pessoa precisa conferir. Nos dois a
      // página relê a lista e o formulário segue aberto; o reenvio repete a MESMA chave.
      const uncertain = isNetworkError(caught) || (caught instanceof ApiError && caught.status >= 500);
      if (uncertain || financeErrorReason(caught) === "client_action_conflict") onUncertain();
      setError(uncertain ? LOOSE_ENTRY_UNCERTAIN_MESSAGE : financeErrorMessage(caught));
      setSending(false);
    }
  }

  return (
    <Modal title="Lançamento avulso" open onClose={onClose} size="lg">
      <form onSubmit={submit} aria-label="Lançamento avulso" className="financeiro-entry-popup" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 17rem), 1fr))", gap: 12 }}>
        <label className="ui-field">
          <span>Direção</span>
          <select className="ui-input" name="direcao" value={direction} disabled={locked} onChange={(event) => setDirection(event.target.value as EntryDirection)}>
            <option value="in">Entrada</option>
            <option value="out">Saída</option>
          </select>
        </label>
        <label className="ui-field">
          <span>Valor (R$)</span>
          <input className="ui-input" name="valor" inputMode="decimal" value={amountText} disabled={locked} onChange={(event) => setAmountText(event.target.value)} placeholder="0,00" />
        </label>
        <label className="ui-field">
          <span>Data do lançamento</span>
          <input className="ui-input" name="data" type="date" max={today} value={date} disabled={locked} onChange={(event) => setDate(event.target.value)} />
        </label>
        <label className="ui-field">
          <span>Conta</span>
          <select className="ui-input" name="conta" value={accountId} disabled={locked} onChange={(event) => {
            setAccountId(event.target.value);
            setYardId("");
          }}>
            <option value="">Escolha a conta</option>
            {activeAccounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </select>
        </label>
        {needsYard && canReadYards ? <EntryYardField yardIds={yardIds} value={yardId} disabled={locked} onChange={setYardId} /> : null}
        <label className="ui-field">
          <span>Meio de pagamento</span>
          <select className="ui-input" name="meio" value={method} disabled={locked} onChange={(event) => setMethod(event.target.value)}>
            {BAIXA_PAYMENT_METHODS.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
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
            <small>Nenhum histórico ativo disponível.</small>
          ) : null}
        </label>
        <label className="ui-field" style={{ gridColumn: "1 / -1" }}>
          <span>Descrição</span>
          <input className="ui-input" name="descricao" value={description} maxLength={2000} disabled={locked} onChange={(event) => setDescription(event.target.value)} placeholder="Opcional" />
        </label>
        {replayed ? (
          <div className="ui-alert ui-alert--warning" role="status" style={{ gridColumn: "1 / -1" }}>
            Este lançamento já estava gravado; nada foi duplicado.
          </div>
        ) : null}
        {error ? (
          <div className="ui-alert ui-alert--danger" role="alert" style={{ gridColumn: "1 / -1" }}>
            {error}
          </div>
        ) : null}
        <div className="pat-ab-detail-actions" style={{ gridColumn: "1 / -1", justifyContent: "flex-end" }}>
          {replayed ? null : (
            <button type="button" className="pat-btn" onClick={onClose} disabled={sending}>
              Cancelar
            </button>
          )}
          {replayed ? (
            <button type="button" className="pat-btn pat-btn--primary" onClick={onClose}>
              Fechar
            </button>
          ) : (
            <button type="submit" className="pat-btn pat-btn--primary" disabled={sending || history.loading}>
              {sending ? "Lançando…" : "Registrar lançamento"}
            </button>
          )}
        </div>
      </form>
    </Modal>
  );
}
