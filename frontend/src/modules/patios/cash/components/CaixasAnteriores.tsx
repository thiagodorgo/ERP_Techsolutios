import { useEffect, useState } from "react";

import { DenseTable, type DenseColumn } from "../../../../components/dense-list";
import { DetailProp, StaleDataBanner, StatePanel, StatePanelAction, StatusPill, TablePager } from "../../../../components/patterns";
import { Modal, Skeleton } from "../../../../components/ui";
import { formatMoney } from "../../charges/charges.adapter";
import { cashTime } from "../../release/cash/yard-cash-session.adapter";
import type { ReleaseApiContext } from "../../release/release.types";
import { cashToday } from "../cash-page.adapter";
import { CASH_PAGE_SIZES } from "../cash-page.service";
import type { CashHistory, CashHistoryFilters, CashHistoryItem, CashSource } from "../cash-page.types";
import { useCashHistoryDetail } from "../useCashPage";

const day = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short" });
const dateOf = (at: string) => day.format(new Date(at));
const dateTime = (at: string) => `${dateOf(at)} às ${cashTime(at)}`;
const showMoney = (money: string | null) => money === null ? "—" : formatMoney(money);
const DAY_MS = 86_400_000;
export const DEFAULT_CASH_HISTORY: CashHistoryFilters = { period: "30", onlyToReview: false, limit: CASH_PAGE_SIZES[0], offset: 0 };

function differenceLabel(value: string | null): string {
  if (value === null) return "—";
  if (value === "0.00") return "Bateu";
  return value.startsWith("-") ? `Faltou ${formatMoney(value.slice(1))}` : `Sobrou ${formatMoney(value)}`;
}

type HistoryProps = {
  readonly source: CashSource<CashHistory>;
  readonly filters: CashHistoryFilters;
  readonly showYard: boolean;
  readonly compact: boolean;
  readonly mobile: boolean;
  readonly context: ReleaseApiContext;
  readonly onFilters: (filters: CashHistoryFilters) => void;
  readonly onRetry: () => void;
};

export function CaixasAnteriores({ source, filters, showYard, compact, mobile, context, onFilters, onRetry }: HistoryProps) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [movements, setMovements] = useState<CashHistoryItem | null>(null);
  const [people, setPeople] = useState<CashHistory["people"]>([]);
  const report = source.forbidden ? null : source.data;
  const returnedPeople = report?.people;
  useEffect(() => {
    if (returnedPeople) setPeople(returnedPeople);
  }, [returnedPeople]);
  const change = (next: Partial<CashHistoryFilters>) => {
    setExpanded(null);
    setMovements(null);
    onFilters({ ...filters, offset: 0, ...next });
  };
  return (
    <section aria-label="Caixas anteriores">
      {source.forbidden ? (
        <StatePanel embedded tone="forbidden" title="Acesso ao histórico não permitido" detail="O seu acesso não inclui os caixas anteriores." />
      ) : (
        <>
          <HistoryFilters filters={filters} people={returnedPeople ?? people} onChange={change} />
          {source.failed && report ? <StaleDataBanner lastUpdatedAt={source.updatedAt} onRetry={onRetry} /> : null}
          {!report ? (
            source.failed ? <StatePanel embedded tone="error" title="Não foi possível carregar os caixas anteriores" detail="Tente consultar o histórico novamente." actions={<StatePanelAction label="Tentar de novo" onClick={onRetry} />} />
              : <Skeleton lines={5} />
          ) : report.items.length === 0 ? (
            <StatePanel embedded tone="empty"
              title={filters.offset > 0 ? "Esta página não tem mais caixas" : "Nenhum caixa encontrado"}
              detail={filters.offset > 0 ? "Volte ao início dos resultados." : "Altere o período ou os filtros para consultar outros fechamentos."}
              actions={filters.offset > 0 ? <StatePanelAction label="Voltar ao começo" onClick={() => change({ offset: 0 })} /> : undefined} />
          ) : (
            <>
              <div style={{ overflowX: "auto" }}>
                <DenseTable rows={report.items} columns={historyColumns(showYard, compact, mobile)} keyForRow={(row) => row.id}
                  sort={null} onSort={() => undefined} expandedKey={expanded} detailColumnWidth={mobile ? 30 : 40}
                  onRowClick={(row) => setExpanded((id) => id === row.id ? null : row.id)}
                  renderDetail={(row) => <HistoryDetail row={row} compact={compact} onMovements={() => setMovements(row)} />} />
              </div>
              <TablePager pageSize={filters.limit} pageSizeOptions={CASH_PAGE_SIZES} onPageSize={(limit) => change({ limit })}
                rangeLabel={`${filters.offset + 1}–${filters.offset + report.items.length} de ${report.total}`}
                canPrev={filters.offset > 0} canNext={filters.offset + report.items.length < report.total}
                onPrev={() => change({ offset: Math.max(0, filters.offset - filters.limit) })}
                onNext={() => change({ offset: filters.offset + filters.limit })} />
            </>
          )}
        </>
      )}
      {movements && !source.forbidden ? <ClosedCashMovements key={movements.id} row={movements} context={context} onClose={() => setMovements(null)} /> : null}
    </section>
  );
}

