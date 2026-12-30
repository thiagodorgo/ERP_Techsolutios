import { Filter } from "lucide-react";
import React, { useState } from "react";

import { DenseTable, type DenseColumn } from "../../../components/dense-list";
import { DetailProp, StaleDataBanner, StatePanel, StatePanelAction } from "../../../components/patterns";
import { Button, Chip, Skeleton } from "../../../components/ui";
import { ActiveFilterChips } from "../../process-reports/pages/ProcessMovementsPage";
import { legacyDay, legacyMoney, ROLE_LABEL } from "../legacy-payout-history.service";
import type { LegacyPayoutFilters, LegacyPayoutGroup, LegacyPayoutPage, LegacyPayoutStatusView } from "../legacy-payout-history.types";
import { useLegacyPayoutHistory } from "../useLegacyPayoutHistory";

// B-LEG-M05-04b / M05-10 (F2) — "Repasse do sistema antigo": como o sistema antigo gravou, só leitura. Sem ação de pagar,
// baixar ou recalcular; o mesmo painel serve à aba de Repasse e ao detalhe do processo (`processId`).

/** `embedded`: dentro do detalhe do processo, sem indicador nem filtros. */
export function LegacyPayoutHistoryPanel({ processId, embedded = false, filtersOpen }: { readonly processId?: string; readonly embedded?: boolean; readonly filtersOpen?: boolean }) {
  const [filters, setFilters] = useState<LegacyPayoutFilters>({ processId });
  const model = useLegacyPayoutHistory({ ...filters, processId }, true);
  return <LegacyPayoutHistoryContent {...model} filters={filters} filtersOpen={filtersOpen} embedded={embedded} onFilters={setFilters} onRetry={() => void model.refresh()} onMore={() => void model.loadMore()} />;
}

export type LegacyPayoutHistoryContentProps = {
  readonly status: LegacyPayoutStatusView;
  readonly page: LegacyPayoutPage | null;
  readonly stale: boolean;
  readonly updatedAt: string | null;
  readonly loadingMore: boolean;
  readonly filters: LegacyPayoutFilters;
  readonly embedded?: boolean;
  readonly filtersOpen?: boolean;
  readonly onFilters: (filters: LegacyPayoutFilters) => void;
  readonly onRetry: () => void;
  readonly onMore: () => void;
};

