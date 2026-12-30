import React from "react";

import { FinancePrintPortal } from "../../finance/accounts/FinancePrintPortal";
import type { FinancialSheet } from "../financial-report.print";

// Folha larga (até oito colunas): paisagem. A regra vem depois da do portal, e por isso vale.
// Papel: borda na cor do texto, para sair igual em qualquer tema da tela.
const SHEET_CSS = `
@page { size: A4 landscape; margin: 10mm; }
.financial-print { font-size: 10px; }
.financial-print header { display: flex; align-items: center; gap: 12px; }
.financial-print header img { max-width: 120px; max-height: 48px; object-fit: contain; }
.financial-print header p { margin: 0; font-weight: 700; font-size: 12px; }
.financial-print .emitido { margin: 0 0 0 auto; font-weight: 400; font-size: 10px; }
.financial-print h1 { font-size: 16px; margin: 4px 0 6px; }
.financial-print .recorte { display: grid; grid-template-columns: 1fr 1fr; gap: 0 16px; margin-bottom: 8px; }
.financial-print table { width: 100%; border-collapse: collapse; margin-bottom: 12px; }
.financial-print th, .financial-print td { border: 1px solid currentColor; padding: 3px 5px; text-align: left; vertical-align: top; }
.financial-print .right { text-align: right; white-space: nowrap; }
.financial-print .center { text-align: center; }
.financial-print .totais { width: auto; margin-left: auto; }
`;

export function FinancialReportPrint({ sheet, logoUrl }: { readonly sheet: FinancialSheet; readonly logoUrl: string | null }) {
  return (
    <section className="financial-print" aria-label={sheet.title}>
      <style>{SHEET_CSS}</style>
      <header>
        {logoUrl ? <img src={logoUrl} alt="Logo do emitente" /> : null}
        <p>{sheet.organizationName}</p>
        <p className="emitido">{sheet.issuedAt}</p>
      </header>
      <h1>{sheet.title}</h1>
      <div className="recorte">
        {sheet.filters.map(([label, value]) => <span key={label} data-recorte="">{`${label}: ${value}`}</span>)}
      </div>
      <table>
        <thead><tr>{sheet.columns.map((column) => <th key={column.label} scope="col" className={column.align}>{column.label}</th>)}</tr></thead>
        <tbody>
          {sheet.rows.map((row) => <tr key={row.id}>{row.cells.map((value, index) => <td key={sheet.columns[index]!.label} className={sheet.columns[index]!.align}>{value}</td>)}</tr>)}
        </tbody>
      </table>
      {sheet.pendingReviewCount > 0 ? <p>{`Pendentes de conferência: ${sheet.pendingReviewCount}`}</p> : null}
      <table className="totais">
        <thead><tr><th scope="col" colSpan={2}>Totais</th></tr></thead>
        <tbody>
          <tr><td>Registros:</td><td className="right">{sheet.count.toLocaleString("pt-BR")}</td></tr>
          <tr><td>Total:</td><td className="right">{sheet.total}</td></tr>
        </tbody>
      </table>
    </section>
  );
}

export function FinancialReportPrintPortal({ onDone, ...doc }: { readonly sheet: FinancialSheet; readonly logoUrl: string | null; readonly onDone: () => void }) {
  return (
    <FinancePrintPortal name="financial-report" onDone={onDone}>
      <FinancialReportPrint {...doc} />
    </FinancePrintPortal>
  );
}
