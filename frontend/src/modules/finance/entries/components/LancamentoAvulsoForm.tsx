import { useState, type FormEvent } from "react";

import { Modal } from "../../../../components/ui";
import type { FinancialAccount } from "../../accounts/financial-accounts.types";
import type { HistoryCategory } from "../../classifications/financial-categories.types";
import { financeErrorMessage } from "../finance-errors";
import type { CreateFinancialEntryPayload, FinancialEntry } from "../financial-entries.types";
import { BAIXA_PAYMENT_METHODS, formatMoneyInput, newClientActionId, parseMoneyInput } from "../useFinanceActions";
import { localIsoDate } from "../../pages/financeiro.state";

// B-LEG-M12-08H — LANÇAMENTO AVULSO (POST /financial-entries). Pop-up paisagem (D-POPUP-PAISAGEM): grade 2 colunas,
// ações visíveis, sem overflow no viewport. O `client_action_id` nasce ao abrir e se repete em todo reenvio; o fluxo
// só fecha no sucesso (erro mantém o formulário e não altera a lista).

type EntryDirection = "in" | "out";

export function LancamentoAvulsoForm({
  accounts,
  history,
  onCreate,
  onCreated,
  onClose,
}: {
  readonly accounts: readonly FinancialAccount[];
  readonly history: {
    readonly items: readonly HistoryCategory[];
    readonly loading: boolean;
    readonly error: string | null;
    readonly forbidden: boolean;
  };
  readonly onCreate: (payload: CreateFinancialEntryPayload) => Promise<FinancialEntry>;
  readonly onCreated: (entry: FinancialEntry) => void;
  readonly onClose: () => void;
}) {
  const activeAccounts = accounts.filter((account) => account.active);
  const [clientActionId] = useState(newClientActionId);
  const [direction, setDirection] = useState<EntryDirection>("in");
  const [amountText, setAmountText] = useState("");
  const [date, setDate] = useState(() => localIsoDate());
  const [accountId, setAccountId] = useState("");
  const [method, setMethod] = useState("pix");
  const [financialCategoryId, setFinancialCategoryId] = useState("");
  const [description, setDescription] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending) return;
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
    const payload: CreateFinancialEntryPayload = {
      account_id: accountId,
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
      const entry = await onCreate(payload);
      onCreated(entry);
    } catch (caught) {
      setError(financeErrorMessage(caught));
      setSending(false);
    }
  }

  return (
    <Modal title="Lançamento avulso" open onClose={onClose} size="lg">
      <form onSubmit={submit} aria-label="Lançamento avulso" className="financeiro-entry-popup" style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 12 }}>
        <label className="ui-field">
          <span>Direção</span>
          <select className="ui-input" name="direcao" value={direction} disabled={sending} onChange={(event) => setDirection(event.target.value as EntryDirection)}>
            <option value="in">Entrada</option>
            <option value="out">Saída</option>
          </select>
        </label>
        <label className="ui-field">
          <span>Valor (R$)</span>
          <input className="ui-input" name="valor" inputMode="decimal" value={amountText} disabled={sending} onChange={(event) => setAmountText(event.target.value)} placeholder="0,00" />
        </label>
        <label className="ui-field">
          <span>Data do lançamento</span>
          <input className="ui-input" name="data" type="date" value={date} disabled={sending} onChange={(event) => setDate(event.target.value)} />
        </label>
        <label className="ui-field">
          <span>Conta</span>
          <select className="ui-input" name="conta" value={accountId} disabled={sending} onChange={(event) => setAccountId(event.target.value)}>
            <option value="">Escolha a conta</option>
            {activeAccounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </select>
        </label>
        <label className="ui-field">
          <span>Meio de pagamento</span>
          <select className="ui-input" name="meio" value={method} disabled={sending} onChange={(event) => setMethod(event.target.value)}>
            {BAIXA_PAYMENT_METHODS.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <label className="ui-field">
          <span>Histórico bancário</span>
          <select className="ui-input" name="historico" value={financialCategoryId} disabled={sending || history.loading} onChange={(event) => setFinancialCategoryId(event.target.value)}>
            <option value="">Escolha o histórico</option>
            {history.items.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          {history.loading ? <small style={{ color: "#64748B" }}>Carregando históricos…</small> : null}
          {history.forbidden ? <small style={{ color: "#B91C1C" }}>Seu perfil não pode consultar os históricos.</small> : null}
          {history.error ? <small style={{ color: "#B91C1C" }}>{history.error}</small> : null}
          {!history.loading && !history.forbidden && !history.error && history.items.length === 0 ? (
            <small style={{ color: "#B45309" }}>Nenhum histórico ativo disponível.</small>
          ) : null}
        </label>
        <label className="ui-field" style={{ gridColumn: "1 / -1" }}>
          <span>Descrição</span>
          <input className="ui-input" name="descricao" value={description} maxLength={2000} disabled={sending} onChange={(event) => setDescription(event.target.value)} placeholder="Opcional" />
        </label>
        {error ? (
          <div className="ui-alert ui-alert--danger" role="alert" style={{ gridColumn: "1 / -1" }}>
            {error}
          </div>
        ) : null}
        <div className="pat-ab-detail-actions" style={{ gridColumn: "1 / -1", justifyContent: "flex-end" }}>
          <button type="button" className="pat-btn" onClick={onClose} disabled={sending}>
            Cancelar
          </button>
          <button type="submit" className="pat-btn pat-btn--primary" disabled={sending || history.loading}>
            {sending ? "Lançando…" : "Registrar lançamento"}
          </button>
        </div>
      </form>
    </Modal>
  );
}