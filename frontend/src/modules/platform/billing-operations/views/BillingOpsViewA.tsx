import { monthLabel, monthName } from "../billing-ops.labels";
import { BillingRoutineCard, OrgMonths } from "./BillingRoutineCard";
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
          side={<MissingTag title="Em breve, valores mensais em reais." />}
        >
          <MonthsChart model={model} onMonth={onMonth} height={170} />
          <BucketLegend model={model} onTarget={onTarget} />
        </BillingSection>
        <BillingSection title={`Situação de ${monthName(model.month)}`} hint="Quantidade de demonstrativos · filtra a lista">
          <SituationBars model={model} onTarget={onTarget} />
        </BillingSection>
        <BillingSection title="Cobranças por forma" hint="Quantidade por forma de cobrança" side={<MissingTag title="Em breve, filtro por forma de cobrança." />}>
          <p className="pat-ab-detail-note" style={{ margin: 0 }}>
            Em breve, você poderá consultar as cobranças de {monthLabel(model.month)} e filtrar a lista por Pix, boleto ou cartão.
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
