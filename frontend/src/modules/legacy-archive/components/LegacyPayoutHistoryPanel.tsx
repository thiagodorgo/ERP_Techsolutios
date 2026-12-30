import { Filter, Search, X } from "lucide-react";
import React, { useEffect, useId, useRef, useState } from "react";

import { DenseTable, type DenseColumn } from "../../../components/dense-list";
import { DetailProp, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../components/patterns";
import { Button, Skeleton } from "../../../components/ui";
import { ActiveFilterChips } from "../../process-reports/pages/ProcessMovementsPage";
import { legacyDay, legacyMoney, ROLE_LABEL } from "../legacy-payout-history.service";
import type { LegacyPayoutFilters, LegacyPayoutGroup, LegacyPayoutPage, LegacyPayoutPart, LegacyPayoutStatusView } from "../legacy-payout-history.types";
import { useLegacyPayoutHistory } from "../useLegacyPayoutHistory";

// B-LEG-M05-04b / M05-10 (F2) — "Repasse do sistema antigo": como o sistema antigo gravou, só leitura. Sem ação de pagar,
// baixar ou recalcular; o mesmo painel serve à aba de Repasse e ao detalhe do processo (`processId`).

/** `embedded`: dentro do detalhe do processo, sem indicador nem filtros. */
export function LegacyPayoutHistoryPanel({ processId, embedded = false, tabs }: {
  readonly processId?: string;
  readonly embedded?: boolean;
  readonly tabs?: React.ReactNode;
}) {
  const [filters, setFilters] = useState<LegacyPayoutFilters>({ processId });
  const model = useLegacyPayoutHistory({ ...filters, processId }, true);
  return <LegacyPayoutHistoryContent {...model} filters={filters} embedded={embedded} tabs={tabs} onFilters={setFilters} onRetry={() => void model.refresh()} onMore={() => void model.loadMore()} />;
}

export type LegacyPayoutHistoryContentProps = {
  readonly status: LegacyPayoutStatusView;
  readonly page: LegacyPayoutPage | null;
  readonly stale: boolean;
  readonly updatedAt: string | null;
  readonly loadingMore: boolean;
  readonly filters: LegacyPayoutFilters;
  readonly embedded?: boolean;
  readonly tabs?: React.ReactNode;
  readonly onFilters: (filters: LegacyPayoutFilters) => void;
  readonly onRetry: () => void;
  readonly onMore: () => void;
};

const LOADED_FILTERS = {
  amount: { label: "Com valor gravado", matches: (group: LegacyPayoutGroup) => group.amountCents !== null },
  parts: { label: "Com partes gravadas", matches: (group: LegacyPayoutGroup) => group.parts.length > 0 },
  missingStatus: { label: "Sem situação", matches: hasNoStatus },
};
type LoadedFilter = keyof typeof LOADED_FILTERS;

export function LegacyPayoutHistoryContent(props: LegacyPayoutHistoryContentProps) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [loadedFilter, setLoadedFilter] = useState<LoadedFilter | null>(null);
  const dateDialog = useRef<HTMLDialogElement>(null);
  const dateDialogId = useId();
  const { page, status, filters, embedded = false } = props;
  const filtered = Boolean(filters.from || filters.to || filters.status);
  const facet = loadedFilter ? LOADED_FILTERS[loadedFilter] : null;
  const rows = facet ? page?.groups.filter(facet.matches) : page?.groups;
  const resetFilters = () => {
    setLoadedFilter(null);
    setExpanded(null);
    props.onFilters({ processId: filters.processId });
  };
  const applyFilters = (next: LegacyPayoutFilters) => {
    setExpanded(null);
    props.onFilters(next);
  };
  const heading = (actions?: React.ReactNode) => (
    <PageHeader kicker="FINANCEIRO" title="Repasse" subtitle={page?.groups[0]?.warning ?? "Consulte os repasses gravados no sistema antigo."} actions={actions} />
  );
  if (status === "forbidden") {
    return (
      <>
        {embedded ? null : <>{heading()}{props.tabs}</>}
        <StatePanel embedded={embedded} tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar o repasse do sistema antigo." />
      </>
    );
  }
  const chips = [
    ...(filters.from ? [{ key: "from", label: `De ${legacyDay(filters.from)}`, clear: () => props.onFilters({ ...filters, from: undefined }) }] : []),
    ...(filters.to ? [{ key: "to", label: `Até ${legacyDay(filters.to)}`, clear: () => props.onFilters({ ...filters, to: undefined }) }] : []),
    ...(filters.status ? [{ key: "status", label: `Situação: ${filters.status}`, clear: () => props.onFilters({ ...filters, status: undefined }) }] : []),
    ...(facet ? [{ key: "loaded", label: facet.label, clear: () => setLoadedFilter(null) }] : []),
  ];
  return (
    <div data-repasse-antigo="" className="page-stack">
      {embedded ? <h3 style={{ margin: 0, fontSize: 13 }}>Repasse do sistema antigo</h3> : (
        <>
          {heading(
            <button type="button" className="pat-btn" aria-haspopup="dialog" aria-controls={dateDialogId} onClick={() => dateDialog.current?.showModal()}>
              <Filter size={14} aria-hidden="true" /> Filtrar
            </button>,
          )}
          <LegacyDateFilters id={dateDialogId} dialog={dateDialog} filters={filters} onFilters={applyFilters} />
          <LegacySummary page={page} filtered={filtered} loadedFilter={loadedFilter} onReset={resetFilters} onSelect={(next) => {
            setExpanded(null);
            setLoadedFilter((current) => current === next ? null : next);
          }} />
        </>
      )}
      {props.stale ? <StaleDataBanner lastUpdatedAt={props.updatedAt} onRetry={() => props.onRetry()} /> : null}
      <section className="ui-card rep-ant-lista" aria-label="Repasses do sistema antigo">
        {embedded ? null : (
          <div className="pat-os-toolbar">
            {props.tabs}
            <LegacyStatusFilter key={filters.status ?? ""} filters={filters} onFilters={(next) => {
              setLoadedFilter(null);
              applyFilters(next);
            }} />
            {page ? <span className="pat-os-count">{integer(page.total)} {page.total === 1 ? "repasse" : "repasses"}</span> : null}
          </div>
        )}
        <ActiveFilterChips chips={chips} />
        {status === "loading" ? <div className="pat-skel" data-state="loading"><Skeleton lines={5} /></div> : null}
        {status === "error" ? <StatePanel embedded tone="error" title="Não foi possível carregar o repasse antigo" detail="Nada foi alterado. Tente novamente." actions={<StatePanelAction label="Tentar novamente" onClick={props.onRetry} />} /> : null}
        {status === "empty" ? <StatePanel embedded tone="empty" title={filtered ? "Nenhum repasse antigo com estes filtros" : "Nenhum repasse do sistema antigo"} detail={filtered ? "Mude ou limpe os filtros para ver outros." : "Não há repasse gravado pelo sistema antigo para mostrar aqui."} /> : null}
        {status === "ready" && page && rows ? (
          <>
            {embedded ? {embedded ? <p className="rp-nota rep-ant-aviso">{page.groups[0]?.warning}</p> : null} : null}
            {rows.length === 0 ? <StatePanel embedded tone="empty" title="Nenhum repasse carregado atende ao filtro" detail={page.nextCursor ? "Carregue mais registros para continuar a consulta." : "Remova o filtro para ver os demais repasses."} /> : (
              <div className="rep-ant-tabela">
                <DenseTable
                  rows={rows} keyForRow={(group) => group.id} columns={COLUMNS} sort={null} onSort={() => undefined} expandedKey={expanded} detailColumnWidth={28}
                  onRowClick={(group) => setExpanded((current) => (current === group.id ? null : group.id))} cellTitle={cellText}
                  renderDetail={(group) => <LegacyGroupDetail group={group} />}
                />
              </div>
            )}
            <div className="rep-ant-paginacao">
              <span>{facet ? `${integer(rows.length)} de ${integer(page.groups.length)} carregados` : `${integer(page.groups.length)} de ${integer(page.total)}`}</span>
              {page.nextCursor ? <Button type="button" size="sm" variant="secondary" disabled={props.loadingMore} onClick={() => props.onMore()}>{props.loadingMore ? "Carregando…" : "Carregar mais"}</Button> : null}
            </div>
          </>
        ) : null}
      </section>
    </div>
  );
}

