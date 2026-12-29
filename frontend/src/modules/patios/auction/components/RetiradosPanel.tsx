import { CalendarCheck, CalendarDays, Car, CircleDollarSign, FileText, FileWarning, Gavel, Lock, Truck, Warehouse, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Link } from "react-router-dom";

import { DenseListPagination, DenseTable } from "../../../../components/dense-list";
import type { DenseColumn } from "../../../../components/dense-list";
import { KpiStatCard, StaleDataBanner, StatePanel } from "../../../../components/patterns";
import { Chip } from "../../../../components/ui";
import { daysInYard, NO_PICKUP_FILTERS, normalizePlate, samePickupFilters, validatePickupFilters } from "../auction-pickups.adapter";
import type { PickupFilterErrors } from "../auction-pickups.adapter";
import { exportAuctionPickups, pickupBlockFilters } from "../auction-pickups.service";
import type { AuctionPickupAmount, AuctionPickupCounts, AuctionPickupFilters, AuctionPickupInvoice, AuctionPickupRow, AuctionPickupSortKey } from "../auction-pickups.types";
import { Field, formatCountDash, formatDateBr, formatDateTimeBr, LeiloesSkeleton, statusTint } from "../pages/views/leiloes.shared";
import type { ToneKey } from "../pages/views/leiloes.shared";
import type { LeiloesViewModel, PickupsTabModel } from "../pages/views/leiloes.view-model";

// B-LEG-M06-06 (06c) — a aba "Retirados" de Leilões: os veículos que o arrematante já levou. Uma aparência só. Peças
// PURAS (recebem o modelo do contêiner): blocos clicáveis que filtram, filtros removíveis, linha de uma altura que abre
// o detalhe. O valor do arremate que o perfil não pode ver aparece como restrito, nunca como zero.

// =============================== Blocos ===============================

type BlockSpec = { readonly key: keyof AuctionPickupCounts; readonly label: string; readonly hint: string; readonly icon: LucideIcon; readonly tone: ToneKey };

const BLOCKS: readonly BlockSpec[] = [
  { key: "all", label: "Todos os retirados", hint: "levados pelo arrematante", icon: Truck, tone: "info" },
  { key: "thisMonth", label: "Retirados neste mês", hint: "pela data da retirada", icon: CalendarCheck, tone: "success" },
  { key: "lastMonth", label: "Retirados no mês passado", hint: "pela data da retirada", icon: CalendarDays, tone: "audit" },
  { key: "withoutInvoice", label: "Sem nota fiscal", hint: "retirados sem número de nota", icon: FileWarning, tone: "warning" },
];

export function RetiradosBlocks({ model }: { readonly model: LeiloesViewModel }) {
  const { pickups } = model;
  if (pickups.status === "forbidden") return null;
  const filters = pickupBlockFilters(pickups.today);
  return (
    <div className={`pat-kpi-row pat-kpi-row--${pickups.totalSold === null ? 4 : 5} leiloes-retirados-blocos`} aria-live="polite">
      {BLOCKS.map((block) => {
        const count = pickups.counts[block.key];
        return (
          <KpiStatCard
            key={block.key}
            icon={block.icon}
            iconColor={statusTint(block.tone).fg}
            iconBg={statusTint(block.tone).bg}
            value={formatCountDash(count)}
            label={block.label}
            hint={block.hint}
            pressed={samePickupFilters(pickups.query.filters, filters[block.key])}
            onClick={() => pickups.onFilters(filters[block.key])}
            ariaLabel={`${block.label}: ${count ?? "sem resposta"} — ${block.key === "all" ? "mostrar a lista inteira" : "filtrar a lista"}`}
          />
        );
      })}
      {/* Só informação (não filtra): o total é o do servidor para todo o recorte; sem valor para ver, não há cartão. */}
      {pickups.totalSold === null ? null : (
        <KpiStatCard
          icon={CircleDollarSign}
          iconColor={statusTint("success").fg}
          iconBg={statusTint("success").bg}
          value={pickups.totalSold}
          label="Total vendido"
          hint="soma de toda a lista filtrada"
        />
      )}
    </div>
  );
}

// =============================== Filtros ===============================

