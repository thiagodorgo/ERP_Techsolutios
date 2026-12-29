import React from "react";

import { CELL, FinancePrintPortal, HEAD, TABLE } from "../../finance/accounts/AccountStatementPrint";
import { BranchLetterhead } from "../../registry/branches/components/BranchLetterhead";
import type { FinancialSheet } from "../financial-report.print";

// Folha larga (até oito colunas): paisagem. A regra vem depois da do portal, e por isso vale.
const PAGE_STYLE = "@page { size: A4 landscape; margin: 10mm; }";

export function FinancialReportPrint({ sheet, logoUrl }: { readonly sheet: FinancialSheet; readonly logoUrl: string | null }) {
  const cell = (align?: "right" | "center"): React.CSSProperties => (align ? { ...CELL, textAlign: align, ...(align === "right" ? { whiteSpace: "nowrap" } : {}) } : CELL);
  return (
    <section aria-label={sheet.title}>
      <style>{PAGE_STYLE}</style>
      <BranchLetterhead state={{ status: "idle" }} fallbackName={sheet.organizationName} printLogo={logoUrl ? { status: "ready", logoUrl } : { status: "unavailable" }} />
      <p style={{ fontSize: 10, margin: 0, textAlign: "right" }}>{sheet.issuedAt}</p>
      <h1 style={{ fontSize: 16, margin: "0 0 6px" }}>{sheet.title}</h1>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 16px", fontSize: 10, marginBottom: 8 }}>
        {sheet.filters.map(([label, value]) => <span key={label} data-recorte="">{`${label}: ${value}`}</span>)}
      </div>
      <table style={TABLE}>
        <thead><tr>{sheet.columns.map((column) => <th key={column.label} scope="col" style={{ ...cell(column.align), ...HEAD }}>{column.label}</th>)}</tr></thead>
        <tbody>
          {sheet.rows.map((row) => <tr key={row.id}>{row.cells.map((value, index) => <td key={sheet.columns[index]!.label} style={cell(sheet.columns[index]!.align)}>{value}</td>)}</tr>)}
        </tbody>
      </table>
      {sheet.pendingReviewCount > 0 ? <p style={{ fontSize: 11, margin: "0 0 8px" }}>{`Pendentes de conferência: ${sheet.pendingReviewCount}`}</p> : null}
      <table style={{ ...TABLE, width: "auto", marginLeft: "auto" }}>
        <thead><tr><th scope="col" colSpan={2} style={{ ...CELL, ...HEAD }}>Totais</th></tr></thead>
        <tbody>
          <tr><td style={CELL}>Registros:</td><td style={cell("right")}>{sheet.count.toLocaleString("pt-BR")}</td></tr>
          <tr><td style={CELL}>Total:</td><td style={cell("right")}>{sheet.total}</td></tr>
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
