import React, { useEffect } from "react";
import { createPortal } from "react-dom";

import {
  countLabel,
  describePeriod,
  formatAdjustmentDate,
  formatAdjustmentTime,
  groupByCollaborator,
  type FinancialAdjustment,
} from "../financial-adjustments";

export type FinancialAdjustmentsDocument = {
  readonly organizationName: string;
  readonly from: string;
  readonly to: string;
  /** Nome da pessoa escolhida no filtro; nulo = todas. */
  readonly collaborator: string | null;
  readonly rows: readonly FinancialAdjustment[];
};

const TABLE: React.CSSProperties = { width: "100%", borderCollapse: "collapse", fontSize: 10, marginBottom: 12 };
// Papel: borda na cor do texto (sem hex fora de token), como nos demais relatórios impressos.
const CELL: React.CSSProperties = { border: "1px solid currentColor", padding: "3px 5px", textAlign: "left", verticalAlign: "top" };
const NARROW: React.CSSProperties = { ...CELL, width: "11%", whiteSpace: "nowrap" };
const HEAD: React.CSSProperties = { ...CELL, fontWeight: 700 };

export function FinancialAdjustmentsPrint({ organizationName, from, to, collaborator, rows }: FinancialAdjustmentsDocument) {
  const groups = groupByCollaborator(rows);
  return (
    <section aria-label="Relatório de exclusões, estornos e cancelamentos">
      {organizationName ? <p style={{ fontSize: 12, fontWeight: 700, margin: "0 0 2px" }}>{organizationName}</p> : null}
      <h1 style={{ fontSize: 16, margin: "0 0 4px" }}>Relatório de exclusões, estornos e cancelamentos</h1>
      <p style={{ fontSize: 11, margin: "0 0 10px" }}>
        Período: {describePeriod(from, to)} · Colaborador: {collaborator ?? "todos"}
      </p>
      {groups.map((group) => (
        <table key={group.actorId} style={TABLE}>
          <thead>
            <tr><th style={HEAD} colSpan={3}>Colaborador: {group.name}</th></tr>
            <tr><th style={HEAD}>Data</th><th style={HEAD}>Hora</th><th style={HEAD}>Descrição</th></tr>
          </thead>
          <tbody>
            {group.rows.map((row) => (
              <tr key={row.id}>
                <td style={NARROW}>{formatAdjustmentDate(row.occurredAt)}</td>
                <td style={NARROW}>{formatAdjustmentTime(row.occurredAt)}</td>
                <td style={CELL}>{row.description}</td>
              </tr>
            ))}
            <tr><td style={HEAD} colSpan={3}>Total do colaborador: {countLabel(group.rows.length)}</td></tr>
          </tbody>
        </table>
      ))}
      <p style={{ fontSize: 11 }}><strong>Total geral</strong>: {countLabel(rows.length)}</p>
    </section>
  );
}

// A folha em paisagem só vale enquanto o documento existe; os demais impressos do sistema não mudam.
const PAGE_STYLE =
  "@page { size: A4 landscape; margin: 12mm; } .financial-adjustments-print tr { break-inside: avoid; } " +
  "@media print { html, body.dossie-printing { background: white !important; } }";

/** Mesmo mecanismo do dossiê e de `ProcessReportPrintPortal`: portal `.dossie-print` no `<body>` + `dossie-printing`. */
export function FinancialAdjustmentsPrintPortal({ onDone, ...doc }: FinancialAdjustmentsDocument & { readonly onDone: () => void }) {
  useEffect(() => {
    const body = document.body;
    const done = () => { body.classList.remove("dossie-printing"); onDone(); };
    body.classList.add("dossie-printing");
    window.addEventListener("afterprint", done, { once: true });
    const frame = window.requestAnimationFrame(() => window.print());
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("afterprint", done);
      body.classList.remove("dossie-printing");
    };
  }, [onDone]);
  if (typeof document === "undefined") return null;
  return createPortal(
    <div className="dossie-print financial-adjustments-print" data-print="financial-adjustments">
      <style>{PAGE_STYLE}</style>
      <div className="dossie-print__doc"><FinancialAdjustmentsPrint {...doc} /></div>
    </div>,
    document.body,
  );
}