export function RetiradosFilterCard({ id, pickups }: { readonly id: string; readonly pickups: PickupsTabModel }) {
  const { filters } = pickups.query;
  const [draft, setDraft] = useState<AuctionPickupFilters>(filters);
  const [errors, setErrors] = useState<PickupFilterErrors>({});
  const formRef = useRef<HTMLFormElement>(null);
  const set = (patch: Partial<AuctionPickupFilters>) => setDraft((current) => ({ ...current, ...patch }));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const found = validatePickupFilters(draft);
    setErrors(found);
    const first = (["from", "to", "plate"] as const).find((key) => found[key]);
    if (first) {
      formRef.current?.querySelector<HTMLElement>(`[id="ret-filtro-${first}"]`)?.focus();
      return;
    }
    pickups.onFilters({ ...draft, plate: normalizePlate(draft.plate), invoice: draft.withoutInvoice ? "" : draft.invoice.trim() });
  };

  return (
    <form ref={formRef} id={id} className="pat-filter-card" aria-label="Filtros dos veículos retirados" onSubmit={submit} noValidate>
      <div className="pat-filter-grid leiloes-retirados-filtros">
        <FilterField id="ret-filtro-from" label="Retirado de" error={errors.from}>
          {(aria) => <input {...aria} type="date" value={draft.from} max={draft.to || undefined} onChange={(event) => set({ from: event.target.value })} />}
        </FilterField>
        <FilterField id="ret-filtro-to" label="Até" error={errors.to}>
          {(aria) => <input {...aria} type="date" value={draft.to} min={draft.from || undefined} onChange={(event) => set({ to: event.target.value })} />}
        </FilterField>
        <FilterField id="ret-filtro-plate" label="Placa" error={errors.plate}>
          {(aria) => <input {...aria} type="text" autoComplete="off" maxLength={8} placeholder="Placa completa" value={draft.plate} onChange={(event) => set({ plate: event.target.value.toUpperCase() })} />}
        </FilterField>
        {pickups.yards.length > 0 ? (
          <FilterField id="ret-filtro-yard" label="Pátio">
            {(aria) => (
              <select {...aria} value={draft.yardId} onChange={(event) => set({ yardId: event.target.value })}>
                <option value="">Todos os pátios</option>
                {pickups.yards.map((yard) => (
                  <option key={yard.id} value={yard.id}>{yard.name}</option>
                ))}
              </select>
            )}
          </FilterField>
        ) : null}
        {pickups.branches.length > 0 ? (
          <FilterField id="ret-filtro-branch" label="Filial">
            {(aria) => (
              <select {...aria} value={draft.branchId} onChange={(event) => set({ branchId: event.target.value })}>
                <option value="">Todas as filiais</option>
                {pickups.branches.map((branch) => (
                  <option key={branch.id} value={branch.id}>{branch.name}</option>
                ))}
              </select>
            )}
          </FilterField>
        ) : null}
        <FilterField id="ret-filtro-invoice-state" label="Nota fiscal">
          {(aria) => (
            <select {...aria} value={draft.withoutInvoice ? "sem" : ""} onChange={(event) => set({ withoutInvoice: event.target.value === "sem" })}>
              <option value="">Com ou sem nota</option>
              <option value="sem">Sem nota fiscal</option>
            </select>
          )}
        </FilterField>
        <FilterField id="ret-filtro-invoice" label="Número da nota">
          {(aria) => <input {...aria} type="text" autoComplete="off" maxLength={80} disabled={draft.withoutInvoice} value={draft.withoutInvoice ? "" : draft.invoice} onChange={(event) => set({ invoice: event.target.value })} />}
        </FilterField>
        <div className="leiloes-retirados-filtros__acoes">
          <button type="submit" className="pat-btn pat-btn--primary">Aplicar</button>
          <button type="button" className="pat-btn" disabled={samePickupFilters(filters, NO_PICKUP_FILTERS) && samePickupFilters(draft, NO_PICKUP_FILTERS)} onClick={() => { setDraft(NO_PICKUP_FILTERS); setErrors({}); pickups.onFilters(NO_PICKUP_FILTERS); }}>
            Limpar
          </button>
        </div>
      </div>
    </form>
  );
}

type FieldAria = { readonly id: string; readonly "aria-invalid"?: true; readonly "aria-describedby"?: string };

function FilterField({ id, label, error, children }: { readonly id: string; readonly label: string; readonly error?: string; readonly children: (aria: FieldAria) => ReactNode }) {
  return (
    <div className="pat-filter-field">
      <label htmlFor={id}>{label}</label>
      {children(error ? { id, "aria-invalid": true, "aria-describedby": `${id}-erro` } : { id })}
      {error ? <p id={`${id}-erro`} role="alert" className="leiloes-retirados-filtros__erro">{error}</p> : null}
    </div>
  );
}

