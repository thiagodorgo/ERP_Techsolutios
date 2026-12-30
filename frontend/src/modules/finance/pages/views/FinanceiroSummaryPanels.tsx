import { BalanceBridge, ColumnBars, DayBars, ReconcileDonut, type ColumnBarTone, type DayBar, type ReconcileDonutFilter } from "../../../../components/charts";
import { StatePanel, StatePanelAction } from "../../../../components/patterns/StatePanel";
import type { FinancialAccount } from "../../accounts/financial-accounts.types";
import { formatBRL, formatCompactBRL } from "../../titles/financial-titles.adapter";
import { AGGREGATE_KEYS, fourteenDayDates, localIsoDate, monthName, sixMonthCompetencias, type FinanceState, type PendingAgeKey } from "../financeiro.state";
import type { FinanceiroViewModel } from "./FinanceiroViewA";
import { AnalyticCard } from "./financeiro.shared";

const MONTH_SHORT = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const AGES: readonly { readonly key: PendingAgeKey; readonly label: string; readonly tone: ColumnBarTone }[] = [
  { key: "0-2", label: "até 2 dias", tone: "age-recent" },
  { key: "3-7", label: "3 a 7 dias", tone: "age-week" },
  { key: "8-15", label: "8 a 15 dias", tone: "age-old" },
  { key: "16+", label: "mais de 15", tone: "age-critical" },
];

type NavigateFinance = (next: Partial<FinanceState>) => void;

const DONUT_TARGET: Readonly<Record<ReconcileDonutFilter, string>> = {
  pending: "conc:pendente",
  value: "conc:valor",
  date: "conc:data",
  reconciled: "conc:conciliado",
};

export function FinanceAccountSummary({ model, selected, go, showReconciliation = true }: {
  readonly model: FinanceiroViewModel;
  readonly selected: FinancialAccount;
  readonly showReconciliation?: boolean;
  readonly go: NavigateFinance;
}) {
  const balance = model.balances[selected.id] ?? null;
  const months = model.aggregates[AGGREGATE_KEYS.accountMonths(selected.id)];
  const count = (key: string) => {
    const aggregate = model.aggregates[key];
    return aggregate?.items.length === 1 ? aggregate.items[0].count : null;
  };
  const pressed = (Object.entries(DONUT_TARGET).find(([, target]) => model.state.target === target)?.[0] as ReconcileDonutFilter | undefined) ?? null;
  const monthByBucket = new Map((months?.items ?? []).map((item) => [item.bucket, item]));
  const monthColumns = sixMonthCompetencias().map((competencia) => {
    const item = monthByBucket.get(competencia);
    const name = monthName(competencia);
    return {
      key: `mes:${competencia}`,
      label: MONTH_SHORT[Number(competencia.slice(5)) - 1] ?? competencia,
      ariaLabel: item ? `${name}: entradas ${formatBRL(item.inflow)}, saídas ${formatBRL(item.outflow)} — ver o extrato do mês nesta conta` : `${name}: o sistema não apresentou lançamentos nesta conta — ver o extrato do mês`,
      bars: [
        { tone: "inflow" as const, value: item ? item.inflow : null },
        { tone: "outflow" as const, value: item ? item.outflow : null },
      ],
    };
  });

  return (
    <section aria-label={`Conta em foco: ${selected.name}`} className="financeiro-c__grid">
      <AnalyticCard title="De onde vem o saldo" hint="desde a abertura da conta">
        <BalanceBridge
          openingBalance={balance?.openingBalance ?? null}
          inflow={balance?.inflow ?? null}
          outflow={balance?.outflow ?? null}
          balance={balance?.balance ?? null}
          valueFormat={formatBRL}
          labelFormat={formatCompactBRL}
          pressedDirection={model.state.target === "dir:in" ? "in" : model.state.target === "dir:out" ? "out" : null}
          onDirection={(direction) => go({ tab: "ext", accountId: selected.id, target: `dir:${direction}` })}
        />
        {balance ? (
          <div className="financeiro-bc__reading">
            <span>
              Abertura <b>{formatBRL(balance.openingBalance)}</b> + entradas <b className="financeiro-bc__in">{formatBRL(balance.inflow)}</b> − saídas <b className="financeiro-bc__out">{formatBRL(balance.outflow)}</b> = <b>{formatBRL(balance.balance)}</b>
            </span>
            <span className="financeiro-bc__muted">Clique em Entradas ou Saídas para filtrar o extrato.</span>
          </div>
        ) : null}
      </AnalyticCard>
      {showReconciliation ? (
        <AnalyticCard title="Conciliação desta conta" hint="contagem de lançamentos">
          <ReconcileDonut
            pending={count(AGGREGATE_KEYS.account(selected.id))}
            reconciled={count(AGGREGATE_KEYS.accountReconciled(selected.id))}
            valueDivergence={count(AGGREGATE_KEYS.accountValue(selected.id))}
            dateDivergence={count(AGGREGATE_KEYS.accountDate(selected.id))}
            pressed={pressed}
            onFilter={(filter) => go({ tab: "conc", accountId: selected.id, target: DONUT_TARGET[filter] })}
          />
        </AnalyticCard>
      ) : null}
      <AnalyticCard className="financeiro-b__months" title="Movimento por mês nesta conta" hint="clique no mês para filtrar o extrato">
        {months === undefined && model.focusedAggregatesLoading ? (
          <div className="pat-skel" aria-label="Carregando o movimento mensal" aria-busy="true" style={{ height: 96 }} />
        ) : months === null || months === undefined ? (
          <StatePanel tone="error" embedded title="Movimento indisponível" detail="O servidor não respondeu a série desta conta." actions={<StatePanelAction label="Tentar novamente" onClick={model.onRetry} />} />
        ) : (
          <>
            <ColumnBars ariaLabel="Movimento por mês nesta conta" items={monthColumns} height={96} barHeight={60} pressedKey={model.state.target} onSelect={(target) => go({ tab: "ext", accountId: selected.id, target })} />
            <div className="financeiro-bc__reading">
              <span>
                <i className="financeiro-bc__swatch financeiro-bc__swatch--in" aria-hidden="true" /> Entradas
              </span>
              <span>
                <i className="financeiro-bc__swatch financeiro-bc__swatch--out" aria-hidden="true" /> Saídas
              </span>
              <span className="financeiro-bc__muted">Clique no mês para ver o extrato daquele mês.</span>
            </div>
          </>
        )}
      </AnalyticCard>
    </section>
  );
}

