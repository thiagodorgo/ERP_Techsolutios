import { useState } from "react";

import { DenseTable } from "../../../components/dense-list";
import type { DenseColumn } from "../../../components/dense-list/types";
import { StatusPill } from "../../../components/patterns";
import { usePermissions } from "../../../providers/PermissionProvider";
import type { FinancialAccount } from "../accounts/financial-accounts.types";
import type { HistoryCategory } from "../classifications/financial-categories.types";
import { BAIXA_PAYMENT_METHODS, paymentMethodLabel } from "../entries/useFinanceActions";
import { formatBRL } from "../titles/financial-titles.adapter";
import type { BaixaPaymentMethod, FinancialTitle } from "../titles/financial-titles.types";
import { EMPTY_LINE, partsFor, splitRest, titleBalance, titleLabel } from "./settlement-batch.logic";
import type { CommonDraft, LineDraft, LineMode } from "./settlement-batch.types";

export type HistoryOptions = { readonly items: readonly HistoryCategory[]; readonly loading: boolean; readonly error: string | null; readonly forbidden: boolean };

function AccountSelect({ label, name, value, accounts, onChange }: { readonly label: string; readonly name: string; readonly value: string; readonly accounts: readonly FinancialAccount[]; readonly onChange: (value: string) => void }) {
  return (
    <label className="ui-field">
      <span>{label}</span>
      <select className="ui-input" name={name} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">Escolha a conta</option>
        {accounts.map((account) => (
          <option key={account.id} value={account.id}>
            {account.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function MethodSelect({ label, name, value, onChange }: { readonly label: string; readonly name: string; readonly value: BaixaPaymentMethod; readonly onChange: (value: BaixaPaymentMethod) => void }) {
  return (
    <label className="ui-field">
      <span>{label}</span>
      <select className="ui-input" name={name} value={value} onChange={(event) => onChange(event.target.value as BaixaPaymentMethod)}>
        {BAIXA_PAYMENT_METHODS.map((item) => (
          <option key={item.value} value={item.value}>
            {item.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Segundo passo: o meio de pagamento de todas as parcelas e, na linha aberta, o que foge dele. */
export function BaixaAgrupadaDistribuir({
  titles,
  lines,
  common,
  accounts,
  history,
  canCheque,
  incoming,
  onCommon,
  onLine,
}: {
  readonly titles: readonly FinancialTitle[];
  readonly lines: Readonly<Record<string, LineDraft>>;
  readonly common: CommonDraft;
  readonly accounts: readonly FinancialAccount[];
  readonly history: HistoryOptions;
  readonly canCheque: boolean;
  readonly incoming: boolean;
  readonly onCommon: (next: CommonDraft) => void;
  readonly onLine: (titleId: string, next: LineDraft) => void;
}) {
  const { can } = usePermissions();
  const [openId, setOpenId] = useState<string | null>(null);
  const lineOf = (title: FinancialTitle) => lines[title.id] ?? EMPTY_LINE;
  const howPaid = (title: FinancialTitle): string => {
    const line = lineOf(title);
    if (line.mode === "cheque") return "Cheque";
    if (line.mode === "dividir") return `${paymentMethodLabel(line.method)} + ${paymentMethodLabel(line.secondMethod)}`;
    return paymentMethodLabel(line.mode === "outro" ? line.method : common.method);
  };
  const columns: readonly DenseColumn<FinancialTitle>[] = [
    { key: "parcela", header: "PARCELA", width: "38%", render: titleLabel },
    { key: "saldo", header: "SALDO", width: "16%", align: "right", tabular: true, render: (title) => formatBRL(titleBalance(title)) },
    { key: "meio", header: "COMO PAGA", width: "20%", render: howPaid },
    {
      key: "situacao",
      header: "SITUAÇÃO",
      width: "26%",
      render: (title) => {
        const parts = partsFor(title, lineOf(title), common);
        return typeof parts === "string" ? (
          <StatusPill sm label={parts} bg="color-mix(in srgb, var(--color-status-warning) 12%, transparent)" fg="var(--color-status-warning)" />
        ) : (
          <StatusPill sm label="Pronta" bg="color-mix(in srgb, var(--color-status-success) 12%, transparent)" fg="var(--color-status-success)" />
        );
      },
    },
  ];

  return (
    <>
      <div className="baixa-agrupada__campos">
        <MethodSelect label="Meio de pagamento" name="meio" value={common.method} onChange={(method) => onCommon({ ...common, method })} />
        <AccountSelect label={incoming ? "Conta que recebeu" : "Conta de saída"} name="conta" value={common.accountId} accounts={accounts} onChange={(accountId) => onCommon({ ...common, accountId })} />
        {can("financial_categories:read") ? <label className="ui-field">
          <span>Histórico bancário</span>
          <select className="ui-input" name="historico" value={common.categoryId} disabled={history.loading} onChange={(event) => onCommon({ ...common, categoryId: event.target.value })}>
            <option value="">{history.loading ? "Carregando…" : "Escolha o histórico"}</option>
            {history.items.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          {history.forbidden ? <small>Seu perfil não pode consultar os históricos.</small> : history.error ? <small>{history.error}</small> : null}
        </label> : null}
        <label className="ui-field">
          <span>{incoming ? "Data do recebimento" : "Data do pagamento"}</span>
          <input className="ui-input" type="date" name="data" value={common.date} onChange={(event) => onCommon({ ...common, date: event.target.value })} />
        </label>
      </div>
      <p className="baixa-agrupada__nota">Vale para todas as parcelas. Para pagar uma delas de outro jeito, clique na linha.</p>
      {accounts.length === 0 ? <p className="ui-alert ui-alert--warning">Nenhuma conta ativa. Cadastre uma conta antes de registrar a baixa.</p> : null}
      <div className="baixa-agrupada__lista baixa-agrupada__lista--dividir">
        <DenseTable
          columns={columns}
          rows={titles}
          keyForRow={(title) => title.id}
          sort={null}
          onSort={() => undefined}
          onRowClick={(title) => setOpenId((current) => (current === title.id ? null : title.id))}
          expandedKey={openId}
          cellTitle={(title, key) => {
            if (key === "parcela") return titleLabel(title);
            const parts = key === "situacao" ? partsFor(title, lineOf(title), common) : null;
            return typeof parts === "string" ? parts : undefined;
          }}
          renderDetail={(title) => (
            <LinhaForm title={title} line={lineOf(title)} common={common} accounts={accounts} canCheque={canCheque} onChange={(next) => onLine(title.id, next)} />
          )}
        />
      </div>
    </>
  );
}

function LinhaForm({
  title,
  line,
  common,
  accounts,
  canCheque,
  onChange,
}: {
  readonly title: FinancialTitle;
  readonly line: LineDraft;
  readonly common: CommonDraft;
  readonly accounts: readonly FinancialAccount[];
  readonly canCheque: boolean;
  readonly onChange: (next: LineDraft) => void;
}) {
  const parts = partsFor(title, line, common);
  const rest = line.mode === "dividir" ? splitRest(titleBalance(title), line) : null;
  const changeMode = (mode: LineMode) => onChange({ ...line, mode, accountId: line.accountId || common.accountId, secondAccountId: line.secondAccountId || common.accountId });
  return (
    <div className="baixa-agrupada__campos">
      <label className="ui-field">
        <span>Como esta parcela é paga</span>
        <select className="ui-input" name="modo" value={line.mode} onChange={(event) => changeMode(event.target.value as LineMode)}>
          <option value="padrao">Igual às outras</option>
          <option value="outro">Outro meio ou conta</option>
          <option value="dividir">Dividir em dois meios</option>
          {canCheque ? <option value="cheque">Um cheque</option> : null}
        </select>
      </label>

      {line.mode === "outro" ? (
        <>
          <MethodSelect label="Meio de pagamento" name="meio-1" value={line.method} onChange={(method) => onChange({ ...line, method })} />
          <AccountSelect label="Conta" name="conta-1" value={line.accountId} accounts={accounts} onChange={(accountId) => onChange({ ...line, accountId })} />
        </>
      ) : null}

      {line.mode === "dividir" ? (
        <>
          <label className="ui-field">
            <span>Primeiro valor (R$)</span>
            <input className="ui-input" name="valor-1" inputMode="decimal" placeholder="0,00" value={line.firstText} onChange={(event) => onChange({ ...line, firstText: event.target.value })} />
          </label>
          <MethodSelect label="Primeiro meio" name="meio-1" value={line.method} onChange={(method) => onChange({ ...line, method })} />
          <AccountSelect label="Primeira conta" name="conta-1" value={line.accountId} accounts={accounts} onChange={(accountId) => onChange({ ...line, accountId })} />
          <div className="ui-field baixa-agrupada__resto">
            <span>Restante da parcela</span>
            <output>{rest === null ? "—" : formatBRL(rest)}</output>
          </div>
          <MethodSelect label="Segundo meio" name="meio-2" value={line.secondMethod} onChange={(secondMethod) => onChange({ ...line, secondMethod })} />
          <AccountSelect label="Segunda conta" name="conta-2" value={line.secondAccountId} accounts={accounts} onChange={(secondAccountId) => onChange({ ...line, secondAccountId })} />
        </>
      ) : null}

      {line.mode === "cheque" ? (
        <>
          <label className="ui-field">
            <span>Número do cheque</span>
            <input className="ui-input" name="cheque-numero" maxLength={40} value={line.chequeNumber} onChange={(event) => onChange({ ...line, chequeNumber: event.target.value })} />
          </label>
          <label className="ui-field">
            <span>Banco</span>
            <input className="ui-input" name="cheque-banco" maxLength={120} value={line.bank} onChange={(event) => onChange({ ...line, bank: event.target.value })} />
          </label>
          <AccountSelect label="Conta do cheque" name="cheque-conta" value={line.accountId} accounts={accounts} onChange={(accountId) => onChange({ ...line, accountId })} />
          <label className="ui-field">
            <span>Liquidação</span>
            <select className="ui-input" name="cheque-liquidacao" value={line.settlement} onChange={(event) => onChange({ ...line, settlement: event.target.value as LineDraft["settlement"] })}>
              <option value="">Escolha</option>
              <option value="sight">À vista</option>
              <option value="date">Bom para</option>
            </select>
          </label>
          {line.settlement === "date" ? (
            <label className="ui-field">
              <span>Bom para (data)</span>
              <input className="ui-input" type="date" name="cheque-data" value={line.dueDate} onChange={(event) => onChange({ ...line, dueDate: event.target.value })} />
            </label>
          ) : null}
          <p className="baixa-agrupada__nota baixa-agrupada__inteira">O cheque cobre a parcela inteira. A parcela só é baixada quando ele compensar.</p>
        </>
      ) : null}
      {typeof parts === "string" ? <p className="baixa-agrupada__nota baixa-agrupada__inteira">{`${parts}.`}</p> : null}
    </div>
  );
}
