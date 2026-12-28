import { CheckCircle2, Clock, ExternalLink, FileDown, Filter, Printer, Receipt, Settings, Users } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { DenseTable, DENSE_LIST_FETCH_LIMIT } from "../../../../components/dense-list";
import type { DenseColumn } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Button, Card, Checkbox, Chip, Input, Modal, Skeleton } from "../../../../components/ui";
import { downloadCsv } from "../../../../lib/csv";
import {
  buildRemuneracoesCsv,
  describeCommissionOrigin,
  describeSettlementResult,
  formatBRL,
  formatCommissionCount,
  formatCommissionDate,
  formatPeriodLabel,
  getSettlementLabel,
  getSettlementTone,
  isCalculationSettled,
} from "../commissions.adapter";
import { fetchCommissionCalculations, settleCommissions } from "../commissions.service";
import type { CommissionCalculation, CommissionsApiContext, ConferenceProfessional } from "../commissions.types";
import { PrintRemuneracoesModal } from "./PrintRemuneracoesModal";

// Ω4C PR-10 (RN-REM-01/02/03/07) — conferência das remunerações de UM profissional no período: grid com
// bolinha de liquidação, seleção múltipla, seletor de colunas, engrenagem de ação em massa (Liquidar),
// totalizadores derivados, Exportar CSV (util compartilhado) e impressão client-side. D-007: mostra SÓ as
// linhas reais (tenant sem linhas → grid VAZIO honesto, nunca fabricado). §2.8: profissional só por nome.

type ColumnKey = "data" | "origem" | "valor" | "extrato";
type ColumnVisibility = Record<ColumnKey, boolean>;

const COLUMN_LABELS: Record<ColumnKey, string> = {
  data: "Data",
  origem: "Origem",
  valor: "Valor da remuneração",
  extrato: "Extrato",
};

const toolbarStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", flexWrap: "wrap", justifyContent: "space-between" };
const actionsStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", flexWrap: "wrap" };
const mutedStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)" };
const columnsPanelStyle: CSSProperties = { display: "flex", gap: "var(--space-12)", flexWrap: "wrap", padding: "var(--space-10)", border: "1px solid var(--border)", borderRadius: "var(--radius-md, 10px)", marginBottom: "var(--space-10)" };
const checkboxCellStyle: CSSProperties = { display: "inline-flex", alignItems: "center", justifyContent: "center", minWidth: 44, minHeight: 40, cursor: "pointer" };
const dotBaseStyle: CSSProperties = { display: "inline-block", width: 10, height: 10, borderRadius: "50%", verticalAlign: "middle" };
const scrollAreaStyle: CSSProperties = { maxHeight: "calc(100vh - 320px)", overflowY: "auto", marginTop: "var(--space-8)" };
// O cartão ligado fica marcado à vista: borda e selo (a biblioteca só publica `aria-pressed`).
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };
const modalFieldStyle: CSSProperties = { marginBottom: "var(--space-12)" };
const modalFooterStyle: CSSProperties = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" };

type LoadState = {
  readonly items: CommissionCalculation[];
  /** Quantas o servidor tem no filtro; maior que a lista carregada, a tela diz "nos primeiros N". */
  readonly total: number;
  readonly loading: boolean;
  readonly error: string | null;
  readonly refused?: boolean;
};

type SettlementFilter = "pending" | "settled";

type Feedback = { readonly ok: boolean; readonly message: string };

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

// Bolinha de liquidação — verde = liquidado; vermelho = pendente (ANALISE:237). A11y: role/aria-label.
function StatusDot({ settled }: { readonly settled: boolean }) {
  const label = getSettlementLabel(settled);
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      style={{ ...dotBaseStyle, background: settled ? "var(--color-status-success)" : "var(--color-status-danger)" }}
    />
  );
}

