import { Search, Truck } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

import { KpiStatCard, TablePager } from "../../../../components/patterns";
import { monthName } from "../financeiro.state";
import { SETTLED_PAYMENT_METHOD_OTHER, type PaymentMethodSettlement } from "../../dashboard/financial-summary.types";
import { EntryDetail } from "../../entries/components/EntryDetail";
import type { FinancialEntry } from "../../entries/financial-entries.types";
import { financeErrorMessage } from "../../entries/finance-errors";
import { newClientActionId, paymentMethodLabel } from "../../entries/useFinanceActions";
import { formatBRL } from "../../titles/financial-titles.adapter";
import { classifyFinancialTitle, getClassificationSuggestion } from "../../titles/financial-titles.service";
import type { ClassificationSuggestion, FinancialTitle, FinancialTitlesApiContext } from "../../titles/financial-titles.types";
import type { TitleClassificationOption, TitleClassificationOptions } from "../../titles/useFinancialTitles";
import type { FinanceiroViewModel } from "./FinanceiroViewA";

// B-SAN3-12c — peças das aparências B e C (`financeiro-baixa-conta-conciliacao-3opcoes.reference.html`): a barra de
// ferramentas do painel, os blocos que filtram, o cartão analítico e a paginação das linhas já carregadas. Só composição:
// nenhuma consulta, nenhuma regra e nenhuma soma de dinheiro nascem aqui.

export type FinanceToolbarTab = {
  readonly id: string;
  readonly label: string;
  readonly count?: number | null;
  readonly active: boolean;
  readonly onClick: () => void;
};

