import { useRef, useState, type FormEvent } from "react";

import { Modal } from "../../../../components/ui";
import { ApiError } from "../../../../services/api/client";
import { financeErrorMessage, financeErrorReason } from "../../entries/finance-errors";
import { formatMoneyInput, parseMoneyInput } from "../../entries/useFinanceActions";
import type { CreateFinancialAccountPayload, FinancialAccount, FinancialAccountKind, UpdateFinancialAccountPayload } from "../financial-accounts.types";

// B-SAN3-12b — cadastro de CONTA (POST /financial-accounts, `financial_accounts:create`). Só BRL (o servidor decide a
// moeda). Saldo inicial opcional; vazio não é enviado. Erro do servidor vira mensagem PT-BR; a janela só fecha no sucesso.
// Conta BANCÁRIA só nasce com banco, agência e número (o servidor recusa com `creation_requirement_missing` e aponta o
// campo). Caixa e carteira não têm esses campos.
// B-LEG-M04-07 (07d) — com `editing`, a mesma janela EDITA a conta (PATCH, `financial_accounts:update`) e envia só o que
// mudou. O saldo inicial de conta com movimento é travado pelo servidor.

type Field = "nome" | "banco" | "agencia" | "numero" | "saldo_inicial";

const SERVER_FIELD: Readonly<Record<string, "banco" | "agencia" | "numero">> = { bank: "banco", agency: "agencia", number: "numero" };

const MISSING = {
  banco: "Informe o banco.",
  agencia: "Informe a agência.",
  numero: "Informe o número da conta.",
} as const;

/** Só o que a pessoa mudou em relação à conta lida do servidor. */
function changesOf(account: FinancialAccount, next: CreateFinancialAccountPayload): UpdateFinancialAccountPayload {
  const current: Required<CreateFinancialAccountPayload> = {
    name: account.name,
    kind: account.kind,
    bank_name: account.bankName ?? "",
    agency: account.agency ?? "",
    account_number: account.accountNumber ?? "",
    opening_balance: account.openingBalance,
  };
  return Object.fromEntries(Object.entries(next).filter(([field, value]) => value !== current[field as keyof typeof current]));
}

