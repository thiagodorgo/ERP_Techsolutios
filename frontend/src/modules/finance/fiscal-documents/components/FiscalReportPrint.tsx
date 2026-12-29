import { CELL, FinancePrintPortal, HEAD, MONEY, TABLE } from "../../accounts/AccountStatementPrint";
import { BranchLetterhead } from "../../../registry/branches/components/BranchLetterhead";
import { FISCAL_REPORT_AMOUNT_COLUMN } from "../fiscal-report";
import type { FiscalReportPrint as Print } from "../useFiscalReport";

// B-LEG-M07-07 (07b) — a folha A4 do relatório da lista. Só desenha a folha pronta: a planilha usa a mesma.

const cell = (index: number) => (index === FISCAL_REPORT_AMOUNT_COLUMN ? MONEY : CELL);

export function FiscalReportPrint({ sheet, logoUrl }: Print) {
  return (
    <section aria-label={sheet.title}>
      <BranchLetterhead state={{ status: "idle" }} fallbackName={sheet.organizationName} printLogo={logoUrl ? { status: "ready", logoUrl } : { status: "unavailable" }} />
      <h1 style={{ fontSize: 16, margin: "8px 0 6px" }}>{sheet.title}</h1>
      {sheet.scope.map(([label, value]) => (
        <p key={label} data-recorte="" style={{ fontSize: 11, margin: "0 0 2px" }}>{`${label}: ${value}`}</p>
      ))}
      <table style={{ ...TABLE, marginTop: 10 }}>
        <thead>
          <tr>
            {sheet.columns.map((column, index) => (
              <th key={column} style={{ ...cell(index), ...HEAD }}>{column}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sheet.rows.map((row, line) => (
            <tr key={line}>
              {row.map((value, index) => (
                <td key={index} style={cell(index)}>{value}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {sheet.totals.map(([label, value]) => (
        <p key={label} data-total="" style={{ fontSize: 11, margin: "0 0 2px", fontWeight: 700 }}>{`${label}: ${value}`}</p>
      ))}
    </section>
  );
}

export function FiscalReportPrintPortal({ onDone, ...print }: Print & { readonly onDone: () => void }) {
  return (
    <FinancePrintPortal name="fiscal-report" onDone={onDone}>
      <FiscalReportPrint {...print} />
    </FinancePrintPortal>
  );
}
