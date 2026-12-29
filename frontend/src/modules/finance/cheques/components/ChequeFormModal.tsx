import { useMemo, useState, type CSSProperties, type ReactNode } from "react";

import type { FinancialAccount } from "../../accounts/financial-accounts.types";
import { formatMoneyInput, parseMoneyInput, titleOpenBalance } from "../../entries/useFinanceActions";
import { useFinancialTitles } from "../../titles/useFinancialTitles";
import { directionLabel } from "../cheque-actions";
import type { ChequeErrorField } from "../cheque-errors";
import { formatBRL } from "../../titles/financial-titles.adapter";
import { formatMoney } from "../cheque-cash-impact";
import type { Cheque, ChequeDirection, EditChequePayload, RegisterChequePayload } from "../cheques.types";

// B-SAN3-24 (24a) — registrar e editar cheque. REGISTRAR (`POST /cheques`): conta ativa, direção, número, banco, valor,
// a liquidação ("À vista" ou "Bom para" com data — F17), observações e título opcional (o servidor exige valor IGUAL ao saldo em aberto do título). EDITAR
// (`PATCH /cheques/:id`, só registrado): o servidor só altera número, banco, "bom para", observações e o 1º vínculo;
// valor, conta e direção ele ignora com 200 (N-04 da crítica r2), por isso aqui eles aparecem só para leitura e nunca vão
// no corpo. Cheque já vinculado não manda `title_id` (R-VINCULO (iv)): tirar ou trocar o título é do Financeiro.

const field: CSSProperties = { display: "grid", gap: 5, fontSize: 12, fontWeight: 700, color: "var(--tela-texto)" };
const input: CSSProperties = { font: "inherit", fontWeight: 400, fontSize: 13, border: "1px solid var(--tela-fio-forte)", borderRadius: 8, padding: "8px 10px", minHeight: 38 };

function FieldError({ text }: { readonly text: string | null }) {
  return text ? (
    <span role="alert" style={{ color: "var(--color-status-danger)", fontSize: 12, fontWeight: 700 }}>
      {text}
    </span>
  ) : null;
}

function Field({ label, children, error, name }: { readonly label: string; readonly children: ReactNode; readonly error?: string | null; readonly name?: string }) {
  return (
    <label style={field} data-campo={name}>
      {label}
      {children}
      <FieldError text={error ?? null} />
    </label>
  );
}

function ReadOnly({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div style={field}>
      {label}
      <span style={{ ...input, background: "var(--surface-panel-muted)", color: "var(--tela-texto-2)", display: "flex", alignItems: "center" }}>{value}</span>
    </div>
  );
}

/** "" = nada escolhido (cheque novo, ou antigo sem liquidação): a tela nunca presume "à vista". */
type Settlement = "" | "sight" | "date";

export type ChequeFormSubmit =
  | { readonly mode: "register"; readonly payload: RegisterChequePayload }
  | { readonly mode: "edit"; readonly chequeId: string; readonly payload: EditChequePayload };

