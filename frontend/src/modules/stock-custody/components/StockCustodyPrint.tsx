import React, { useEffect } from "react";
import { createPortal } from "react-dom";

import { formatMoney } from "../../patios/charges/charges.adapter";
import { formatDate } from "../../process-reports/components/ProcessReportPrint";
import type { StockPrintData } from "../stock-custody.service";

const TABLE: React.CSSProperties = { width: "100%", borderCollapse: "collapse", fontSize: 10, marginBottom: 12 };
const CELL: React.CSSProperties = { border: "1px solid currentColor", padding: "3px 5px", textAlign: "left", verticalAlign: "top" };
const HEAD: React.CSSProperties = { ...CELL, fontWeight: 700 };
const RIGHT: React.CSSProperties = { ...CELL, textAlign: "right", whiteSpace: "nowrap" };
const TOTAL: React.CSSProperties = { ...RIGHT, fontWeight: 700 };

/** Folha no molde do relatório de estoque do sistema antigo: a lista e o total geral. Valor ausente sai como "—". */
export function StockCustodyPrint({ data, filterLabel }: { readonly data: StockPrintData; readonly filterLabel: string }) {
  const { report, rows } = data;
  const money = report.totalIntegral !== undefined && rows.some((row) => row.integralDue !== undefined);
  return (
    <section aria-label="Estoque em custódia">
      <h1 style={{ fontSize: 16, margin: "0 0 4px" }}>Estoque em custódia</h1>
      <p style={{ fontSize: 11, margin: "0 0 10px" }}>{filterLabel}</p>
      <table style={TABLE}>
        <thead>
          <tr>
            {["Placa", "Marca", "Modelo", "Tipo", "Pátio", "Entrada", "Dias"].map((header) => <th key={header} style={HEAD}>{header}</th>)}
            {money ? <><th style={TOTAL}>Saldo</th><th style={TOTAL}>Até o teto ({report.capDays.toLocaleString("pt-BR")} dias)</th></> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.processId}>
              {[row.plate, row.brand, row.model, row.vehicleTypeName, row.yardName].map((value, index) => <td key={index} style={CELL}>{value ?? "—"}</td>)}
              <td style={CELL}>{formatDate(row.enteredAt)}</td>
              <td style={RIGHT}>{row.days.toLocaleString("pt-BR")}</td>
              {money ? <><td style={RIGHT}>{formatMoney(row.integralDue, report.currency)}</td><td style={RIGHT}>{formatMoney(row.cappedDue, report.currency)}</td></> : null}
            </tr>
          ))}
          {money ? (
            <tr>
              <td style={HEAD} colSpan={7}>Total geral: {report.total.toLocaleString("pt-BR")} {report.total === 1 ? "veículo" : "veículos"}</td>
              <td style={TOTAL}>{formatMoney(report.totalIntegral, report.currency)}</td>
              <td style={TOTAL}>{formatMoney(report.totalCapped, report.currency)}</td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </section>
  );
}

/** Mesmo mecanismo do dossiê e das telas irmãs: o documento vai ao `<body>` e `dossie-printing` esconde o resto do sistema. */
export function StockCustodyPrintPortal({ onDone, ...doc }: React.ComponentProps<typeof StockCustodyPrint> & { readonly onDone: () => void }) {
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
  return createPortal(<div className="dossie-print" data-print="stock-custody"><div className="dossie-print__doc"><StockCustodyPrint {...doc} /></div></div>, document.body);
}
