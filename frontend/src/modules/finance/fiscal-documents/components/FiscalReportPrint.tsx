import { FinancePrintPortal } from "../../accounts/FinancePrintPortal";
import { BranchLetterhead } from "../../../registry/branches/components/BranchLetterhead";
import { FISCAL_REPORT_AMOUNT_COLUMN } from "../fiscal-report";
import type { FiscalReportPrint as Print } from "../useFiscalReport";

// B-LEG-M07-07 (07b) — a folha A4 do relatório da lista. Só desenha a folha pronta: a planilha usa a mesma.

function cellClass(index: number): string {
  return index === FISCAL_REPORT_AMOUNT_COLUMN ? "financeiro-impresso__celula financeiro-impresso__valor" : "financeiro-impresso__celula";
}

export function FiscalReportPrint({ sheet, logoUrl }: Print) {
  return (
    <section aria-label={sheet.title}>
      <BranchLetterhead state={{ status: "idle" }} fallbackName={sheet.organizationName} printLogo={logoUrl ? { status: "ready", logoUrl } : { status: "unavailable" }} />
      <h1 style={{ fontSize: 16, margin: "8px 0 6px" }}>{sheet.title}</h1>
      {sheet.scope.map(([label, value]) => (
        <p key={label} data-recorte="" style={{ fontSize: 11, margin: "0 0 2px" }}>{`${label}: ${value}`}</p>
      ))}
      <table className="financeiro-impresso__tabela financeiro-impresso__tabela--fiscal">
        <thead>
          <tr>
            {sheet.columns.map((column, index) => (
              <th key={column} className={cellClass(index) + " financeiro-impresso__cabecalho"}>{column}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sheet.rows.map((row, line) => (
            <tr key={line}>
              {row.map((value, index) => (
                <td key={index} className={cellClass(index)}>{value}</td>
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
