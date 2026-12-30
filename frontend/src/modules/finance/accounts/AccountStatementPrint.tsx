import { type CSSProperties } from "react";

import { saoPauloDay } from "../../../lib/sao-paulo-day";
import { paymentMethodLabel } from "../entries/useFinanceActions";
import { formatBRL } from "../titles/financial-titles.adapter";
import { FinancePrintPortal } from "./FinancePrintPortal";
import type { AccountStatement } from "./account-statement.service";
import { entryText } from "./account-statement.text";

// B-LEG-M04-07 (07d) — a folha do extrato. Mesmo mecanismo do dossiê e do relatório de ajustes: portal `.dossie-print` no
// corpo da página, com a classe `dossie-printing` enquanto imprime.

export type StatementDocument = {
  readonly organizationName: string;
  readonly statement: AccountStatement;
  /** O recorte escrito por extenso: período e filtros. */
  readonly scope: string;
};

export const TABLE: CSSProperties = { width: "100%", borderCollapse: "collapse", fontSize: 10, marginBottom: 12 };
export const CELL: CSSProperties = { border: "1px solid currentColor", padding: "3px 5px", textAlign: "left", verticalAlign: "top" };
export const MONEY: CSSProperties = { ...CELL, width: "13%", textAlign: "right", whiteSpace: "nowrap" };
export const HEAD: CSSProperties = { fontWeight: 700 };

const civil = (iso: string) => (saoPauloDay(iso) ?? "").split("-").reverse().join("/");

export function AccountStatementPrint({ organizationName, statement, scope }: StatementDocument) {
  return (
    <section aria-label="Extrato da conta">
      {organizationName ? <p style={{ fontSize: 12, fontWeight: 700, margin: "0 0 2px" }}>{organizationName}</p> : null}
      <h1 style={{ fontSize: 16, margin: "0 0 4px" }}>{`Extrato da conta: ${statement.account.name}`}</h1>
      <p style={{ fontSize: 11, margin: "0 0 10px" }}>{scope}</p>
      <table style={TABLE}>
        <thead>
          <tr>
            <th style={{ ...CELL, ...HEAD }}>Data</th>
            <th style={{ ...CELL, ...HEAD }}>Lançamento</th>
            <th style={{ ...CELL, ...HEAD }}>Meio</th>
            <th style={{ ...MONEY, ...HEAD }}>Entrada</th>
            <th style={{ ...MONEY, ...HEAD }}>Saída</th>
            {statement.consolidated ? <th style={{ ...MONEY, ...HEAD }}>Saldo</th> : null}
          </tr>
        </thead>
        <tbody>
          {statement.rows.map(({ entry, balanceAfter }) => (
            <tr key={entry.id}>
              <td style={{ ...CELL, whiteSpace: "nowrap" }}>{civil(entry.occurredAt)}</td>
              <td style={CELL}>{entryText(entry)}</td>
              <td style={CELL}>{paymentMethodLabel(entry.paymentMethod)}</td>
              <td style={MONEY}>{entry.direction === "in" ? formatBRL(entry.amount) : ""}</td>
              <td style={MONEY}>{entry.direction === "out" ? formatBRL(entry.amount) : ""}</td>
              {balanceAfter === null ? null : <td style={MONEY}>{formatBRL(balanceAfter)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {statement.totals ? (
        <p style={{ fontSize: 11 }}>
          {`Entradas: ${formatBRL(statement.totals.inflow)} · Saídas: ${formatBRL(statement.totals.outflow)} · Resultado: ${formatBRL(statement.totals.net)}`}
        </p>
      ) : null}
      {statement.accountBalance === null ? null : <p style={{ fontSize: 11 }}><strong>{`Saldo atual da conta: ${formatBRL(statement.accountBalance)}`}</strong></p>}
    </section>
  );
}

export function AccountStatementPrintPortal({ onDone, ...doc }: StatementDocument & { readonly onDone: () => void }) {
  return (
    <FinancePrintPortal name="account-statement" onDone={onDone}>
      <AccountStatementPrint {...doc} />
    </FinancePrintPortal>
  );
}

export { FinancePrintPortal };