function integer(value: number) {
  return value.toLocaleString("pt-BR");
}

function hasNoStatus(group: LegacyPayoutGroup) {
  return group.status === null && group.parts.every((part) => part.status === null);
}

function LegacySummary({ page, filtered, loadedFilter, onReset, onSelect }: {
  readonly page: LegacyPayoutPage | null;
  readonly filtered: boolean;
  readonly loadedFilter: LoadedFilter | null;
  readonly onReset: () => void;
  readonly onSelect: (filter: LoadedFilter) => void;
}) {
  const groups = page?.groups;
  const amounts = groups?.flatMap(({ amountCents }) => amountCents === null ? [] : [amountCents]);
  const sum = amounts?.reduce((total, amount) => total + amount, 0) ?? 0;
  const value = amounts?.length && Number.isSafeInteger(sum) ? legacyMoney(sum) : "—";
  const parts = groups?.reduce((total, group) => total + group.parts.length, 0);
  const missing = groups?.filter(hasNoStatus).length;
  return (
    <div className="pat-kpi-row pat-kpi-row--4 rep-ant-indicadores" role="group" aria-label="Resumo dos repasses antigos">
      <KpiStatCard value={page ? integer(page.total) : "—"} label="Repasses antigos" hint={filtered || loadedFilter ? "Limpar filtros" : "No resultado da consulta"} ariaLabel="Repasses gravados: ver todos" onClick={filtered || loadedFilter ? onReset : undefined} />
      <KpiStatCard value={value} label="Valor total" hint="Dos valores carregados" ariaLabel="Valor total: filtrar repasses com valor gravado" pressed={loadedFilter === "amount"} onClick={groups ? () => onSelect("amount") : undefined} />
      <KpiStatCard value={parts === undefined ? "—" : integer(parts)} label="Partes" hint="Nos carregados" ariaLabel="Partes: filtrar repasses com partes" pressed={loadedFilter === "parts"} onClick={groups ? () => onSelect("parts") : undefined} />
      <KpiStatCard value={missing === undefined ? "—" : integer(missing)} label="Sem situação" hint="Nos carregados" pressed={loadedFilter === "missingStatus"} onClick={groups ? () => onSelect("missingStatus") : undefined} />
    </div>
  );
}