function ActiveFilters({ pickups }: { readonly pickups: PickupsTabModel }) {
  const { filters } = pickups.query;
  const nameOf = (options: PickupsTabModel["yards"], id: string) => options.find((option) => option.id === id)?.name ?? "selecionado";
  const chips: { readonly key: string; readonly label: string; readonly clear: Partial<AuctionPickupFilters> }[] = [];
  if (filters.from) chips.push({ key: "periodo", label: `Retirado de ${formatDateBr(filters.from)} a ${formatDateBr(filters.to)}`, clear: { from: "", to: "" } });
  if (filters.plate) chips.push({ key: "placa", label: `Placa ${filters.plate}`, clear: { plate: "" } });
  if (filters.yardId) chips.push({ key: "patio", label: `Pátio ${nameOf(pickups.yards, filters.yardId)}`, clear: { yardId: "" } });
  if (filters.branchId) chips.push({ key: "filial", label: `Filial ${nameOf(pickups.branches, filters.branchId)}`, clear: { branchId: "" } });
  if (filters.withoutInvoice) chips.push({ key: "sem-nota", label: "Sem nota fiscal", clear: { withoutInvoice: false } });
  if (filters.invoice) chips.push({ key: "nota", label: `Nota nº ${filters.invoice}`, clear: { invoice: "" } });
  if (chips.length === 0) return null;
  return (
    <div className="pat-filtro-chip-bar leiloes-retirados-chips">
      {chips.map((chip) => (
        <span key={chip.key} className="pat-filtro-chip" data-filtro-ativo="">
          Filtro: {chip.label}
          <button type="button" aria-label={`Limpar filtro: ${chip.label}`} title="Limpar filtro" onClick={() => pickups.onFilters({ ...filters, ...chip.clear })}>
            <X size={11} aria-hidden="true" />
          </button>
        </span>
      ))}
    </div>
  );
}

// =============================== Lista ===============================

const NARROW_PX = 760;

function Muted({ title, children }: { readonly title?: string; readonly children: ReactNode }) {
  return <span className="leiloes-retirados-apagado" title={title}>{children}</span>;
}

function Amount({ amount }: { readonly amount: AuctionPickupAmount }) {
  if (amount.kind === "value") return <strong>{amount.text}</strong>;
  if (amount.kind === "missing") return <Muted title="O registro da venda não traz o valor">Não informado</Muted>;
  return (
    <Muted title="O seu perfil não tem permissão para ver valores">
      <Lock size={12} aria-hidden="true" /> Restrito
    </Muted>
  );
}

function InvoiceCell({ invoice }: { readonly invoice: AuctionPickupInvoice | null }) {
  if (!invoice) return <Chip tone="warning">Sem nota</Chip>;
  if (invoice.cancelled) return <Chip tone="danger"><span title={invoice.number ? `Nota nº ${invoice.number} cancelada` : "Nota cancelada"}>Cancelada</span></Chip>;
  return invoice.number ? <span className="pat-mono" title={invoice.number}>{invoice.number}</span> : <Chip tone="warning">Sem número</Chip>;
}

// O dia mostrado é o de São Paulo (o servidor manda o instante).
const dayOf = (iso: string | null) => formatDateTimeBr(iso).slice(0, 10);

const SORT_BY_COLUMN: Readonly<Record<string, AuctionPickupSortKey>> = { placa: "plate", entrada: "entered_at", retirada: "released_at" };

function columns(narrow: boolean): DenseColumn<AuctionPickupRow>[] {
  const all: DenseColumn<AuctionPickupRow>[] = [
    { key: "placa", header: "PLACA", width: 104, sortable: true, render: (row) => <strong className="pat-mono">{row.plate ?? "—"}</strong> },
    { key: "lacre", header: "LACRE", width: 96, render: (row) => <span className="pat-mono" title={row.sealNumber ?? undefined}>{row.sealNumber ?? "—"}</span> },
    { key: "veiculo", header: "VEÍCULO", render: (row) => <span title={row.vehicleLabel}>{row.vehicleLabel}</span> },
    { key: "patio", header: "PÁTIO", render: (row) => (row.yardName ? <span title={row.yardName}>{row.yardName}</span> : <Muted>—</Muted>) },
    { key: "entrada", header: "ENTRADA", width: 112, sortable: true, tabular: true, render: (row) => <span className="pat-mono">{dayOf(row.enteredAt)}</span> },
    { key: "retirada", header: "RETIRADA", width: 116, sortable: true, tabular: true, render: (row) => <span className="pat-mono" title={formatDateTimeBr(row.releasedAt)}>{dayOf(row.releasedAt)}</span> },
    { key: "nota", header: "NOTA FISCAL", width: 116, render: (row) => <span className="leiloes-retirados-selo"><InvoiceCell invoice={row.invoice} /></span> },
    { key: "valor", header: "ARREMATE", width: 132, align: "right", tabular: true, render: (row) => <Amount amount={row.amount} /> },
  ];
  return narrow ? all.filter((column) => column.key !== "lacre" && column.key !== "patio" && column.key !== "entrada") : all;
}