export function LegacyPayoutHistoryContent(props: LegacyPayoutHistoryContentProps) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [localFiltersOpen, setLocalFiltersOpen] = useState(false);
  const { page, status, filters, embedded = false } = props;
  const filtered = Boolean(filters.from || filters.to || filters.status);
  if (status === "forbidden") {
    return <StatePanel embedded={embedded} tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar o repasse do sistema antigo." />;
  }
  const chips = [
    ...(filters.from ? [{ key: "from", label: `De ${legacyDay(filters.from)}`, clear: () => props.onFilters({ ...filters, from: undefined }) }] : []),
    ...(filters.to ? [{ key: "to", label: `Até ${legacyDay(filters.to)}`, clear: () => props.onFilters({ ...filters, to: undefined }) }] : []),
    ...(filters.status ? [{ key: "status", label: `Situação: ${filters.status}`, clear: () => props.onFilters({ ...filters, status: undefined }) }] : []),
  ];
  return (
    <div data-repasse-antigo="" className="page-stack">
      {embedded ? <h3 style={{ margin: 0, fontSize: 13 }}>Repasse do sistema antigo</h3> : (
        <>
          <div className="process-report-actions">
            <button type="button" className="pat-btn" aria-label="Repasses gravados: ver todos"
              onClick={() => props.onFilters({ processId: filters.processId })}>
              {page ? page.total.toLocaleString("pt-BR") : "—"} repasses gravados
            </button>
            {props.filtersOpen === undefined ? (
              <button type="button" className="pat-btn" aria-expanded={localFiltersOpen} aria-controls="rel-filtros"
                onClick={() => setLocalFiltersOpen((open) => !open)}>
                <Filter size={14} aria-hidden /> Filtrar
              </button>
            ) : null}
          </div>
          {(props.filtersOpen ?? localFiltersOpen) ? (
            <LegacyFilters key={`${filters.from ?? ""}|${filters.to ?? ""}|${filters.status ?? ""}`} filters={filters} onFilters={props.onFilters} />
          ) : null}
        </>
      )}
      {props.stale ? <StaleDataBanner lastUpdatedAt={props.updatedAt} onRetry={() => props.onRetry()} /> : null}
      <ActiveFilterChips chips={chips} />
      <section className="ui-card" aria-label="Repasses do sistema antigo">
        {!embedded ? <LegacyStatusFilter key={filters.status ?? ""} filters={filters} onFilters={props.onFilters} /> : null}
        {status === "loading" ? <div className="pat-skel" data-state="loading"><Skeleton lines={5} /></div> : null}
        {status === "error" ? <StatePanel embedded tone="error" title="Não foi possível carregar o repasse antigo" detail="Nada foi alterado. Tente novamente." actions={<StatePanelAction label="Tentar novamente" onClick={props.onRetry} />} /> : null}
        {status === "empty" ? <StatePanel embedded tone="empty" title={filtered ? "Nenhum repasse antigo com estes filtros" : "Nenhum repasse do sistema antigo"} detail={filtered ? "Mude ou limpe os filtros para ver outros." : "Não há repasse gravado pelo sistema antigo para mostrar aqui."} /> : null}
        {status === "ready" && page ? (
          <>
            <p className="rp-nota" style={{ padding: "8px 16px 0", margin: 0 }}>{page.groups[0].warning}</p>
            <div className="process-report-table">
              <DenseTable
                rows={page.groups} keyForRow={(group) => group.id} columns={COLUMNS} sort={null} onSort={() => undefined} expandedKey={expanded}
                onRowClick={(group) => setExpanded((current) => (current === group.id ? null : group.id))} cellTitle={cellText}
                renderDetail={(group) => <LegacyGroupDetail group={group} />}
              />
            </div>
            <p style={{ display: "flex", gap: 12, alignItems: "center", justifyContent: "space-between", padding: "8px 16px", margin: 0, fontSize: 12, color: "var(--text-secondary)" }}>
              <span>{page.groups.length.toLocaleString("pt-BR")} de {page.total.toLocaleString("pt-BR")}</span>
              {page.nextCursor ? <Button type="button" size="sm" variant="secondary" disabled={props.loadingMore} onClick={() => props.onMore()}>{props.loadingMore ? "Carregando…" : "Carregar mais"}</Button> : null}
            </p>
          </>
        ) : null}
      </section>
    </div>
  );
}

function LegacyStatusFilter({ filters, onFilters }: { readonly filters: LegacyPayoutFilters; readonly onFilters: (next: LegacyPayoutFilters) => void }) {
  const [status, setStatus] = useState(filters.status ?? "");
  return (
    <form className="process-report-actions" aria-label="Filtrar por situação" onSubmit={(event) => {
      event.preventDefault();
      onFilters({ ...filters, status: status.trim() || undefined });
    }}>
      <label htmlFor="rep-ant-sit">Situação</label>
      <input id="rep-ant-sit" className="ui-input" style={{ width: "min(100%, 25ch)" }} value={status} maxLength={80} autoComplete="off"
        onChange={(event) => setStatus(event.target.value)} />
      <button type="submit" className="pat-btn">Aplicar situação</button>
    </form>
  );
}

