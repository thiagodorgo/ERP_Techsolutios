import { useState, type FormEvent } from "react";

import type { FinancialAccount } from "../../accounts/financial-accounts.types";
import type { FinancialTitle, PatchFinancialTitlePayload } from "../../titles/financial-titles.types";
import { financeErrorMessage } from "../finance-errors";
import { formatMoneyInput, parseMoneyInput } from "../useFinanceActions";

// B-J4-FINANCEIRO-DIA — edição INLINE de um título ABERTO no detalhe (sem modal; D-PADRAO-BLOCOS-CLICAVEIS e, por ser
// inline e não modal, fora do D-POPUP-PAISAGEM). O corpo viaja SÓ com os campos editáveis (M-05, lista fechada):
// party_name / document / category / description / amount / due_date / account_id. Os imutáveis
// (status/paid_amount/competencia/direction/party_type) NUNCA vão no corpo — nem o front os envia, nem o serviço
// `buildPatchFinancialTitlePayload` os deixa passar. O servidor recusa título pago/abatido (422), e o TitleDetail só
// abre este editor quando `canUpdate && !terminal`.

export function EditTitleForm({
  title,
  accounts,
  updateTitle,
  onDone,
  onClose,
}: {
  readonly title: FinancialTitle;
  readonly accounts: readonly FinancialAccount[];
  readonly updateTitle: (titleId: string, patch: PatchFinancialTitlePayload) => Promise<FinancialTitle>;
  readonly onDone: (updated: FinancialTitle) => void;
  readonly onClose: () => void;
}) {
  const receivable = title.direction === "receivable";
  const activeAccounts = accounts.filter((account) => account.active);
  const [partyName, setPartyName] = useState(title.partyName);
  const [document, setDocument] = useState(title.document ?? "");
  const [category, setCategory] = useState(title.category ?? "");
  const [description, setDescription] = useState(title.description ?? "");
  const [amountText, setAmountText] = useState(() => formatMoneyInput(title.amount));
  const [dueDate, setDueDate] = useState(() => (title.dueDate ? title.dueDate.slice(0, 10) : ""));
  const [accountId, setAccountId] = useState(title.accountId ?? "");
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  // A conta atual pode estar inativa: preservo-a como opção para não perder o vínculo já gravado.
  const accountOptions = activeAccounts;
  const hasMissingCurrentAccount = title.accountId && !activeAccounts.some((account) => account.id === title.accountId);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending) return;
    const amount = parseMoneyInput(amountText);
    if (!Number.isFinite(amount)) {
      setMessage("Informe um valor válido para o título.");
      return;
    }
    setSending(true);
    setMessage(null);
    try {
      // B-LEG-M04-07 — vai só o que mudou: um campo que a tela não mexeu nunca é apagado nem regravado.
      const before = title.dueDate.slice(0, 10);
      const patch: PatchFinancialTitlePayload = {
        ...(partyName.trim() && partyName.trim() !== title.partyName ? { party_name: partyName.trim() } : {}),
        ...((document.trim() || null) !== title.document ? { document: document.trim() || null } : {}),
        ...((category.trim() || null) !== title.category ? { category: category.trim() || null } : {}),
        ...((description.trim() || null) !== title.description ? { description: description.trim() || null } : {}),
        ...(amount !== title.amount ? { amount } : {}),
        ...(dueDate && dueDate !== before ? { due_date: dueDate } : {}),
        ...((accountId || null) !== title.accountId ? { account_id: accountId || null } : {}),
      };
      onDone(Object.keys(patch).length > 0 ? await updateTitle(title.id, patch) : title);
    } catch (error) {
      setMessage(financeErrorMessage(error));
    } finally {
      setSending(false);
    }
  }

  return (
    <form onSubmit={submit} aria-label={receivable ? "Editar título a receber" : "Editar título a pagar"} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 12 }}>
        <label className="ui-field">
          <span>{receivable ? "Cliente" : "Fornecedor"}</span>
          <input className="ui-input" name="party_name" value={partyName} disabled={sending} onChange={(event) => setPartyName(event.target.value)} />
        </label>
        <label className="ui-field">
          <span>Documento</span>
          <input className="ui-input" name="document" value={document} disabled={sending} onChange={(event) => setDocument(event.target.value)} />
        </label>
        <label className="ui-field">
          <span>Categoria</span>
          <input className="ui-input" name="category" value={category} disabled={sending} onChange={(event) => setCategory(event.target.value)} />
        </label>
        <label className="ui-field">
          <span>Conta</span>
          <select className="ui-input" name="account_id" value={accountId} disabled={sending} onChange={(event) => setAccountId(event.target.value)}>
            {title.accountId ? null : <option value="">Sem conta</option>}
            {accountOptions.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
            {hasMissingCurrentAccount ? <option value={title.accountId as string}>{`${accounts.find((account) => account.id === title.accountId)?.name ?? "Conta atual"} (inativa)`}</option> : null}
          </select>
        </label>
        <label className="ui-field">
          <span>Valor (R$)</span>
          <input className="ui-input" name="amount" inputMode="decimal" value={amountText} disabled={sending} onChange={(event) => setAmountText(event.target.value)} />
        </label>
        <label className="ui-field">
          <span>Vencimento</span>
          <input className="ui-input" name="due_date" type="date" value={dueDate} disabled={sending} onChange={(event) => setDueDate(event.target.value)} />
        </label>
      </div>
      <label className="ui-field">
        <span>Descrição</span>
        <input className="ui-input" name="description" value={description} disabled={sending} onChange={(event) => setDescription(event.target.value)} />
      </label>
      {message ? (
        <div className="ui-alert ui-alert--danger" role="alert">
          {message}
        </div>
      ) : null}
      <div className="pat-ab-detail-actions" style={{ justifyContent: "flex-end" }}>
        <button type="button" className="pat-btn" onClick={onClose} disabled={sending}>
          Cancelar
        </button>
        <button type="submit" className="pat-btn pat-btn--primary" disabled={sending}>
          {sending ? "Salvando…" : "Salvar título"}
        </button>
      </div>
    </form>
  );
}