function HistoryFilters({ filters, people, onChange }: {
  readonly filters: CashHistoryFilters;
  readonly people: CashHistory["people"];
  readonly onChange: (filters: Partial<CashHistoryFilters>) => void;
}) {
  const today = cashToday(new Date());
  const [from, setFrom] = useState(filters.from ?? today);
  const [to, setTo] = useState(filters.to ?? today);
  const [invalid, setInvalid] = useState(false);
  return (
    <>
      <div className="cx-movimento__filtros" style={{ alignItems: "end" }}>
        <label className="ui-field">
          <span>Período</span>
          <select className="ui-input" name="periodo-caixa" value={filters.period} onChange={(event) => {
            const period = event.target.value;
            setInvalid(false);
            if (period === "custom") {
              onChange({ period });
            } else if (period === "7") {
              const weekStart = new Date(Date.parse(today) - 6 * DAY_MS).toISOString().slice(0, 10);
              onChange({ period, from: weekStart, to: today, personId: undefined });
            } else {
              onChange({ period: "30", from: undefined, to: undefined, personId: undefined });
            }
          }}>
            <option value="30">Últimos 30 dias</option>
            <option value="7">Últimos 7 dias</option>
            <option value="custom">Escolher as datas</option>
          </select>
        </label>
        <label className="ui-field">
          <span>Pessoa</span>
          <select className="ui-input" name="pessoa-caixa" value={filters.personId ?? ""} onChange={(event) => onChange({ personId: event.target.value || undefined })}>
            <option value="">Todas</option>
            {people.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <button type="button" className="pat-btn" aria-pressed={filters.onlyToReview} onClick={() => onChange({ onlyToReview: !filters.onlyToReview })}>Só com diferença a conferir</button>
      </div>
      {filters.period === "custom" ? (
        <>
          <form className="cx-movimento__filtros" style={{ alignItems: "end" }} onSubmit={(event) => {
            event.preventDefault();
            const span = Date.parse(to) - Date.parse(from);
            const valid = Number.isFinite(span) && span >= 0 && span < 366 * DAY_MS;
            setInvalid(!valid);
            if (valid) onChange({ from, to, personId: undefined });
          }}>
            <label className="ui-field"><span>De</span><input className="ui-input" name="historico-de" type="date" required value={from} onChange={(event) => setFrom(event.target.value)} /></label>
            <label className="ui-field"><span>Até</span><input className="ui-input" name="historico-ate" type="date" required value={to} onChange={(event) => setTo(event.target.value)} /></label>
            <button type="submit" className="pat-btn">Aplicar período</button>
          </form>
          {invalid ? <p className="cx-falha" role="alert">Escolha datas em ordem, em um período de até 366 dias.</p> : null}
        </>
      ) : null}
    </>
  );
}

function historyColumns(showYard: boolean, compact: boolean, mobile: boolean): readonly DenseColumn<CashHistoryItem>[] {
  const columns: DenseColumn<CashHistoryItem>[] = [
    { key: "day", header: "Dia", render: (row) => <strong>{dateOf(row.openedAt)}</strong> },
  ];
  if (showYard && !mobile) columns.push({ key: "yard", header: "Pátio", render: (row) => row.yardName });
  if (!compact) {
    columns.push(
      { key: "hours", header: "Horário", render: (row) => row.closedAt ? `${cashTime(row.openedAt)} às ${cashTime(row.closedAt)}` : cashTime(row.openedAt) },
      { key: "people", header: "Abriu e fechou", render: (row) => row.closedBy && row.closedBy !== row.openedBy ? `${row.openedBy} e ${row.closedBy}` : row.openedBy },
    );
  }
  if (!mobile) columns.push(
    { key: "expected", header: "Devia ter", align: "right", tabular: true, render: (row) => showMoney(row.expected) },
    { key: "counted", header: "Contado", align: "right", tabular: true, render: (row) => <strong>{showMoney(row.counted)}</strong> },
  );
  columns.push(
    { key: "difference", header: "Diferença", render: (row) => row.difference === null ? "—" : <StatusPill sm
      label={differenceLabel(row.difference)} bg={row.difference === "0.00"
        ? "color-mix(in srgb, var(--color-status-success) 14%, var(--surface-panel))"
        : "color-mix(in srgb, var(--color-status-warning) 14%, var(--surface-panel))"} fg={row.difference === "0.00" ? "var(--color-status-success)" : "var(--color-status-escalated)"} /> },
  );
  return columns;
}

function HistoryDetail({ row, compact, onMovements }: { readonly row: CashHistoryItem; readonly compact: boolean; readonly onMovements: () => void }) {
  return (
    <>
      <div className="pat-ab-detail-grid" style={compact ? { gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 160px), 1fr))" } : undefined}>
        <div className="pat-ab-detail-col">
          <DetailProp label="Aberto por">{`${row.openedBy}, ${dateTime(row.openedAt)}`}</DetailProp>
          <DetailProp label="Fechado por">{[row.closedBy, row.closedAt ? dateTime(row.closedAt) : null].filter(Boolean).join(", ") || "—"}</DetailProp>
          <DetailProp label="Pátio">{row.yardName}</DetailProp>
          {row.accountName ? <DetailProp label="Conta">{row.accountName}</DetailProp> : null}
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Troco inicial">{showMoney(row.opening)}</DetailProp>
          {row.previousCounted !== null ? <DetailProp label="Contado no fechamento anterior">{`${showMoney(row.previousCounted)} · ${row.previousCounted === row.opening ? "Mesmo valor do troco inicial" : "Valor diferente do troco inicial"}`}</DetailProp> : null}
          <DetailProp label="Quitações em dinheiro">{showMoney(row.received)}</DetailProp>
          <DetailProp label="Outras entradas">{showMoney(row.otherInflow)}</DetailProp>
          <DetailProp label="Outras saídas">{showMoney(row.otherOutflow)}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Devia ter">{showMoney(row.expected)}</DetailProp>
          <DetailProp label="Contado">{showMoney(row.counted)}</DetailProp>
          <DetailProp label="Diferença">{differenceLabel(row.difference)}</DetailProp>
          {row.differenceJustification ? <DetailProp label="Motivo escrito no fechamento">{row.differenceJustification}</DetailProp> : null}
        </div>
      </div>
      <div className="pat-ab-detail-actions">
        <button type="button" className="pat-btn" onClick={onMovements}>Ver as entradas e saídas deste caixa</button>
      </div>
    </>
  );
}