function LegacyStatusFilter({ filters, onFilters }: { readonly filters: LegacyPayoutFilters; readonly onFilters: (next: LegacyPayoutFilters) => void }) {
  const [status, setStatus] = useState(filters.status ?? "");
  return (
    <form role="search" className="rep-ant-situacao" aria-label="Filtrar pela situação gravada" onSubmit={(event) => {
      event.preventDefault();
      onFilters({ ...filters, status: status.trim() || undefined });
    }}>
      <label htmlFor="rep-ant-sit">Situação</label>
      <input id="rep-ant-sit" type="search" placeholder="Todas" maxLength={80} autoComplete="off" value={status} onChange={(event) => setStatus(event.target.value)} />
      <button type="submit" className="pat-btn" aria-label="Buscar situação"><Search size={14} aria-hidden="true" /></button>
    </form>
  );
}

function LegacyDateFilters({ id, dialog, filters, onFilters }: {
  readonly id: string;
  readonly dialog: React.RefObject<HTMLDialogElement | null>;
  readonly filters: LegacyPayoutFilters;
  readonly onFilters: (next: LegacyPayoutFilters) => void;
}) {
  const [from, setFrom] = useState(filters.from ?? "");
  const [to, setTo] = useState(filters.to ?? "");
  useEffect(() => {
    setFrom(filters.from ?? "");
    setTo(filters.to ?? "");
  }, [filters.from, filters.to]);
  const invalid = Boolean(from && to && from > to);
  const close = () => dialog.current?.close();
  const helpId = id + "-help";
  return (
    <dialog
      ref={dialog}
      id={id}
      className="ui-modal rep-ant-janela"
      aria-labelledby={id + "-title"}
      onClose={() => {
        setFrom(filters.from ?? "");
        setTo(filters.to ?? "");
      }}
    >
      <header>
        <h2 id={id + "-title"}>Filtrar repasses antigos</h2>
        <button type="button" onClick={close} aria-label="Fechar"><X size={18} aria-hidden="true" /></button>
      </header>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (invalid) return;
        onFilters({ ...filters, from: from || undefined, to: to || undefined });
        close();
      }}>
        <div className="rep-ant-datas">
          <div className="pat-filter-field">
            <label htmlFor={id + "-from"}>Data inicial</label>
            <input id={id + "-from"} type="date" value={from} aria-describedby={helpId} onChange={(event) => setFrom(event.target.value)} />
          </div>
          <div className="pat-filter-field">
            <label htmlFor={id + "-to"}>Data final</label>
            <input id={id + "-to"} type="date" value={to} aria-describedby={helpId} aria-invalid={invalid || undefined} onChange={(event) => setTo(event.target.value)} />
          </div>
          <p id={helpId} className="rp-nota">O período usa a data gravada no repasse. Deixe as datas em branco para consultar todo o histórico.</p>
        </div>
        {invalid ? <p className="rep-ant-erro" role="alert">A data final deve ser igual ou posterior à inicial.</p> : null}
        <footer className="rep-ant-acoes">
          <button className="pat-btn" type="button" onClick={close}>Cancelar</button>
          <button className="pat-btn pat-btn--primary" type="submit" disabled={invalid}>Aplicar filtros</button>
        </footer>
      </form>
    </dialog>
  );
}

