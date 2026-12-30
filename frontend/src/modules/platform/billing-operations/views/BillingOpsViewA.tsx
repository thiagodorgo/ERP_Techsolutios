import { capitalize, monthLabel, monthName } from "../billing-ops.labels";
import { BillingRoutineCard, OrgMonths } from "./BillingOpsViewC";
import { KPI_KEYS, type KpiKey } from "../billing-ops.state";
import {
  BillingOpsBanners,
  BillingOpsHeader,
  BucketLegend,
  BillingSection,
  isPressed,
  KpiBlock,
  MissingTag,
  MonthsChart,
  SituationBars,
  StatementList,
  type BillingOpsViewProps,
} from "./billingOps.shared";

const PRIMARY_INDICATORS: readonly KpiKey[] = ["todos", "acobrar", "pagos", "atraso"];

export function BillingOpsViewA(props: BillingOpsViewProps) {
  const { model, access, onTarget, onMonth, onRefresh, channelPanel } = props;
  const canOpenChannel = access.manageProviders && model.channel.state !== "forbidden";
  return (
    <div className="cb-view" data-aparencia="A">
      <BillingOpsHeader model={model} onMonth={onMonth} onRefresh={onRefresh} />
      {props.notice}
      <BillingOpsBanners model={model} onRefresh={onRefresh} onTarget={onTarget} />
      <div className="pat-kpi-row pat-kpi-row--4">
        {PRIMARY_INDICATORS.map((key) => (
          <KpiBlock key={key} kpi={model.kpis[key]} pressed={isPressed(model, key)} onTarget={onTarget} />
        ))}
      </div>
      <div className="pat-filtro-chip-bar" role="group" aria-label="Outras situações da cobrança">
        {KPI_KEYS.filter((key) => !PRIMARY_INDICATORS.includes(key)).map((key) => {
          const { label, value, hint } = model.kpis[key];
          return (
            <button key={key} type="button" className="pat-btn" title={hint} aria-pressed={isPressed(model, key)} onClick={() => onTarget(key)}>
              {label} · {value}
            </button>
          );
        })}
      </div>
      <p className="pat-ab-detail-note">
        Canal de cobrança · {model.channel.value} · {model.channel.hint}
      </p>
      {canOpenChannel && model.ui.canal ? channelPanel : null}
      <div className="cb-charts-a">
        <BillingSection
          title="Demonstrativos por mês e situação"
          hint={`Últimos 6 meses · quantidade · clique num mês para abri-lo${model.partial ? ` · ${model.orgLoaded} de ${model.orgTotal} organizações` : ""}`}
          side={<MissingTag title="A série em reais por mês depende da rota de resumo no servidor (pendência P-ASS10C-RESUMO-ENTRE-ORGANIZACOES)." />}
        >
          <MonthsChart model={model} onMonth={onMonth} height={170} />
          <BucketLegend model={model} onTarget={onTarget} />
        </BillingSection>
        <BillingSection title={`Situação de ${monthName(model.month)}`} hint="Quantidade de demonstrativos · filtra a lista">
          <SituationBars model={model} onTarget={onTarget} />
        </BillingSection>
        <BillingSection title="Cobranças por forma" hint="Quantidade · filtra a lista" side={<MissingTag title="A forma de cada cobrança (Pix, boleto, cartão) ainda não vem nas respostas do servidor (pendência P-ASS10C-FORMA-DA-COBRANCA)." />}>
          <p className="pat-ab-detail-note" style={{ margin: 0 }}>
            A forma de cada cobrança de {capitalize(monthLabel(model.month))} ainda não vem do servidor. Quando vier, este quadro conta Pix, boleto e cartão e filtra a lista.
          </p>
        </BillingSection>
      </div>
      <div className="cb-consolidated-panels">
        <BillingRoutineCard model={model} onTarget={onTarget} canOpenChannel={canOpenChannel} />
      </div>
      <StatementList {...props} wide showReasons renderHistory={(row) => <OrgMonths row={row} model={model} />} />
    </div>
  );
}