export function FinanceReconciliationSummary({ model, canOpenStatement, go }: {
  readonly model: FinanceiroViewModel;
  readonly canOpenStatement: boolean;
  readonly go: NavigateFinance;
}) {
  const { state } = model;
  const { accountId } = state;
  const today = localIsoDate();
  const daily = model.aggregates[AGGREGATE_KEYS.routineDays(accountId)];
  const pendingDaily = model.aggregates[AGGREGATE_KEYS.routineDaysPending(accountId)];
  const pendingByDay = new Map(pendingDaily?.items.map((item) => [item.bucket, item.count]) ?? []);
  const days: DayBar[] | null =
    daily === null || daily === undefined
      ? null
      : daily.items.flatMap((item) => (item.bucket ? [{ date: item.bucket, inflow: item.inflow, outflow: item.outflow, count: item.count, pendingCount: pendingDaily === null || pendingDaily === undefined ? null : (pendingByDay.get(item.bucket) ?? 0) }] : []));
  const ageItems = AGES.map((age) => {
    const aggregate = model.aggregates[AGGREGATE_KEYS.routineAge(age.key, accountId)];
    const n = aggregate?.items.length === 1 ? aggregate.items[0].count : null;
    return {
      key: `idade:${age.key}`,
      label: age.label,
      value: n,
      ariaLabel: n === null ? `Contagem indisponível dos lançamentos a conciliar há ${age.label}` : `${n} lançamentos a conciliar há ${age.label} — filtrar`,
      bars: [{ tone: age.tone, value: n }],
    };
  });
  const agesUnavailable = ageItems.every((item) => item.value === null);
  return (
      <div className="financeiro-c__grid">
        {canOpenStatement ? <AnalyticCard title="Últimos 14 dias: entradas e saídas por dia" hint="clique no dia para ver o extrato">
          <DayBars days={days} rangeDates={fourteenDayDates()} today={today} pressedDate={state.target?.startsWith("dia:") ? state.target.slice(4) : null} onDay={(date) => go({ tab: "ext", target: `dia:${date}` })} valueFormat={formatBRL} />
          <div className="financeiro-bc__reading">
            <span>
              <i className="financeiro-bc__swatch financeiro-bc__swatch--in" aria-hidden="true" /> Entradas
            </span>
            <span>
              <i className="financeiro-bc__swatch financeiro-bc__swatch--out" aria-hidden="true" /> Saídas
            </span>
            <span>
              <b className="financeiro-bc__pending-dot">●</b> lançamentos a conciliar no dia
            </span>
          </div>
        </AnalyticCard> : null}
        <AnalyticCard title="Há quanto tempo cada lançamento espera a conciliação" hint="contagem">
          {agesUnavailable && model.routineAggregatesLoading ? (
            <div className="pat-skel" aria-label="Carregando os prazos da conciliação" aria-busy="true" style={{ height: 96 }} />
          ) : agesUnavailable ? (
            <p className="financeiro-bc__unavailable">Contagem por idade indisponível.</p>
          ) : (
            <ColumnBars ariaLabel="Lançamentos a conciliar por idade" items={ageItems} pressedKey={state.target} onSelect={(target) => go({ tab: "conc", target })} />
          )}
          <div className="financeiro-bc__reading">
            <span>Quanto mais à direita, mais antigo e mais difícil de achar no extrato do banco.</span>
          </div>
        </AnalyticCard>
      </div>
  );
}