function ClosedCashMovements({ row, context, onClose }: { readonly row: CashHistoryItem; readonly context: ReleaseApiContext; readonly onClose: () => void }) {
  const [page, setPage] = useState({ limit: 20, offset: 0 });
  const { source, refresh } = useCashHistoryDetail(context, row.id, page.limit, page.offset);
  const detail = source.forbidden ? null : source.data;
  return (
    <Modal open size="lg" title="Entradas e saídas do caixa" onClose={onClose}>
      <div className="quitacao" onKeyDown={(event) => { if (event.key === "Escape") onClose(); }}>
        <p className="quitacao__veiculo">{row.yardName} · {dateOf(row.openedAt)}</p>
        {source.failed ? <StatePanel embedded tone={source.forbidden ? "forbidden" : "error"} title="Não foi possível carregar as entradas e saídas"
          detail={source.forbidden ? "Seu acesso não inclui os lançamentos deste caixa." : "Tente consultar os lançamentos novamente."}
          actions={source.forbidden ? undefined : <StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />} /> : null}
        {!detail && !source.failed ? <Skeleton lines={5} /> : null}
        {detail && detail.receipts.length === 0 ? <p>Nenhuma entrada ou saída registrada.</p> : null}
        {detail && detail.receipts.length > 0 ? (
          <ul className="caixa-patio__recebimentos" tabIndex={0}>
            {detail.receipts.map((receipt, index) => (
              <li key={index}>
                <span>{dateTime(receipt.occurredAt)}</span>
                <span className="caixa-patio__quem">
                  {receipt.origin === "other_out" ? "Outra saída" : receipt.origin === "other" ? "Outra entrada" : "Quitação"}
                  {receipt.receivedBy ? ` · ${receipt.receivedBy}` : ""}
                  {receipt.postClosure ? " · Depois do fechamento" : ""}
                </span>
                <strong>{showMoney(receipt.amount)}</strong>
              </li>
            ))}
          </ul>
        ) : null}
        {detail && (detail.receiptTotal > CASH_PAGE_SIZES[0] || page.offset > 0) ? (
          <TablePager pageSize={page.limit} pageSizeOptions={CASH_PAGE_SIZES} onPageSize={(limit) => setPage({ limit, offset: 0 })}
            rangeLabel={detail.receipts.length === 0 ? `0 de ${detail.receiptTotal}` : `${page.offset + 1}–${page.offset + detail.receipts.length} de ${detail.receiptTotal}`}
            canPrev={page.offset > 0} canNext={page.offset + detail.receipts.length < detail.receiptTotal}
            onPrev={() => setPage({ ...page, offset: Math.max(0, page.offset - page.limit) })}
            onNext={() => setPage({ ...page, offset: page.offset + page.limit })} />
        ) : null}
        <footer className="quitacao__rodape">
          <button type="button" className="ui-button ui-button--secondary" onClick={onClose}>Fechar janela</button>
        </footer>
      </div>
    </Modal>
  );
}