function invoiceSituation(invoice: AuctionPickupInvoice | null): string {
  if (!invoice) return "Sem nota fiscal emitida";
  return invoice.cancelled ? "Cancelada" : "Emitida";
}

function Detail({ row }: { readonly row: AuctionPickupRow }) {
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid leiloes-retirados-detalhe">
        <div className="pat-ab-detail-col">
          <div className="dcol-tit"><Car size={14} aria-hidden="true" /> Veículo</div>
          <Field label="Placa">{row.plate ?? "—"}</Field>
          <Field label="Lacre">{row.sealNumber ?? "—"}</Field>
          <Field label="Veículo">{row.vehicleLabel}</Field>
        </div>
        <div className="pat-ab-detail-col">
          <div className="dcol-tit"><Warehouse size={14} aria-hidden="true" /> Custódia</div>
          <Field label="Pátio">{row.yardName ?? "—"}</Field>
          <Field label="Filial">{row.branchName ?? "—"}</Field>
          <Field label="Entrada">{formatDateTimeBr(row.enteredAt)}</Field>
          <Field label="Dias no pátio">{formatCountDash(daysInYard(row))}</Field>
        </div>
        <div className="pat-ab-detail-col">
          <div className="dcol-tit"><Gavel size={14} aria-hidden="true" /> Arremate e retirada</div>
          <Field label="Lote">{row.lotNumber ?? "—"}</Field>
          <Field label="Valor do arremate"><Amount amount={row.amount} /></Field>
          <Field label="Retirado em">{formatDateTimeBr(row.releasedAt)}</Field>
          <Field label="Como saiu">{row.transportLabel ?? "—"}</Field>
          <Field label="Retirado por">{row.collectorName ?? "—"}</Field>
        </div>
        <div className="pat-ab-detail-col">
          <div className="dcol-tit"><FileText size={14} aria-hidden="true" /> Nota fiscal</div>
          <Field label="Situação">{invoiceSituation(row.invoice)}</Field>
          <Field label="Número">{row.invoice?.number ?? "—"}</Field>
          <Field label="Emissão">{formatDateTimeBr(row.invoice?.issuedAt ?? null)}</Field>
        </div>
      </div>
      <div className="pat-ab-detail-actions">
        {row.processId ? (
          <>
            <Link to={`/patios/processos/${encodeURIComponent(row.processId)}`} className="pat-btn pat-btn--primary">Abrir dossiê</Link>
            <span className="acao-dica">Os documentos e o histórico do processo ficam no dossiê.</span>
          </>
        ) : (
          <span className="acao-dica">Esta retirada não tem processo neste sistema.</span>
        )}
      </div>
    </div>
  );
}

function PickupsTable({ model, narrow }: { readonly model: LeiloesViewModel; readonly narrow: boolean }) {
  const { pickups } = model;
  const { page, sort, dir } = pickups.query;
  const pageStart = (page - 1) * pickups.pageSize + 1;
  const sortedColumn = Object.keys(SORT_BY_COLUMN).find((key) => SORT_BY_COLUMN[key] === sort) ?? "retirada";
  return (
    <>
      <DenseTable
        rows={pickups.rows}
        keyForRow={(row) => row.id}
        columns={columns(narrow)}
        sort={{ key: sortedColumn, dir }}
        onSort={(key) => {
          const next = SORT_BY_COLUMN[key];
          if (next) pickups.onSort(next, next === sort && dir === "desc" ? "asc" : "desc");
        }}
        onRowClick={(row) => model.onToggleRow(row.id)}
        expandedKey={model.openId}
        renderDetail={(row) => <Detail row={row} />}
      />
      <div className="leiloes-retirados-rodape">
        <DenseListPagination
          page={page}
          pageSize={pickups.pageSize}
          pageSizeOptions={[pickups.pageSize]}
          total={pickups.total}
          totalPages={Math.max(1, Math.ceil(pickups.total / pickups.pageSize))}
          pageStart={pageStart}
          pageEnd={Math.min(pickups.total, pageStart + pickups.rows.length - 1)}
          onPageChange={pickups.onPage}
          onPageSizeChange={() => undefined}
        />
      </div>
    </>
  );
}

