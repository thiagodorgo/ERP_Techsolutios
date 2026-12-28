import { LogIn } from "lucide-react";
import { useMemo } from "react";

import { ColumnBars, ProportionBars } from "../../../../../components/charts";
import type { ColumnBarTone } from "../../../../../components/charts";
import { KpiStatCard, PageHeader } from "../../../../../components/patterns";
import { ageBandFilters, lastSevenDaysFilters, NO_SERVER_DATA, PROCESS_INDICATOR_LABELS, RESTRICTION_TYPE_OPTIONS, YARD_AGE_BANDS } from "../../processes.list";
import type { ProcessesFilters } from "../../processes.types";
import { useProcessCounts } from "../../useProcesses";
import {
  formatCount,
  IndicatorCard,
  indicatorRowClass,
  LIST_INDICATORS,
  listIndicatorCounts,
  PROCESSOS_SUBTITLE,
  PROCESSOS_TITLE,
  ProcessListCard,
  ProcessosBanners,
  type ProcessosViewProps,
} from "./ProcessosViewA";

// B-LEG-M01-04 (fatia 04b) — Processos, aparência B · "Lista com painel analítico" (referência aprovada
// `screen-refs/processos-3opcoes.reference.html`, opção B). Os mesmos indicadores e a mesma lista da A, com uma linha
// analítica. EMENDA 04b-M, E-M.3: cada barra é o `pagination.total` de UMA consulta (sem soma nem total tirado das
// barras); tendência e série diária não têm endpoint e mostram "Sem dado do servidor".

const BAND_TONES: readonly ColumnBarTone[] = ["age-recent", "age-week", "age-old", "age-critical", "age-critical"];
const TYPE_COLORS: Readonly<Record<string, string>> = {
  RENAJUD: "var(--color-status-warning)",
  FINANCING: "var(--color-status-info)",
  THEFT: "var(--color-status-danger)",
  BLOCK: "var(--color-status-escalated)",
  JUDICIAL_CASE: "var(--color-status-audit)",
};

const cardStyle = { background: "var(--surface-panel)", border: "1px solid var(--border-subtle)", borderRadius: 12, padding: "14px 16px", minWidth: 0 } as const;
const titleStyle = { margin: "0 0 10px", fontSize: 13, fontWeight: 800, color: "var(--text-strong)" } as const;
const smallStyle = { marginLeft: 6, fontSize: 11, fontWeight: 600, color: "var(--text-secondary)" } as const;
const noDataStyle = { margin: 0, fontSize: 12, color: "var(--text-secondary)" } as const;