export function ChequeFormModal({
  cheque,
  accounts,
  busy,
  message,
  field: errorField = null,
  onSubmit,
  onCancel,
}: {
  /** null = registrar; um cheque = editar. */
  readonly cheque: Cheque | null;
  readonly accounts: readonly FinancialAccount[];
  readonly busy: boolean;
  readonly message: string | null;
  /** Campo a que a recusa do servidor (`message`) se refere. */
  readonly field?: ChequeErrorField | null;
  readonly onSubmit: (submit: ChequeFormSubmit) => void;
  readonly onCancel: () => void;
}) {
  const editing = cheque !== null;
  const activeAccounts = accounts.filter((account) => account.active);
  const [accountId, setAccountId] = useState(cheque?.accountId ?? activeAccounts[0]?.id ?? "");
  const [direction, setDirection] = useState<ChequeDirection>(cheque?.direction ?? "received");
  const [number, setNumber] = useState(cheque?.chequeNumber ?? "");
  const [bank, setBank] = useState(cheque?.bank ?? "");
  const [amount, setAmount] = useState("");
  // Valor que a pessoa digitou não é trocado pela tela: o saldo do título aparece num aviso, com botão para aceitar.
  const [amountTyped, setAmountTyped] = useState(false);
  const [dueDate, setDueDate] = useState(cheque?.dueDate ?? "");
  const initialSettlement: Settlement = cheque?.isSight ? "sight" : cheque?.dueDate ? "date" : "";
  const [settlement, setSettlement] = useState<Settlement>(initialSettlement);
  const [notes, setNotes] = useState(cheque?.notes ?? "");
  const [titleId, setTitleId] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [settlementError, setSettlementError] = useState<string | null>(null);

  const linkable = !editing || cheque.titleId === null;
  const titleDirection = direction === "received" ? "receivable" : "payable";
  const titles = useFinancialTitles(titleDirection);
  const openTitles = useMemo(() => titles.items.filter((title) => title.status === "open" || title.status === "partially_paid"), [titles.items]);
  const chosenTitle = openTitles.find((title) => title.id === titleId);
  const chosenBalance = chosenTitle ? titleOpenBalance(chosenTitle) : null;
  const keptTypedAmount = !editing && amountTyped && chosenBalance !== null && parseMoneyInput(amount) !== chosenBalance;

  function chooseTitle(next: string) {
    setTitleId(next);
    const chosen = openTitles.find((title) => title.id === next);
    const balance = chosen ? titleOpenBalance(chosen) : null;
    if (!editing && !amountTyped) setAmount(balance === null ? "" : formatMoneyInput(balance));
  }

  const accountName = (id: string) => accounts.find((account) => account.id === id)?.name ?? "Conta não listada";

  function submit() {
    setLocalError(null);
    setSettlementError(null);
    if (number.trim() === "" || bank.trim() === "") return setLocalError("Informe o número e o banco do cheque.");
    if (settlement === "") return setSettlementError("Escolha À vista ou Bom para.");
    if (settlement === "date" && dueDate === "") return setSettlementError("Informe a data do Bom para.");
    if (editing) {
      // Edição manda SÓ o que mudou. A liquidação vai sempre aos pares: o servidor junta o que falta com o que está
      // gravado e recusaria "à vista" junto com a data antiga.
      const settlementChanged = settlement !== initialSettlement || (settlement === "date" && dueDate !== cheque.dueDate);
      const nextNotes = notes.trim() === "" ? null : notes.trim();
      const payload: EditChequePayload = {
        ...(number.trim() !== cheque.chequeNumber ? { cheque_number: number.trim() } : {}),
        ...(bank.trim() !== cheque.bank ? { bank: bank.trim() } : {}),
        ...(settlementChanged ? { is_sight: settlement === "sight", due_date: settlement === "date" ? dueDate : null } : {}),
        ...(nextNotes !== cheque.notes ? { notes: nextNotes } : {}),
        ...(linkable && titleId ? { title_id: titleId } : {}),
      };
      return onSubmit({ mode: "edit", chequeId: cheque.id, payload });
    }
    const value = parseMoneyInput(amount);
    if (!accountId) return setLocalError("Escolha a conta do cheque.");
    if (!Number.isFinite(value) || value <= 0) return setLocalError("Informe um valor maior que zero.");
    const payload: RegisterChequePayload = {
      account_id: accountId,
      direction,
      cheque_number: number.trim(),
      bank: bank.trim(),
      amount: value,
      ...(settlement === "sight" ? { is_sight: true as const } : { due_date: dueDate }),
      ...(notes.trim() ? { notes: notes.trim() } : {}),
      ...(titleId ? { title_id: titleId } : {}),
    };
    return onSubmit({ mode: "register", payload });
  }

  return (
    <form
      style={{ display: "grid", gap: 12, color: "var(--text-strong)" }}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 12, alignItems: "start" }}>
        {editing ? (
          <>
            <ReadOnly label="Conta" value={accountName(cheque.accountId)} />
            <ReadOnly label="Direção" value={directionLabel(cheque.direction)} />
          </>
        ) : (
          <>
            <Field label="Conta">
              <select style={input} value={accountId} onChange={(event) => setAccountId(event.currentTarget.value)}>
                {activeAccounts.length === 0 ? <option value="">Nenhuma conta ativa</option> : null}
                {activeAccounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Direção">
              <select
                style={input}
                value={direction}
                onChange={(event) => {
                  setDirection(event.currentTarget.value as ChequeDirection);
                  chooseTitle("");
                }}
              >
                <option value="received">A receber (recebido de cliente)</option>
                <option value="issued">A pagar (emitido a fornecedor)</option>
              </select>
            </Field>
          </>
        )}
        <Field label="Número do cheque" name="numero" error={errorField === "number" ? message : null}>
          <input style={input} name="cheque_number" aria-invalid={errorField === "number"} value={number} maxLength={40} onChange={(event) => setNumber(event.currentTarget.value)} />
        </Field>
        <Field label="Banco">
          <input style={input} name="bank" value={bank} maxLength={120} onChange={(event) => setBank(event.currentTarget.value)} />
        </Field>
        {editing ? (
          <ReadOnly label="Valor" value={formatMoney(cheque.amount)} />
        ) : (
          <Field label="Valor (R$)">
            <input style={input} name="amount" value={amount} inputMode="decimal" placeholder="0,00" onChange={(event) => { setAmount(event.currentTarget.value); setAmountTyped(event.currentTarget.value.trim() !== ""); }} />
          </Field>
        )}
        <fieldset data-campo="liquidacao" style={{ ...field, border: 0, margin: 0, padding: 0, alignContent: "start" }}>
          <legend style={{ padding: 0, marginBottom: 5 }}>Liquidação</legend>
          <div style={{ display: "flex", gap: 16, minHeight: 38, alignItems: "center" }}>
            {(
              [
                ["sight", "À vista"],
                ["date", "Bom para"],
              ] as const
            ).map(([value, label]) => (
              <label key={value} style={{ display: "inline-flex", gap: 6, alignItems: "center", fontWeight: 400, fontSize: 13 }}>
                <input
                  type="radio"
                  name="settlement"
                  value={value}
                  aria-required
                  checked={settlement === value}
                  onChange={() => {
                    setSettlement(value);
                    setSettlementError(null);
                  }}
                />
                {label}
              </label>
            ))}
          </div>
          <FieldError text={settlementError ?? (errorField === "settlement" ? message : null)} />
        </fieldset>
        {settlement === "date" ? (
          <Field label="Bom para (data)">
            <input style={input} type="date" name="due_date" aria-required value={dueDate} onChange={(event) => setDueDate(event.currentTarget.value)} />
          </Field>
        ) : null}
      </div>
      {linkable ? (
        <Field label="Título (opcional — o cheque baixa o título ao compensar)">
          <select
            style={input}
            name="title_id"
            value={titleId}
            onChange={(event) => chooseTitle(event.currentTarget.value)}
          >
            <option value="">Sem título</option>
            {openTitles.map((title) => (
              <option key={title.id} value={title.id}>
                {`${title.document ?? "sem documento"} · ${title.partyName} · em aberto ${formatBRL(titleOpenBalance(title))}`}
              </option>
            ))}
          </select>
        </Field>
      ) : (
        <ReadOnly label="Título" value="Vinculado — trocar ou tirar o título é feito no Financeiro" />
      )}
      {keptTypedAmount ? (
        <div className="pat-banner pat-banner--warning" role="status">
          <span>{`O valor digitado foi mantido. O saldo em aberto deste título é ${formatBRL(chosenBalance)}, e o cheque vinculado precisa ter esse valor.`}</span>
          <button
            type="button"
            className="pat-btn"
            onClick={() => {
              setAmount(formatMoneyInput(chosenBalance));
              setAmountTyped(false);
            }}
          >
            {`Usar ${formatBRL(chosenBalance)}`}
          </button>
        </div>
      ) : null}
      <Field label="Observações">
        <textarea style={{ ...input, resize: "vertical" }} rows={2} maxLength={2000} value={notes} onChange={(event) => setNotes(event.currentTarget.value)} />
      </Field>
      {editing ? <p style={{ margin: 0, fontSize: 12, color: "var(--tela-texto-3)" }}>Valor, conta e direção não mudam depois do registro.</p> : null}
      {localError || (message && !errorField) ? (
        <p role="alert" className="pat-banner pat-banner--error" style={{ margin: 0 }}>
          {localError ?? message}
        </p>
      ) : null}
      {/* Pregado no pé da janela: com a tela baixa o corpo rola, o botão fica à vista. */}
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, position: "sticky", bottom: 0, zIndex: 1, padding: "8px 0 2px", background: "var(--surface-panel)" }}>
        <button type="button" className="pat-btn" onClick={onCancel} disabled={busy}>
          Voltar
        </button>
        <button type="submit" className="pat-btn pat-btn--primary" disabled={busy}>
          {busy ? "Enviando…" : editing ? "Salvar alterações" : "Registrar cheque"}
        </button>
      </div>
    </form>
  );
}
