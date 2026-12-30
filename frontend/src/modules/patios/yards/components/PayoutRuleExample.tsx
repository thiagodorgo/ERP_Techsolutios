import { DetailProp } from "../../../../components/patterns";
import { formatMoney } from "../../charges/charges.adapter";
import { formatPayoutPercentage } from "../payout-rules.service";
import type { PayoutRuleExample as Example } from "../payout-rules.types";

export function RuleExample({ example }: { readonly example: Example }) {
  const amounts = [
    ["Tarifa do Pix", example.gatewayFee],
    ["Imposto da nota", example.invoiceTax],
    ["Imposto do município", example.municipalTax],
    ["Base do repasse", example.distributableBase],
    ["Margem da plataforma, cobrada do pagador", example.platformMargin],
    ["Serviços com a margem", example.gross],
    [`Parte do pátio (${formatPayoutPercentage(example.yardPercentage)})`, example.yardAmount],
  ] as const;
  return (
    <section className="pat-ab-detail-col" aria-label="Exemplo da regra em vigor">
      <h3 className="pat-table__title">De cada {formatMoney(example.serviceDue)} em serviços pagos por Pix</h3>
      <div className="pat-ab-detail-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 170px), 1fr))" }}>
        {amounts.map(([label, value]) => <DetailProp key={label} label={label}>{formatMoney(value)}</DetailProp>)}
      </div>
    </section>
  );
}