export function ProcessosViewB(props: ProcessosViewProps) {
  const { headerActions, focus, onFocus, today } = props;

  // Uma consulta por indicador, por faixa de tempo no pátio, por tipo de restrição e a das entradas de 7 dias.
  const specs = useMemo(() => {
    const indicators = listIndicatorCounts(today);
    const entries: Record<string, Partial<ProcessesFilters>> = {
      inYard: indicators.inYard,
      reception: indicators.reception,
      restricted: indicators.restricted,
      judicial: indicators.judicial,
      over30: indicators.over30,
      last7: lastSevenDaysFilters(today),
    };
    for (const band of YARD_AGE_BANDS) entries[`band:${band.key}`] = ageBandFilters(band, today);
    for (const type of RESTRICTION_TYPE_OPTIONS) entries[`type:${type.value}`] = { queue: "in_yard", restrictionType: type.value };
    return entries;
  }, [today]);
  const { counts } = useProcessCounts(specs, true, props.countsRevision);

  return (
    <div data-aparencia="B">
      <PageHeader kicker="PÁTIOS" title={PROCESSOS_TITLE} subtitle={PROCESSOS_SUBTITLE} actions={headerActions} />
      <ProcessosBanners {...props} />
      <div className={indicatorRowClass(5, props)} aria-live="polite">
        {props.leadIndicator}
        {LIST_INDICATORS.map((indicator) => (
          <IndicatorCard
            key={indicator.key}
            focusKey={indicator.key}
            label={PROCESS_INDICATOR_LABELS[indicator.key]}
            hint={indicator.hint}
            icon={indicator.icon}
            tone={indicator.tone}
            tag={indicator.tag}
            value={counts[indicator.key]}
            filters={specs[indicator.key]}
            focus={focus}
            onFocus={onFocus}
          />
        ))}
        {props.extraIndicator}
      </div>
      <p style={{ margin: "-4px 0 12px", fontSize: 12, color: "var(--text-secondary)" }}>
        Tendência em relação ao período anterior: <strong>{NO_SERVER_DATA}</strong>
      </p>

      <div style={{ display: "grid", gridTemplateColumns: "1.1fr 1fr 1fr", gap: 12, marginBottom: 14 }}>
        <section style={cardStyle} aria-label="Tempo no pátio">
          <h3 style={titleStyle}>
            Tempo no pátio<small style={smallStyle}>dias desde a entrada</small>
          </h3>
          <ColumnBars
            ariaLabel="Processos em pátio por faixa de dias desde a entrada"
            pressedKey={focus?.key.startsWith("band:") ? focus.key.slice(5) : null}
            onSelect={(key) => {
              const band = YARD_AGE_BANDS.find((item) => item.key === key);
              if (band) onFocus({ key: `band:${band.key}`, label: `${band.label} dias no pátio`, filters: specs[`band:${band.key}`] });
            }}
            items={YARD_AGE_BANDS.map((band, index) => {
              const value = counts[`band:${band.key}`];
              return {
                key: band.key,
                label: band.label,
                ariaLabel: `${band.label} dias: ${formatCount(value)} processo(s) — filtrar a lista`,
                value: value ?? null,
                bars: [{ tone: BAND_TONES[index], value: value ?? null }],
              };
            })}
          />
        </section>

        <section style={cardStyle} aria-label="Entradas e saídas">
          <h3 style={titleStyle}>Entradas e saídas por dia</h3>
          <p style={noDataStyle}>{NO_SERVER_DATA}</p>
          <p style={{ ...noDataStyle, margin: "4px 0 12px" }}>O sistema ainda não devolve a série diária de entradas e saídas.</p>
          <KpiStatCard
            icon={LogIn}
            iconColor="var(--color-status-info)"
            iconBg="color-mix(in srgb, var(--color-status-info) 12%, var(--surface-panel))"
            value={formatCount(counts.last7)}
            label="Entradas nos últimos 7 dias"
            hint="pela data de entrada"
            onClick={() => onFocus({ key: "last7", label: "Entradas nos últimos 7 dias", filters: specs.last7 })}
            pressed={focus?.key === "last7"}
          />
        </section>

        <section style={cardStyle} aria-label="Restrições ativas por tipo" data-grafico="restricao-por-tipo">
          <h3 style={titleStyle}>
            Restrições ativas por tipo<small style={smallStyle}>um veículo pode estar em mais de uma barra</small>
          </h3>
          <ProportionBars
            ariaLabel="Processos em pátio com restrição ativa, por tipo"
            pressedKey={focus?.key.startsWith("type:") ? focus.key.slice(5) : null}
            onSelect={(key) => {
              const type = RESTRICTION_TYPE_OPTIONS.find((item) => item.value === key);
              if (type) onFocus({ key: `type:${type.value}`, label: `Restrição: ${type.label}`, filters: specs[`type:${type.value}`] });
            }}
            items={RESTRICTION_TYPE_OPTIONS.map((type) => {
              const value = counts[`type:${type.value}`];
              return { key: type.value, label: type.label, value: value ?? null, displayValue: formatCount(value), color: TYPE_COLORS[type.value] };
            })}
          />
        </section>
      </div>

      <ProcessListCard {...props} />
    </div>
  );
}