export function FinanceToolbar({
  label,
  tabs,
  search,
  onSearch,
  searchLabel,
  count,
}: {
  readonly label: string;
  readonly tabs: readonly FinanceToolbarTab[];
  readonly search: string;
  readonly onSearch: (value: string) => void;
  readonly searchLabel?: string;
  readonly count: string;
}) {
  return (
    <div className="financeiro-bc__toolbar">
      <div className="pat-os-tabs" role="tablist" aria-label={label}>
        {tabs.map((tab) => (
          <button key={tab.id} type="button" role="tab" aria-selected={tab.active} className={tab.active ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"} onClick={tab.onClick}>
            {tab.label}
            {tab.count !== undefined && tab.count !== null ? <span className="financeiro-bc__tab-count">{tab.count}</span> : null}
          </button>
        ))}
      </div>
      {searchLabel ? <label className="pat-os-search">
        <Search size={14} aria-hidden="true" />
        <span className="sr-only">{searchLabel}</span>
        <input type="search" value={search} placeholder="Buscar documento, cliente ou descrição" onChange={(event) => onSearch(event.currentTarget.value)} />
      </label> : null}
      <span className="pat-os-count">{count}</span>
    </div>
  );
}

/** Cartão "Frota": o total vem do servidor; clicar filtra as contas a pagar pela origem, clicar de novo tira o filtro. */
export function FleetCard({ model }: { readonly model: FinanceiroViewModel }) {
  const fleet = model.summary.fleet;
  if (!fleet || model.summaryLoading || !model.access.readPayables) return null;
  const pressed = model.state.tab === "pag" && model.state.fleet === true;
  const month = fleet.competencia ? monthName(fleet.competencia) : "no mês";
  return (
    <KpiStatCard
      icon={Truck}
      iconColor="var(--tela-info)"
      iconBg="var(--tela-info-fundo)"
      value={formatBRL(fleet.openAmount)}
      label="Frota em aberto"
      hint={`${formatBRL(fleet.monthAmount)} lançados em ${month}`}
      pressed={pressed}
      onClick={() => model.onState({ ...model.state, tab: "pag", target: null, accountId: null, fleet: !pressed })}
      ariaLabel={`Frota em aberto: ${formatBRL(fleet.openAmount)} — ${pressed ? "tirar o filtro" : "ver as contas a pagar da Frota"}`}
    />
  );
}

export function AnalyticCard({ title, hint, className, children }: { readonly title: string; readonly hint?: string; readonly className?: string; readonly children: ReactNode }) {
  return (
    <article className={className ? `pat-an-card ${className}` : "pat-an-card"}>
      <div className="pat-an-card__title">
        <span>{title}</span>
        {hint ? <small>{hint}</small> : null}
      </div>
      {children}
    </article>
  );
}

// B-LEG-M13-08 (08a) — blocos de MEIO DE PAGAMENTO liquidado na competência corrente, as mesmas nas três aparências
// (D-PADRAO-BLOCOS-CLICAVEIS). Os botões filtram o extrato no servidor. "Outro" seleciona os meios legados (P-R1850-1).
// O dinheiro (`net`) vem pronto do servidor — a view não soma (F8). `settled` ausente (E4-A) degrada SÓ este bloco.
export function PaymentMethodSettlementBlocks({
  settled,
  activeMethod,
  onPick,
}: {
  readonly settled: readonly PaymentMethodSettlement[] | undefined;
  readonly activeMethod: string | null;
  readonly onPick: (method: string) => void;
}) {
  if (!settled) {
    return <p className="financeiro-bc__unavailable">Resumo por meio de pagamento indisponível.</p>;
  }
  return (
    <div className="pat-os-tabs" role="group" aria-label="Liquidado por meio de pagamento — clique para filtrar o extrato" style={{ flexWrap: "wrap" }}>
      {settled.map((item) => {
        const inflow = formatBRL(item.inflow);
        const outflow = formatBRL(item.outflow);
        const label = item.paymentMethod === SETTLED_PAYMENT_METHOD_OTHER ? "Outro" : paymentMethodLabel(item.paymentMethod);
        const pressed = activeMethod === item.paymentMethod;
        return (
          <button
            key={item.paymentMethod}
            type="button"
            className={pressed ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
            aria-pressed={pressed}
            aria-label={`${label}: entradas ${inflow}, saídas ${outflow}, ${item.entryCount} ${item.entryCount === 1 ? "lançamento" : "lançamentos"} — filtrar o extrato por este meio`}
            onClick={() => onPick(item.paymentMethod)}
          >
            {label}
            <span style={{ marginLeft: 6 }}>
              Entradas <b>{inflow}</b> · Saídas <b>{outflow}</b>
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function FilterBlock({ label, count, unavailableLabel = "contagem indisponível", pressed, onClick }: { readonly label: string; readonly count: number | null; readonly unavailableLabel?: string; readonly pressed: boolean; readonly onClick: () => void }) {
  return (
    <button type="button" className="financeiro-bc__block" aria-pressed={pressed} aria-label={`${label}: ${count ?? unavailableLabel} — filtrar a lista`} onClick={onClick}>
      {label}
      {count !== null ? <b>{count}</b> : null}
    </button>
  );
}

/** Paginação das linhas JÁ carregadas (TablePager da biblioteca, como na tela-modelo); trocar de página fecha o detalhe. */
export function PagedRows<T>({
  rows,
  resetKey,
  onPageChange,
  rangeLabel,
  children,
}: {
  readonly rows: readonly T[];
  /** Mudou o recorte (filtro, busca, aba, conta): a lista volta à primeira página. */
  readonly resetKey: string;
  readonly onPageChange: () => void;
  readonly rangeLabel: (start: number, end: number, total: number) => string;
  readonly children: (pageRows: readonly T[]) => ReactNode;
}) {
  const [position, setPosition] = useState({ resetKey, page: 0 });
  const [pageSize, setPageSize] = useState(20);
  const requested = position.resetKey === resetKey ? position.page : 0;
  const maxPage = Math.max(0, Math.ceil(rows.length / pageSize) - 1);
  const page = Math.min(requested, maxPage);
  const start = page * pageSize;
  const end = Math.min(start + pageSize, rows.length);
  const go = (next: number) => {
    onPageChange();
    setPosition({ resetKey, page: next });
  };
  return (
    <>
      {children(rows.slice(start, end))}
      <TablePager
        pageSize={pageSize}
        onPageSize={(size) => {
          onPageChange();
          setPageSize(size);
          setPosition({ resetKey, page: 0 });
        }}
        rangeLabel={rangeLabel(start + 1, end, rows.length)}
        onPrev={() => go(Math.max(0, page - 1))}
        onNext={() => go(Math.min(maxPage, page + 1))}
        canPrev={page > 0}
        canNext={end < rows.length}
      />
    </>
  );
}

/** Detalhe do lançamento com o formulário de conciliação DENTRO do detalhe (B e C), reutilizando os componentes da A. */
export function EntryPanel({
  model,
  entry,
  accountName,
  onReconcile,
  children,
}: {
  readonly model: FinanceiroViewModel;
  readonly entry: FinancialEntry;
  readonly accountName: string | null;
  readonly onReconcile: () => void;
  readonly children?: ReactNode;
}) {
  const panel = model.reconcilePanel?.entryId === entry.id ? model.reconcilePanel.node : null;
  return (
    <div className={panel ? "financeiro-bc__entry financeiro-bc__entry--form" : "financeiro-bc__entry"}>
      <EntryDetail
        entry={entry}
        accountName={accountName}
        canReconcile={model.access.reconcile}
        canUnreconcile={model.access.reconcile && model.policy.canUnreconcile}
        canReverse={model.access.reverse}
        canDelete={model.access.deleteEntry}
        busy={model.entryBusyId === entry.id}
        message={model.entryMessage?.entryId === entry.id ? model.entryMessage.text : null}
        onReconcile={onReconcile}
        onUnreconcile={() => model.onUnreconcile(entry)}
        undoReasonFor={model.entryMessage?.entryId === entry.id ? model.entryMessage.undoReasonFor : undefined}
        onReverse={(reason) => model.onReverse(entry, reason)}
        onDelete={(reason) => model.onDeleteEntry(entry, reason)}
      />
      {panel ? <div className="financeiro-bc__inline-form">{panel}</div> : null}
      {children}
    </div>
  );
}

export function ClassificationNotice({ text }: { readonly text?: string | null }) {
  return text ? (
    <p className="financeiro-bc__unavailable" role="status">
      {text}
    </p>
  ) : null;
}

// B-LEG-M12-08bc — centro de custo e origem no detalhe do título (só para quem pode escrever; o servidor decide). Os dois
// são obrigatórios e não há opção de limpar. Só oferece itens ativos; o vínculo antigo inativo aparece escrito. A sugestão
// apenas preenche os seletores: nada é gravado sem o clique em salvar. Em erro, a escolha fica na tela e o reenvio do
// mesmo pedido repete a identificação.
export function TitleClassification({
  title,
  context,
  options,
  onSaved,
}: {
  readonly title: FinancialTitle;
  readonly context: FinancialTitlesApiContext;
  readonly options: TitleClassificationOptions;
  readonly onSaved: () => void;
}) {
  const [picked, setPicked] = useState<{ readonly costCenter?: string; readonly origin?: string }>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [suggestion, setSuggestion] = useState<ClassificationSuggestion | null>(null);
  const attempt = useRef<{ readonly signature: string; readonly id: string } | null>(null);

  const { partyId, partyType, direction } = title;
  useEffect(() => {
    let current = true;
    void getClassificationSuggestion(context, { partyId, partyType, direction }).then(
      (value) => {
        if (current) setSuggestion(value);
      },
      () => undefined, // sem sugestão a classificação continua manual
    );
    return () => {
      current = false;
    };
  }, [context, partyId, partyType, direction]);

  const activeOrEmpty = (list: readonly TitleClassificationOption[], id: string | null | undefined) => (list.some((item) => item.id === id && item.isActive) ? (id as string) : "");
  const costCenter = picked.costCenter ?? activeOrEmpty(options.costCenters, title.costCenterId);
  const origin = picked.origin ?? activeOrEmpty(options.origins, title.originCategoryId);
  const inactiveName = (list: readonly TitleClassificationOption[], id: string | null | undefined) => list.find((item) => item.id === id && !item.isActive)?.name;
  const oldCenter = inactiveName(options.costCenters, title.costCenterId);
  const oldOrigin = inactiveName(options.origins, title.originCategoryId);
  const suggestedCenter = activeOrEmpty(options.costCenters, suggestion?.costCenter?.id);
  const suggestedOrigin = activeOrEmpty(options.origins, suggestion?.originCategory?.id);
  const hasSuggestion = (suggestedCenter && suggestedCenter !== costCenter) || (suggestedOrigin && suggestedOrigin !== origin);
  const unchanged = costCenter === title.costCenterId && origin === title.originCategoryId;

  const pick = (next: { readonly costCenter?: string; readonly origin?: string }) => {
    setSaved(false);
    setPicked((current) => ({ ...current, ...next }));
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || !costCenter || !origin) return;
    const signature = `${costCenter}|${origin}`;
    if (attempt.current?.signature !== signature) attempt.current = { signature, id: newClientActionId() };
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      await classifyFinancialTitle(context, title.id, { cost_center_id: costCenter, origin_category_id: origin, client_action_id: attempt.current.id });
      attempt.current = null;
      setPicked({ costCenter, origin });
      setSaved(true);
      onSaved();
    } catch (caught) {
      setError(financeErrorMessage(caught));
    } finally {
      setSaving(false);
    }
  }

  const select = (label: string, name: string, value: string, list: readonly TitleClassificationOption[], onChange: (next: string) => void) => (
    <label className="ui-field">
      <span>{label}</span>
      <select className="ui-input" name={name} value={value} disabled={saving} onChange={(event) => onChange(event.currentTarget.value)}>
        <option value="" disabled>
          Selecione
        </option>
        {list
          .filter((item) => item.isActive)
          .map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
      </select>
    </label>
  );

  return (
    <div className="pat-ab-detail-grid pat-ab-detail-grid--2" role="group" aria-label="Classificação do título" style={{ marginTop: 12 }}>
      <h4 style={{ gridColumn: "1 / -1", margin: 0, fontSize: 11, fontWeight: 800, color: "var(--color-status-draft)", letterSpacing: ".06em", textTransform: "uppercase" }}>Classificação</h4>
      {options.loading ? (
        <span className="pat-skel" aria-busy="true" aria-label="Carregando as classificações" style={{ display: "block", height: 44, gridColumn: "1 / -1" }} />
      ) : options.forbidden ? (
        <p className="financeiro-bc__unavailable">Seu perfil não inclui as listas de centros de custo e origens.</p>
      ) : options.failed ? (
        <p className="financeiro-bc__unavailable" role="alert">
          Não foi possível carregar as classificações.{" "}
          <button type="button" className="pat-link" onClick={options.refresh}>
            Tentar novamente
          </button>
        </p>
      ) : (
        <form onSubmit={submit} className="pat-ab-detail-content" style={{ gridColumn: "1 / -1" }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
            {select("Centro de custo", "centro-de-custo", costCenter, options.costCenters, (next) => pick({ costCenter: next }))}
            {select("Origem", "origem", origin, options.origins, (next) => pick({ origin: next }))}
          </div>
          {oldCenter ? <p className="pat-cell-muted">{`Centro de custo atual (inativo): ${oldCenter}`}</p> : null}
          {oldOrigin ? <p className="pat-cell-muted">{`Origem atual (inativa): ${oldOrigin}`}</p> : null}
          {options.costCenters.every((item) => !item.isActive) || options.origins.every((item) => !item.isActive) ? (
            <p className="pat-cell-muted">Cadastre ao menos um centro de custo e uma origem ativos para classificar.</p>
          ) : null}
          <div className="pat-ab-detail-actions">
            <button
              type="submit"
              className={saving || !costCenter || !origin || unchanged ? "pat-btn" : "pat-btn pat-btn--primary"}
              style={saving || !costCenter || !origin || unchanged ? { opacity: 0.55, cursor: "not-allowed" } : undefined}
              disabled={saving || !costCenter || !origin || unchanged}
            >
              {saving ? "Salvando…" : "Salvar classificação"}
            </button>
            {hasSuggestion ? (
              <button type="button" className="pat-btn" disabled={saving} onClick={() => pick({ ...(suggestedCenter ? { costCenter: suggestedCenter } : {}), ...(suggestedOrigin ? { origin: suggestedOrigin } : {}) })}>
                {`Usar sugestão: ${[suggestedCenter ? suggestion?.costCenter?.name : null, suggestedOrigin ? suggestion?.originCategory?.name : null].filter(Boolean).join(" · ")}`}
              </button>
            ) : null}
            {saved ? (
              <span role="status" className="pat-cell-muted">
                Classificação salva.
              </span>
            ) : null}
          </div>
          {error ? (
            <p className="aparos-row-error" role="alert" style={{ margin: 0 }}>
              {error}
            </p>
          ) : null}
        </form>
      )}
    </div>
  );
}