export function ConferenciaRemuneracoesView({
  professional,
  from,
  to,
  context,
  canSettle,
  onReopenFilter,
  onBackToSummary,
}: {
  readonly professional: ConferenceProfessional;
  readonly from: string;
  readonly to: string;
  readonly context: CommissionsApiContext;
  readonly canSettle: boolean;
  readonly onReopenFilter: () => void;
  readonly onBackToSummary: () => void;
}) {
  // loading inicia false (como useStatement) → o estado vazio honesto é o render inicial (SSR/D-007);
  // a 1ª carga liga o skeleton no cliente. Sem fabricar linha em nenhum momento.
  const [state, setState] = useState<LoadState>({ items: [], total: 0, loading: false, error: null });
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [columns, setColumns] = useState<ColumnVisibility>({ data: true, origem: true, valor: true, extrato: true });
  const [columnsPanelOpen, setColumnsPanelOpen] = useState(false);
  const [settleOpen, setSettleOpen] = useState(false);
  const [settling, setSettling] = useState(false);
  const [settlementDate, setSettlementDate] = useState(todayIso);
  const [description, setDescription] = useState("");
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [printOpen, setPrintOpen] = useState(false);
  const [listFilter, setListFilter] = useState<SettlementFilter | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // Dois cliques no mesmo instante liquidam uma vez só (o botão só desliga no desenho seguinte).
  const settleBusy = useRef(false);

  const load = useCallback(async () => {
    setState((prev) => ({ ...prev, loading: true, error: null }));
    const data = await fetchCommissionCalculations(context, {
      payeeId: professional.userId,
      from: from || undefined,
      to: to || undefined,
      limit: DENSE_LIST_FETCH_LIMIT,
    });
    if (data.source === "fallback") {
      setState({ items: [], total: 0, loading: false, error: data.fallbackReason ?? "Não foi possível carregar as remunerações.", refused: data.refused });
      return;
    }
    setState({ items: data.items, total: data.pagination.total, loading: false, error: null });
  }, [context, professional.userId, from, to]);

  useEffect(() => {
    setSelected(new Set());
    setFeedback(null);
    void load();
  }, [load]);

  const periodLabel = useMemo(() => formatPeriodLabel(from, to), [from, to]);

  // Totalizadores DERIVADOS (RN-REM-01) — total a pagar = soma dos amounts pendentes; liquidado = soma dos
  // liquidados; serviços = contagem. Nunca recalculado no backend nem fabricado.
  const totals = useMemo(() => {
    let toPay = 0;
    let settledTotal = 0;
    let settledCount = 0;
    for (const calc of state.items) {
      const amount = Number.isFinite(calc.amount) ? calc.amount : 0;
      if (isCalculationSettled(calc)) {
        settledTotal += amount;
        settledCount += 1;
      } else {
        toPay += amount;
      }
    }
    return { toPay, settledTotal, settledCount, count: state.items.length };
  }, [state.items]);

  const selectedItems = useMemo(() => state.items.filter((calc) => selected.has(calc.id)), [state.items, selected]);
  const selectedTotal = useMemo(
    () => selectedItems.reduce((sum, calc) => sum + (Number.isFinite(calc.amount) ? calc.amount : 0), 0),
    [selectedItems],
  );

  // O cartão recorta a lista já carregada. Trocar o filtro limpa a seleção: nada escondido entra na liquidação.
  const visibleItems = useMemo(
    () => (listFilter === null ? state.items : state.items.filter((calc) => isCalculationSettled(calc) === (listFilter === "settled"))),
    [state.items, listFilter],
  );
  const applyFilter = (next: SettlementFilter | null) => {
    setListFilter(next);
    setExpandedId(null);
    setSelected(new Set());
  };

  const allSelected = visibleItems.length > 0 && selected.size === visibleItems.length;

  const toggleRow = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleAll = useCallback(() => {
    setSelected((prev) => (prev.size === visibleItems.length ? new Set<string>() : new Set(visibleItems.map((calc) => calc.id))));
  }, [visibleItems]);

  const toggleColumn = useCallback((key: ColumnKey) => {
    setColumns((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  function handleExportCsv() {
    const { header, rows } = buildRemuneracoesCsv(professional.name, state.items);
    downloadCsv("remuneracoes.csv", header, rows);
  }

  async function handleSettle() {
    if (settleBusy.current || selected.size === 0) return;
    settleBusy.current = true;
    setSettling(true);
    const outcome = await settleCommissions(context, {
      calculationIds: [...selected],
      payeeId: professional.userId,
      from: from || undefined,
      to: to || undefined,
      settlementDate: settlementDate || undefined,
      description: description.trim() || undefined,
    });
    settleBusy.current = false;
    setSettling(false);
    setSettleOpen(false);
    if (outcome.kind === "ok") {
      setFeedback({ ok: true, message: describeSettlementResult(outcome.result) });
      setSelected(new Set());
      setDescription("");
      await load();
      return;
    }
    setFeedback({ ok: false, message: outcome.message });
    // A lista mudou desde a conferência → a seleção não vale mais: recomeça sobre a lista relida.
    if (outcome.kind === "selection_changed") setSelected(new Set());
    // 404 (linha desatualizada) ou lista mudada → recarrega para refletir o estado real.
    if (outcome.kind === "not_found" || outcome.kind === "selection_changed") await load();
  }

  const statementHref = `/fleet/statement/${professional.profileId}`;
  const activeColumns = (Object.keys(COLUMN_LABELS) as ColumnKey[]).filter((key) => columns[key]);
  const truncated = state.total > state.items.length;
  const noData = state.loading || Boolean(state.error);

  const kpiCards = [
    { filter: "pending", label: "Total a pagar", value: formatBRL(totals.toPay), hint: "remunerações pendentes", icon: Clock, iconBg: "var(--ps-aviso-fundo)", iconColor: "var(--ps-aviso)" },
    { filter: "settled", label: "Liquidado", value: formatBRL(totals.settledTotal), hint: "já creditado no extrato", icon: CheckCircle2, iconBg: "var(--ps-ok-fundo)", iconColor: "var(--ps-ok)" },
    { filter: null, label: "Serviços", value: formatCommissionCount(totals.count), hint: "todas as remunerações", icon: Receipt, iconBg: "var(--surface-panel-muted)", iconColor: "var(--color-status-info)" },
  ] as const;

  const originLabel = (calc: CommissionCalculation) => {
    const origin = describeCommissionOrigin(calc.sourceType, calc.sourceId);
    return origin.kind === "none" ? "—" : origin.label;
  };

  const tableColumns: DenseColumn<CommissionCalculation>[] = [
    {
      key: "select",
      header: "Seleção",
      width: 90,
      render: (calc) => (
        // A caixa é da seleção, não da linha: o clique e a tecla nela não abrem o detalhe.
        <label style={checkboxCellStyle} onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
          <input
            type="checkbox"
            checked={selected.has(calc.id)}
            onChange={() => toggleRow(calc.id)}
            aria-label={`Selecionar remuneração de ${formatCommissionDate(calc.createdAt)}`}
          />
        </label>
      ),
    },
    {
      key: "status",
      header: "Situação",
      render: (calc) => {
        const settled = isCalculationSettled(calc);
        return (
          <>
            <StatusDot settled={settled} /> <Chip tone={getSettlementTone(settled)}>{getSettlementLabel(settled)}</Chip>
          </>
        );
      },
    },
    ...(columns.data ? [{ key: "data", header: "Data", tabular: true, render: (calc: CommissionCalculation) => formatCommissionDate(calc.createdAt) }] : []),
    ...(columns.origem ? [{ key: "origem", header: "Origem", render: originLabel }] : []),
    ...(columns.valor ? [{ key: "valor", header: "Valor da remuneração", align: "right" as const, tabular: true, render: (calc: CommissionCalculation) => formatBRL(calc.amount) }] : []),
    ...(columns.extrato ? [{ key: "extrato", header: "Extrato", render: (calc: CommissionCalculation) => (isCalculationSettled(calc) ? "Lançado" : "—") }] : []),
  ];

  return (
    <Card
      title={`Conferência — ${professional.name}`}
      action={
        <div style={actionsStyle}>
          <Button type="button" size="sm" variant="ghost" onClick={onReopenFilter} aria-label="Trocar filtro de período e profissional">
            <Filter size={14} aria-hidden /> Trocar filtro
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={onBackToSummary} aria-label="Ver resumo por operador">
            <Users size={14} aria-hidden /> Ver resumo
          </Button>
        </div>
      }
    >
      <p style={mutedStyle}>Remunerações do profissional no período {periodLabel}.</p>

      {feedback ? (
        <div role="status" style={{ margin: "var(--space-10) 0" }}>
          <Chip tone={feedback.ok ? "success" : "danger"}>{feedback.ok ? "Liquidação concluída" : "Não concluído"}</Chip>{" "}
          <span style={mutedStyle}>{feedback.message}</span>
        </div>
      ) : null}

      {/* Totalizadores derivados */}
      <div className="pat-kpi-row pat-kpi-row--3" aria-busy={state.loading || undefined}>
        {kpiCards.map((card) => {
          const pressed = listFilter === card.filter;
          const marked = pressed && card.filter !== null;
          return (
            <KpiStatCard
              key={card.label}
              icon={card.icon}
              iconBg={card.iconBg}
              iconColor={card.iconColor}
              value={noData ? "—" : card.value}
              label={card.label}
              hint={noData ? "sem dado agora" : truncated ? `nos primeiros ${state.items.length}` : card.hint}
              pressed={pressed}
              border={marked ? PRESSED_BORDER : undefined}
              tag={marked ? PRESSED_TAG : undefined}
              onClick={() => applyFilter(pressed ? null : card.filter)}
            />
          );
        })}
      </div>

      <FilterChip label={listFilter === null ? null : listFilter === "settled" ? "Liquidado" : "Total a pagar"} onClear={() => applyFilter(null)} />

      {/* Barra de ações: seletor de colunas · CSV · imprimir · engrenagem (liquidar em lote) */}
      <div style={toolbarStyle}>
        <div style={actionsStyle}>
          <Button type="button" size="sm" variant="secondary" onClick={() => setColumnsPanelOpen((open) => !open)} aria-expanded={columnsPanelOpen} aria-label="Selecionar colunas visíveis">
            Colunas
          </Button>
          <Button type="button" size="sm" variant="secondary" onClick={handleExportCsv} disabled={state.items.length === 0} aria-label="Exportar remunerações em CSV">
            <FileDown size={14} aria-hidden /> Exportar CSV
          </Button>
          <Button type="button" size="sm" variant="secondary" onClick={() => setPrintOpen(true)} disabled={state.items.length === 0} aria-label="Imprimir remunerações">
            <Printer size={14} aria-hidden /> Imprimir
          </Button>
        </div>
        <div style={actionsStyle}>
          {selected.size > 0 ? (
            <span style={mutedStyle}>
              {formatCommissionCount(selected.size)} selecionada(s) · {formatBRL(selectedTotal)}
            </span>
          ) : null}
          {canSettle ? (
            <Button
              type="button"
              size="sm"
              onClick={() => setSettleOpen(true)}
              disabled={selected.size === 0 || settling}
              aria-label="Liquidar remunerações selecionadas"
              title={selected.size === 0 ? "Selecione ao menos uma remuneração" : "Liquidar selecionadas"}
            >
              <Settings size={14} aria-hidden /> Liquidar
            </Button>
          ) : null}
        </div>
      </div>

      {columnsPanelOpen ? (
        <div style={columnsPanelStyle} role="group" aria-label="Colunas visíveis">
          {(Object.keys(COLUMN_LABELS) as ColumnKey[]).map((key) => (
            <Checkbox key={key} label={COLUMN_LABELS[key]} checked={columns[key]} onChange={() => toggleColumn(key)} />
          ))}
        </div>
      ) : null}

      {/* Estados §7 */}
      {state.loading ? <Skeleton lines={5} /> : null}

      {!state.loading && state.error ? (
        state.refused ? (
          <StatePanel tone="forbidden" embedded title="Acesso não permitido" detail="Seu perfil não pode ver estas remunerações. Peça ao administrador da organização." />
        ) : (
          <StatePanel
            tone="error"
            embedded
            title="Não foi possível carregar as remunerações"
            detail={state.error}
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void load()} />}
          />
        )
      ) : null}

      {!state.loading && !state.error && visibleItems.length === 0 ? (
        <StatePanel
          tone="empty"
          embedded
          title={listFilter === null ? "Sem remunerações no período" : "Nenhuma remuneração neste filtro"}
          detail={
            listFilter === null
              ? "Nenhuma remuneração foi calculada para este profissional no período selecionado. Ajuste o filtro para consultar outro intervalo."
              : "Tire o filtro para ver as outras remunerações do período."
          }
        />
      ) : null}

      {!state.loading && !state.error && visibleItems.length > 0 ? (
        <div style={scrollAreaStyle}>
          <label style={{ ...checkboxCellStyle, gap: "var(--space-8)" }}>
            <input type="checkbox" checked={allSelected} onChange={toggleAll} aria-label="Selecionar todas as remunerações" />
            <span style={mutedStyle}>Selecionar todas as da lista</span>
          </label>
          <DenseTable
            rows={visibleItems}
            keyForRow={(calc) => calc.id}
            columns={tableColumns}
            sort={null}
            onSort={() => undefined}
            onRowClick={(calc) => setExpandedId((current) => (current === calc.id ? null : calc.id))}
            expandedKey={expandedId}
            renderDetail={(calc) => (
              <div className="pat-ab-detail-content">
                <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
                  <div className="pat-ab-detail-col">
                    <DetailProp label="Profissional">{professional.name}</DetailProp>
                    <DetailProp label="Origem">
                      <OriginCell sourceType={calc.sourceType} sourceId={calc.sourceId} />
                    </DetailProp>
                    <DetailProp label="Data">{formatCommissionDate(calc.createdAt)}</DetailProp>
                  </div>
                  <div className="pat-ab-detail-col">
                    <DetailProp label="Valor da remuneração">{formatBRL(calc.amount)}</DetailProp>
                    <DetailProp label="Situação">{getSettlementLabel(isCalculationSettled(calc))}</DetailProp>
                    <DetailProp label="Liquidada em">{calc.settledAt ? formatCommissionDate(calc.settledAt) : "—"}</DetailProp>
                  </div>
                </div>
                {isCalculationSettled(calc) ? (
                  <div className="pat-ab-detail-actions">
                    <Link to={statementHref} aria-label="Ver lançamento no extrato do profissional">
                      <ExternalLink size={13} aria-hidden /> Ver no extrato
                    </Link>
                  </div>
                ) : null}
              </div>
            )}
          />
          {activeColumns.length === 0 ? <p style={mutedStyle}>Nenhuma coluna adicional visível.</p> : null}
        </div>
      ) : null}

      {settleOpen ? (
        <Modal title="Liquidar remunerações" open onClose={() => setSettleOpen(false)}>
          <p style={mutedStyle}>
            {formatCommissionCount(selected.size)} remuneração(ões) selecionada(s) · total {formatBRL(selectedTotal)}. Cada
            uma gera um crédito no extrato do profissional.
          </p>
          <div style={{ marginTop: "var(--space-14)" }}>
            <div style={modalFieldStyle}>
              <Input
                label="Data da liquidação"
                type="date"
                value={settlementDate}
                onChange={(event) => setSettlementDate(event.target.value)}
                aria-label="Data da liquidação"
              />
            </div>
            <div style={modalFieldStyle}>
              <Input
                label="Descrição (opcional)"
                type="text"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                aria-label="Descrição da liquidação"
                maxLength={2000}
              />
            </div>
          </div>
          <footer style={modalFooterStyle}>
            <Button type="button" variant="ghost" onClick={() => setSettleOpen(false)} disabled={settling}>
              Voltar
            </Button>
            <Button type="button" onClick={() => void handleSettle()} disabled={settling}>
              {settling ? "Liquidando…" : "Confirmar liquidação"}
            </Button>
          </footer>
        </Modal>
      ) : null}

      {printOpen ? (
        <PrintRemuneracoesModal
          professionalName={professional.name}
          periodLabel={periodLabel}
          calculations={state.items}
          total={totals.toPay}
          onClose={() => setPrintOpen(false)}
        />
      ) : null}
    </Card>
  );
}

// Célula "Origem" — delega ao descritor puro: OS (work_order) com id → link; demais → rótulo PT-BR; sem tipo → "—".
function OriginCell({ sourceType, sourceId }: { readonly sourceType: string | null; readonly sourceId: string | null }) {
  const origin = describeCommissionOrigin(sourceType, sourceId);
  if (origin.kind === "none") return <span style={mutedStyle}>—</span>;
  if (origin.kind === "link") {
    return (
      <Link to={origin.href} aria-label={`Abrir ordem de serviço ${sourceId}`}>
        <ExternalLink size={13} aria-hidden /> {origin.label}
      </Link>
    );
  }
  return <span>{origin.label}</span>;
}

export default ConferenciaRemuneracoesView;