export function NovaContaModal({
  editing,
  onClose,
  onCreate,
  onUpdate,
  onCreated,
}: {
  readonly editing?: FinancialAccount;
  readonly onClose: () => void;
  readonly onUpdate?: (patch: UpdateFinancialAccountPayload) => Promise<FinancialAccount>;
  readonly onCreate?: (payload: CreateFinancialAccountPayload) => Promise<FinancialAccount>;
  readonly onCreated: (account: FinancialAccount) => void;
}) {
  const [name, setName] = useState(editing?.name ?? "");
  const [kind, setKind] = useState<FinancialAccountKind>(editing?.kind ?? "bank");
  const [bank, setBank] = useState(editing?.bankName ?? "");
  const [agency, setAgency] = useState(editing?.agency ?? "");
  const [number, setNumber] = useState(editing?.accountNumber ?? "");
  const [opening, setOpening] = useState(editing ? formatMoneyInput(editing.openingBalance) : "");
  const inFlight = useRef(false);
  const title = editing ? "Editar conta" : "Nova conta";
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<Field, string>>>({});
  const isBank = kind === "bank";

  function typed(field: Field, set: (value: string) => void) {
    return (event: { target: { value: string } }) => {
      set(event.target.value);
      setFieldErrors((current) => ({ ...current, [field]: undefined }));
    };
  }

  function invalid(field: Field) {
    return fieldErrors[field] ? { "aria-invalid": true, "aria-describedby": `conta-erro-${field}` } : {};
  }

  function fieldError(field: Field) {
    const message = fieldErrors[field];
    return message ? (
      <small id={`conta-erro-${field}`} role="alert">
        {message}
      </small>
    ) : null;
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    const trimmed = name.trim();
    const bankData = { bank_name: bank.trim(), agency: agency.trim(), account_number: number.trim() };
    const openingValue = opening.trim() === "" ? undefined : parseMoneyInput(opening);
    const found: Partial<Record<Field, string>> = {};
    if (!trimmed) found.nome = "Dê um nome à conta.";
    if (isBank && !bankData.bank_name) found.banco = MISSING.banco;
    if (isBank && !bankData.agency) found.agencia = MISSING.agencia;
    if (isBank && !bankData.account_number) found.numero = MISSING.numero;
    if (openingValue !== undefined && !(Number.isFinite(openingValue) && openingValue >= 0)) {
      found.saldo_inicial = "O saldo inicial precisa ser um valor igual ou maior que zero.";
    }
    setError(null);
    setFieldErrors(found);
    if (Object.keys(found).length > 0) return;
    const payload: CreateFinancialAccountPayload = {
      name: trimmed,
      kind,
      ...(isBank ? bankData : {}),
      ...(openingValue !== undefined ? { opening_balance: openingValue } : {}),
    };
    const patch = editing ? changesOf(editing, payload) : null;
    if (patch && Object.keys(patch).length === 0) {
      setError("Nada mudou nesta conta. Altere um campo para salvar.");
      return;
    }
    inFlight.current = true;
    setSending(true);
    try {
      const account = patch ? await onUpdate?.(patch) : await onCreate?.(payload);
      if (account) onCreated(account);
    } catch (caught) {
      const reason = caught instanceof ApiError ? caught.reason : undefined;
      const target = reason === "creation_requirement_missing" ? SERVER_FIELD[(caught as ApiError).field ?? ""] : undefined;
      if (reason === "account_has_movements") setFieldErrors({ saldo_inicial: "Esta conta já tem lançamentos: o saldo inicial não muda mais. Corrija com um lançamento avulso." });
      else if (target && isBank) setFieldErrors({ [target]: MISSING[target] });
      else if (financeErrorReason(caught) === "duplicate_account") setFieldErrors({ nome: financeErrorMessage(caught) });
      else setError(financeErrorMessage(caught));
      setSending(false);
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <Modal title={title} size="lg" open onClose={onClose}>
      <form onSubmit={submit} aria-label={title} className="conta-janela" noValidate>
        <div className="conta-janela__campos">
          <label className="ui-field conta-janela__dobro">
            <span>Nome da conta *</span>
            <input className="ui-input" name="nome" value={name} maxLength={160} required {...invalid("nome")} onChange={typed("nome", setName)} placeholder="Ex.: Conta movimento" />
            {fieldError("nome")}
          </label>
          <label className="ui-field">
            <span>Tipo</span>
            <select
              className="ui-input"
              name="tipo"
              value={kind}
              onChange={(event) => {
                setKind(event.target.value as FinancialAccountKind);
                setFieldErrors({});
                setError(null);
              }}
            >
              <option value="bank">Conta bancária</option>
              <option value="cash">Caixa</option>
              <option value="wallet">Carteira digital</option>
            </select>
          </label>
          {isBank ? (
            <>
              <label className="ui-field">
                <span>Banco *</span>
                <input className="ui-input" name="banco" value={bank} maxLength={120} required {...invalid("banco")} onChange={typed("banco", setBank)} placeholder="Ex.: Banco do Brasil" />
                {fieldError("banco")}
              </label>
              <label className="ui-field">
                <span>Agência *</span>
                <input className="ui-input" name="agencia" value={agency} maxLength={20} required {...invalid("agencia")} onChange={typed("agencia", setAgency)} placeholder="Ex.: 1234-5" />
                {fieldError("agencia")}
              </label>
              <label className="ui-field">
                <span>Número da conta *</span>
                <input className="ui-input" name="numero" value={number} maxLength={40} required {...invalid("numero")} onChange={typed("numero", setNumber)} placeholder="Ex.: 98765-4" />
                {fieldError("numero")}
              </label>
            </>
          ) : null}
          <label className="ui-field">
            <span>{editing ? "Saldo inicial" : "Saldo inicial (opcional)"}</span>
            <input className="ui-input" name="saldo_inicial" inputMode="decimal" value={opening} {...invalid("saldo_inicial")} onChange={typed("saldo_inicial", setOpening)} placeholder="0,00" />
            {fieldError("saldo_inicial")}
          </label>
        </div>
        {error ? (
          <div className="ui-alert ui-alert--danger" role="alert">
            {error}
          </div>
        ) : null}
        <div className="pat-ab-detail-actions conta-janela__acoes">
          <button type="button" className="pat-btn" onClick={onClose} disabled={sending}>
            Cancelar
          </button>
          <button type="submit" className="pat-btn pat-btn--primary" disabled={sending}>
            {editing ? (sending ? "Salvando…" : "Salvar alterações") : sending ? "Cadastrando…" : "Cadastrar conta"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
