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

const MOVEMENT_COLUMNS = [
  { key: "confirmedIn", label: "Já entrou" },
  { key: "confirmedOut", label: "Já saiu" },
  { key: "forecastIn", label: "A receber" },
  { key: "forecastOut", label: "A pagar" },
] as const;

export function ProjectedCashFlowPrintPortal({ onDone, organizationName, scope, projection, days }: ProjectionDocument & { readonly onDone: () => void }) {
  const { totals, overdue } = projection;
  return (
    <FinancePrintPortal name="projected-cash-flow" onDone={onDone} orientation="landscape">
      <section aria-label="Folha do fluxo de caixa projetado">
        {organizationName ? <p style={{ fontSize: 12, fontWeight: 700, margin: "0 0 2px" }}>{organizationName}</p> : null}
        <h1 style={{ fontSize: 16, margin: "0 0 4px" }}>Fluxo de caixa projetado</h1>
        <p style={{ fontSize: 11, margin: "0 0 4px" }}>{scope}</p>
        <p style={{ fontSize: 11, margin: "0 0 10px" }}>{`Saldo confirmado hoje: ${balanceText(projection.openingBalance)}`}</p>
        <table className="financeiro-impresso__tabela">
          <thead>
            <tr>
              <th className="financeiro-impresso__celula financeiro-impresso__cabecalho">Dia</th>
              {MOVEMENT_COLUMNS.map(({ key, label }) => (
                <th key={key} className="financeiro-impresso__celula financeiro-impresso__valor financeiro-impresso__cabecalho">{label}</th>
              ))}
              <th className="financeiro-impresso__celula financeiro-impresso__valor financeiro-impresso__cabecalho">Saldo projetado</th>
            </tr>
          </thead>
          <tbody>
            {days.map((day) => (
              <tr key={day.date}>
                <td className="financeiro-impresso__celula">{civil(day.date)}</td>
                {MOVEMENT_COLUMNS.map(({ key }) => (
                  <td key={key} className="financeiro-impresso__celula financeiro-impresso__valor">{formatBRL(day[key])}</td>
                ))}
                <td className="financeiro-impresso__celula financeiro-impresso__valor">{day.projectedBalance === null ? "—" : formatBRL(day.projectedBalance)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p style={{ fontSize: 11 }}>
          {`Total do período: ${MOVEMENT_COLUMNS.map(({ key, label }) => `${label.toLowerCase()} ${formatBRL(totals[key])}`).join(" · ")}`}
        </p>
        {overdue.count > 0 ? <p style={{ fontSize: 11 }}>{`Vencidos em aberto, fora do saldo projetado: a receber ${formatBRL(overdue.receivable)} · a pagar ${formatBRL(overdue.payable)}`}</p> : null}
      </section>
    </FinancePrintPortal>
  );
}
