import { FinancePrintPortal } from "../accounts/FinancePrintPortal";
import { formatBRL } from "../titles/financial-titles.adapter";
import type { Projection, ProjectionDay } from "./projected-cash-flow.service";

// B-LEG-M04-07 (07f) — a folha do fluxo projetado. É uma cópia do que estava na tela no clique: dias, totais e recorte
// saem da mesma leitura, e mudar o filtro depois não altera a folha.

export type ProjectionDocument = {
  readonly organizationName: string;
  /** O recorte por extenso: período, pátio e dias mostrados. */
  readonly scope: string;
  readonly projection: Projection;
  readonly days: readonly ProjectionDay[];
};

const civil = (day: string) => day.split("-").reverse().join("/");
const balanceText = (value: number | null) => (value === null ? "não calculado" : formatBRL(value));

export function ProjectedCashFlowPrintPortal({ onDone, organizationName, scope, projection, days }: ProjectionDocument & { readonly onDone: () => void }) {
  const { totals, overdue } = projection;
  return (
    <FinancePrintPortal name="projected-cash-flow" onDone={onDone}>
      <section aria-label="Folha do fluxo de caixa projetado">
        {organizationName ? <p style={{ fontSize: 12, fontWeight: 700, margin: "0 0 2px" }}>{organizationName}</p> : null}
        <h1 style={{ fontSize: 16, margin: "0 0 4px" }}>Fluxo de caixa projetado</h1>
        <p style={{ fontSize: 11, margin: "0 0 4px" }}>{scope}</p>
        <p style={{ fontSize: 11, margin: "0 0 10px" }}>{`Saldo confirmado hoje: ${balanceText(projection.openingBalance)}`}</p>
        <table className="financeiro-impresso__tabela">
          <thead>
            <tr>
              <th className="financeiro-impresso__celula financeiro-impresso__cabecalho">Dia</th>
              {["A receber", "A pagar", "Saldo projetado", "Já entrou", "Já saiu"].map((label) => (
                <th key={label} className="financeiro-impresso__celula financeiro-impresso__valor financeiro-impresso__cabecalho">{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {days.map((day) => (
              <tr key={day.date}>
                <td className="financeiro-impresso__celula">{civil(day.date)}</td>
                <td className="financeiro-impresso__celula financeiro-impresso__valor">{formatBRL(day.forecastIn)}</td>
                <td className="financeiro-impresso__celula financeiro-impresso__valor">{formatBRL(day.forecastOut)}</td>
                <td className="financeiro-impresso__celula financeiro-impresso__valor">{day.projectedBalance === null ? "—" : formatBRL(day.projectedBalance)}</td>
                <td className="financeiro-impresso__celula financeiro-impresso__valor">{formatBRL(day.confirmedIn)}</td>
                <td className="financeiro-impresso__celula financeiro-impresso__valor">{formatBRL(day.confirmedOut)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p style={{ fontSize: 11 }}>{`Total do período: a receber ${formatBRL(totals.forecastIn)} · a pagar ${formatBRL(totals.forecastOut)} · já entrou ${formatBRL(totals.confirmedIn)} · já saiu ${formatBRL(totals.confirmedOut)}`}</p>
        {overdue.count > 0 ? <p style={{ fontSize: 11 }}>{`Vencidos em aberto, fora do saldo projetado: a receber ${formatBRL(overdue.receivable)} · a pagar ${formatBRL(overdue.payable)}`}</p> : null}
      </section>
    </FinancePrintPortal>
  );
}