function LegacyFilters({ filters, onFilters }: { readonly filters: LegacyPayoutFilters; readonly onFilters: (next: LegacyPayoutFilters) => void }) {
  const [from, setFrom] = useState(filters.from ?? "");
  const [to, setTo] = useState(filters.to ?? "");
  const invalid = Boolean(from && to && from > to);
  return (
    <form className="pat-filter-card" id="rel-filtros" aria-label="Filtros do repasse antigo" onSubmit={(event) => { event.preventDefault(); if (!invalid) onFilters({ processId: filters.processId, from: from || undefined, to: to || undefined, status: filters.status }); }}>
      <div className="pat-filter-grid">
        <div className="pat-filter-field"><label htmlFor="rep-ant-de">De</label><input id="rep-ant-de" type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></div>
        <div className="pat-filter-field"><label htmlFor="rep-ant-ate">Até</label><input id="rep-ant-ate" type="date" value={to} aria-invalid={invalid || undefined} onChange={(event) => setTo(event.target.value)} /></div>
        <div className="pat-filter-field" style={{ justifyContent: "flex-end" }}><button type="submit" className="pat-btn" disabled={invalid}>Aplicar</button></div>
      </div>
      {invalid ? <p role="alert" style={{ margin: "8px 0 0", fontSize: 12, color: "var(--color-status-danger)" }}>A data inicial não pode ser depois da final.</p> : null}
    </form>
  );
}

const COLUMNS: readonly DenseColumn<LegacyPayoutGroup>[] = [
  { key: "date", header: "Data", width: "15%", tabular: true, render: (group) => cellText(group, "date") },
  { key: "charge", header: "Cobrança", width: "22%", render: (group) => cellText(group, "charge") },
  { key: "status", header: "Situação", width: "15%", render: (group) => cellText(group, "status") },
  { key: "amount", header: "Valor", width: "18%", align: "right", tabular: true, render: (group) => cellText(group, "amount") },
  { key: "tax", header: "Impostos", width: "13%", align: "right", tabular: true, render: (group) => cellText(group, "tax") },
  { key: "record", header: "Registro", width: "17%", render: (group) => <Chip tone={group.incomplete ? "warning" : "default"}>{group.incomplete ? "Incompleto" : "Completo"}</Chip> },
];

function cellText(group: LegacyPayoutGroup, key: string): string {
  switch (key) {
    case "date": return legacyDay(group.date);
    case "charge": return group.legacyChargeLabel;
    case "status": return group.status ?? "Diferente entre as partes";
    case "amount": return legacyMoney(group.amountCents);
    case "tax": return legacyMoney(group.taxCents);
    default: return group.incomplete ? "Incompleto" : "Completo";
  }
}

/** As partes lado a lado, campo a campo, como foram gravadas. */
function LegacyGroupDetail({ group }: { readonly group: LegacyPayoutGroup }) {
  return (
    <div className="pat-ab-detail-content" data-repasse-antigo-detalhe="">
      {group.incomplete ? <div role="note" className="pat-banner pat-banner--warning" style={{ marginBottom: 12 }}><span>O registro antigo está incompleto: o par Pátio e Gestor não veio inteiro. Campos ausentes aparecem como "—".</span></div> : null}
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        {group.parts.map((part, index) => (
          <section key={index} className="pat-ab-detail-col" aria-label={ROLE_LABEL[part.role]}>
            <DetailProp label="Parte">{ROLE_LABEL[part.role]}</DetailProp>
            <DetailProp label="Situação">{part.status ?? "—"}</DetailProp>
            <DetailProp label="Valor">{legacyMoney(part.amountCents)}</DetailProp>
            <DetailProp label="Saldo">{legacyMoney(part.balanceCents)}</DetailProp>
            <DetailProp label="Tarifa">{legacyMoney(part.feeCents)}</DetailProp>
            <DetailProp label="Impostos">{legacyMoney(part.taxCents)}</DetailProp>
            <DetailProp label="Imposto do município">{legacyMoney(part.municipalTaxCents)}</DetailProp>
            <DetailProp label="Emissão">{legacyDay(part.issuedAt)}</DetailProp>
            <DetailProp label="Vencimento">{legacyDay(part.dueAt)}</DetailProp>
            <DetailProp label="Pagamento">{legacyDay(part.paidAt)}</DetailProp>
          </section>
        ))}
      </div>
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2" style={{ marginTop: 12 }}>
        <div className="pat-ab-detail-col"><DetailProp label="Cobrança antiga">{group.legacyChargeLabel}</DetailProp></div>
        <div className="pat-ab-detail-col"><DetailProp label="Imposto do município">{legacyMoney(group.municipalTaxCents)}</DetailProp></div>
      </div>
    </div>
  );
}