const COLUMNS: readonly DenseColumn<LegacyPayoutGroup>[] = [
  { key: "date", header: "Data", width: "78px", tabular: true, render: (group) => cellText(group, "date") },
  { key: "charge", header: "Cobrança antiga", render: (group) => cellText(group, "charge") },
  { key: "status", header: "Situação gravada", width: "25%", render: (group) => cellText(group, "status") },
  { key: "amount", header: "Valor", width: "78px", align: "right", tabular: true, render: (group) => cellText(group, "amount") },
  { key: "tax", header: "Impostos", width: "68px", align: "right", tabular: true, render: (group) => cellText(group, "tax") },
  {
    key: "record", header: "Registro", width: "84px",
    render: (group) => <StatusPill sm label={cellText(group, "record")}
      bg={group.incomplete ? "var(--tela-aviso-fundo)" : "var(--tela-neutro-fundo)"}
      fg={group.incomplete ? "var(--tela-aviso-forte)" : "var(--tela-texto-2)"} />,
  },
];

function cellText(group: LegacyPayoutGroup, key: string): string {
  switch (key) {
    case "date": return legacyDay(group.date);
    case "charge": return group.legacyChargeLabel;
    case "status": return group.status ?? (hasNoStatus(group) ? "Sem situação" : "Diferente entre as partes");
    case "amount": return legacyMoney(group.amountCents);
    case "tax": return legacyMoney(group.taxCents);
    default: return group.incomplete ? "Incompleto" : "Completo";
  }
}

const PART_COLUMNS: readonly DenseColumn<LegacyPayoutPart>[] = [
  { key: "role", header: "Parte", render: (part) => ROLE_LABEL[part.role] },
  { key: "status", header: "Situação", render: (part) => part.status ?? "—" },
  { key: "amount", header: "Valor", align: "right", tabular: true, render: (part) => legacyMoney(part.amountCents) },
  { key: "balance", header: "Saldo", align: "right", tabular: true, render: (part) => legacyMoney(part.balanceCents) },
  { key: "fee", header: "Tarifa", align: "right", tabular: true, render: (part) => legacyMoney(part.feeCents) },
  { key: "tax", header: "Impostos", align: "right", tabular: true, render: (part) => legacyMoney(part.taxCents) },
  { key: "municipal", header: "Imposto do município", align: "right", tabular: true, render: (part) => legacyMoney(part.municipalTaxCents) },
];

function LegacyGroupDetail({ group }: { readonly group: LegacyPayoutGroup }) {
  const parts = group.parts.map((part, index) => ({ ...part, key: String(index) }));
  return (
    <div className="pat-ab-detail-content" data-repasse-antigo-detalhe="">
      {group.incomplete ? <p role="note" className="pat-banner pat-banner--warning">O registro antigo está incompleto: o par Pátio e Gestor não veio inteiro. Campos ausentes aparecem como "—".</p> : null}
      <div className="pat-ab-detail-grid rep-ant-propriedades">
        <div className="pat-ab-detail-col">
          <DetailProp label="Cobrança antiga">{group.legacyChargeLabel}</DetailProp>
          <DetailProp label="Imposto do município">{legacyMoney(group.municipalTaxCents)}</DetailProp>
        </div>
        {parts.map((part) => (
          <div key={part.key} className="pat-ab-detail-col">
            <strong>{ROLE_LABEL[part.role]}</strong>
            <DetailProp label="Emissão">{legacyDay(part.issuedAt)}</DetailProp>
            <DetailProp label="Vencimento">{legacyDay(part.dueAt)}</DetailProp>
            <DetailProp label="Pagamento">{legacyDay(part.paidAt)}</DetailProp>
          </div>
        ))}
      </div>
      {parts.length > 0 ? (
        <section className="rep-ant-partes" aria-label="Partes gravadas pelo sistema antigo">
          <DenseTable<(typeof parts)[number]> columns={PART_COLUMNS} rows={parts} keyForRow={(part) => part.key} sort={null} onSort={() => undefined} />
        </section>
      ) : null}
    </div>
  );
}