// Origem da lista e exportação do recorte à vista. Exportar só aparece para quem tem a chave.
function PickupsToolbar({ pickups }: { readonly pickups: PickupsTabModel }) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const run = (format: "csv" | "xlsx") => {
    setBusy(true);
    setFailure(null);
    void exportAuctionPickups(pickups.query, format)
      .catch(() => setFailure("Não foi possível exportar. Verifique a conexão e tente novamente."))
      .finally(() => setBusy(false));
  };
  const disabled = busy || pickups.status !== "ready" || pickups.total === 0;
  return (
    <div className="pat-filtro-chip-bar leiloes-retirados-chips" data-barra-retiradas="">
      <div className="pat-filter-field">
        <label htmlFor="ret-origem">Origem</label>
        <select id="ret-origem" value={pickups.query.source ?? ""} onChange={(event) => pickups.onSource(event.target.value === "legacy" ? "legacy" : undefined)}>
          <option value="">Deste sistema</option>
          <option value="legacy">Do sistema antigo</option>
        </select>
      </div>
      {pickups.canExport ? (
        <>
          <button type="button" className="pat-btn" disabled={disabled} onClick={() => run("csv")}>Exportar CSV</button>
          <button type="button" className="pat-btn" disabled={disabled} onClick={() => run("xlsx")}>Exportar planilha</button>
        </>
      ) : null}
      {busy ? <span role="status">Preparando o arquivo…</span> : null}
      {failure ? <span role="alert">{failure}</span> : null}
    </div>
  );
}

export function RetiradosPanel({ model }: { readonly model: LeiloesViewModel }) {
  const { pickups } = model;
  const ref = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0;
      if (width > 0) setNarrow(width < NARROW_PX);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  if (pickups.status === "forbidden") {
    return (
      <div data-aba="retirados">
        <StatePanel tone="forbidden" embedded title="Acesso não permitido" detail="O seu perfil não tem permissão para ver os veículos retirados. Peça acesso ao administrador da organização." />
      </div>
    );
  }

  const clear = <button type="button" className="pat-btn" onClick={() => pickups.onFilters(NO_PICKUP_FILTERS)}>Limpar os filtros</button>;
  const filtered = !samePickupFilters(pickups.query.filters, NO_PICKUP_FILTERS);
  let body: ReactNode;
  if (pickups.loading && pickups.rows.length === 0) {
    body = <LeiloesSkeleton label="Carregando os veículos retirados…" />;
  } else if (pickups.status === "invalid_filter") {
    body = <StatePanel tone="error" embedded title="Este filtro não pode ser usado" detail="O pátio ou a filial pode estar fora do seu alcance, ou algum campo está incorreto. Limpe os filtros e tente de novo." actions={clear} />;
  } else if (pickups.status === "error") {
    body = (
      <StatePanel
        tone="error"
        embedded
        title="Não foi possível carregar os veículos retirados"
        detail="Verifique a conexão e tente novamente. Se o problema continuar, avise o suporte da organização."
        actions={<button type="button" className="pat-btn pat-btn--primary" onClick={() => pickups.onRetry()}>Tentar novamente</button>}
      />
    );
  } else if (pickups.rows.length === 0) {
    body = filtered ? (
      <StatePanel tone="empty" embedded title="Nenhum veículo retirado com este filtro" detail="Limpe os filtros para ver a lista inteira." actions={clear} />
    ) : (
      <StatePanel tone="empty" embedded title="Nenhum veículo retirado ainda" detail="Quando o arrematante levar o veículo e a retirada for registrada, ele aparece aqui." />
    );
  } else {
    body = <PickupsTable model={model} narrow={narrow} />;
  }
  return (
    <div data-aba="retirados" ref={ref}>
      {pickups.stale ? <StaleDataBanner lastUpdatedAt={pickups.lastUpdatedAt} onRetry={() => pickups.onRetry()} /> : null}
      <PickupsToolbar pickups={pickups} />
      <ActiveFilters pickups={pickups} />
      {body}
      <p className="leiloes-retirados-nota">
        {pickups.query.source === "legacy" ? "Esta lista mostra as retiradas trazidas do sistema antigo." : "Esta lista mostra as retiradas registradas neste sistema. As do sistema antigo ainda não aparecem aqui: para vê-las, troque a origem."}
      </p>
    </div>
  );
}
