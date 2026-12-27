import { CheckCircle2, CircleOff, FileText, Palette, Pencil, Plus } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { useMemo, useRef, useState } from "react";

import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, useDenseList } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../../components/patterns";
import { Button, Card, SearchBar, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { TagFormModal } from "../components/TagFormModal";
import { filterTags, formatTagColor, formatTagDate, getTagStatusLabel } from "../tags.adapter";
import type { TagActiveFilter, TagItem, TagsFilters } from "../tags.types";
import { useTags } from "../useTags";

// Lista de "Etiquetas" (Ω2-d) — ligada ao endpoint real /api/v1/tags.
// Carrega a janela de trabalho (limit) uma vez; busca/ordenação/paginação são client-side.
// B-PADRAO-ONDAS-WEB 1A — cartões que filtram, lista de uma linha por registro e detalhe logo abaixo.
const STABLE_FILTERS: TagsFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

// Situação de cadastro (isActive) — FEMININO (etiqueta), como tarifa.
const ACTIVE_TABS: readonly { value: TagActiveFilter; label: string }[] = [
  { value: "all", label: "Todas" },
  { value: "active", label: "Ativas" },
  { value: "inactive", label: "Inativas" },
];

type CardFilter = "active" | "inactive" | "noColor" | "noDescription";
const CARD_FILTERS: Record<CardFilter, { readonly label: string; readonly test: (tag: TagItem) => boolean }> = {
  active: { label: "Ativas", test: (tag) => tag.isActive },
  inactive: { label: "Inativas", test: (tag) => !tag.isActive },
  noColor: { label: "Sem cor", test: (tag) => !tag.color },
  noDescription: { label: "Sem descrição", test: (tag) => !tag.description },
};

const mutedStyle: CSSProperties = { color: "var(--text-secondary)" };
const etiquetaCellStyle: CSSProperties = { display: "inline-flex", alignItems: "center", gap: "var(--space-8)" };
const swatchStyle: CSSProperties = {
  width: 12,
  height: 12,
  borderRadius: "50%",
  flexShrink: 0,
  border: "1px solid var(--border-subtle)",
  display: "inline-block",
};

export function TagsPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const { items, pagination, source, loading, error, refresh } = useTags(STABLE_FILTERS);
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });

  const [editing, setEditing] = useState<TagItem | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [filter, setFilter] = useState<CardFilter | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const canRead = can("tags:read");
  const canCreate = can("tags:create");
  const canUpdate = can("tags:update");

  const context = useMemo(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );

  // O hook troca a lista por vazia quando a consulta falha: a tela guarda a última resposta boa, presa à
  // organização e filial ativas, para mostrar "dados desatualizados" em vez de apagar o que o operador via.
  const scope = `${activeContext?.tenantId ?? ""}:${activeContext?.branchId ?? ""}`;
  const failed = source === "fallback";
  const lastGood = useRef<{ scope: string; items: readonly TagItem[]; total: number; at: string } | null>(null);
  const seen = useRef<readonly TagItem[]>(items);
  if (seen.current !== items) {
    seen.current = items;
    if (!failed) lastGood.current = { scope, items, total: pagination.total, at: new Date().toISOString() };
  }
  const kept = failed && lastGood.current?.scope === scope && lastGood.current.items.length > 0 ? lastGood.current : null;
  const rows = kept ? kept.items : items;
  const total = kept ? kept.total : pagination.total;
  const unavailable = failed && !kept;
  const windowNote = total > rows.length ? `nos primeiros ${rows.length}` : undefined;

  const baseItems = useMemo(() => (filter ? rows.filter(CARD_FILTERS[filter].test) : rows), [filter, rows]);
  // Sem dado (erro ou primeira carga) o cartão mostra "—", nunca um zero fingido.
  const count = (key: CardFilter) => ((unavailable || loading) && rows.length === 0 ? "—" : rows.filter(CARD_FILTERS[key].test).length);

  function openCreate() {
    setEditing(null);
    setModalOpen(true);
  }

  function openEdit(tag: TagItem) {
    setEditing(tag);
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditing(null);
  }

  const columns: DenseColumn<TagItem>[] = [
    {
      key: "name",
      header: "Etiqueta",
      width: "26%",
      sortable: true,
      sortValue: (tag) => tag.name,
      render: (tag) => (
        <span style={etiquetaCellStyle}>
          {tag.color ? <span aria-hidden style={{ ...swatchStyle, background: tag.color }} /> : null}
          <strong title={tag.name}>{tag.name}</strong>
        </span>
      ),
    },
    {
      key: "color",
      header: "Cor",
      width: "14%",
      sortable: true,
      tabular: true,
      sortValue: (tag) => tag.color ?? "",
      render: (tag) => (tag.color ? formatTagColor(tag.color) : <span style={mutedStyle}>—</span>),
    },
    {
      key: "description",
      header: "Descrição",
      width: "44%",
      sortable: true,
      sortValue: (tag) => tag.description ?? "",
      render: (tag) => (tag.description ? <span title={tag.description}>{tag.description}</span> : <span style={mutedStyle}>—</span>),
    },
    {
      key: "status",
      header: "Situação",
      width: "16%",
      sortable: true,
      sortValue: (tag) => getTagStatusLabel(tag.isActive),
      render: (tag) => <SituationPill active={tag.isActive} />,
    },
  ];

  const dense = useDenseList<TagItem>({ items: baseItems, columns, filter: filterTags, defaultSort: { key: "name", dir: "asc" } });

  function toggleFilter(next: CardFilter) {
    setFilter((current) => (current === next ? null : next));
    setExpandedId(null);
    dense.setPage(1);
  }

  const header = (actions?: ReactNode) => (
    <PageHeader kicker="Cadastros" title="Etiquetas" subtitle="Etiquetas da organização — nome, cor, descrição e situação." actions={actions} />
  );

  if (!canRead) {
    return (
      <section className="page-stack work-orders-page">
        {header()}
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso ao cadastro de etiquetas. Peça ao administrador da organização." />
      </section>
    );
  }

  const filtered = Boolean(filter) || dense.hasActiveFilters;

  return (
    <section className="page-stack work-orders-page">
      {header(
        <>
          <SearchBar value={dense.search} onChange={dense.setSearch} placeholder="Buscar por nome, cor ou descrição…" />
          {canCreate ? (
            <button type="button" className="pat-btn pat-btn--primary" onClick={openCreate}>
              <Plus size={15} aria-hidden /> Nova etiqueta
            </button>
          ) : null}
        </>,
      )}

      {kept ? <StaleDataBanner lastUpdatedAt={kept.at} onRetry={() => void refresh()} /> : null}

      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={loading || undefined}>
        <KpiStatCard icon={CheckCircle2} iconBg="var(--ps-ok-fundo)" iconColor="var(--ps-ok)" value={count("active")} label="Ativas" hint={windowNote} pressed={filter === "active"} onClick={() => toggleFilter("active")} />
        <KpiStatCard icon={CircleOff} iconBg="var(--ps-superficie-2)" iconColor="var(--text-secondary)" value={count("inactive")} label="Inativas" hint={windowNote} pressed={filter === "inactive"} onClick={() => toggleFilter("inactive")} />
        <KpiStatCard icon={Palette} iconBg="var(--ps-aviso-fundo)" iconColor="var(--ps-aviso)" value={count("noColor")} label="Sem cor" hint={windowNote} pressed={filter === "noColor"} onClick={() => toggleFilter("noColor")} />
        <KpiStatCard icon={FileText} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={count("noDescription")} label="Sem descrição" hint={windowNote} pressed={filter === "noDescription"} onClick={() => toggleFilter("noDescription")} />
      </div>

      <FilterChip label={filter ? CARD_FILTERS[filter].label : null} onClear={() => setFilter(null)} />

      {unavailable && !loading ? (
        <StatePanel tone="error" title="Não foi possível carregar as etiquetas" detail={error ?? "Tente de novo em instantes."} actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />} />
      ) : (
        <Card title="Etiquetas cadastradas" action={<span style={mutedStyle}>{dense.total} registro(s){windowNote ? ` · ${windowNote} de ${total}` : ""}</span>}>
          <div className="pat-os-tabs" role="tablist" aria-label="Filtrar etiquetas por situação">
            {ACTIVE_TABS.map((tab) => (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={dense.status === tab.value}
                className={dense.status === tab.value ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
                onClick={() => {
                  setExpandedId(null);
                  dense.setStatus(tab.value);
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {loading && rows.length === 0 ? <Skeleton lines={5} /> : null}

          {!loading && dense.total === 0 ? (
            <StatePanel
              embedded
              tone="empty"
              title={filtered ? "Nenhuma etiqueta neste filtro" : "Nenhuma etiqueta cadastrada"}
              detail={filtered ? "Ajuste a busca ou o filtro para encontrar etiquetas." : "Cadastre a primeira etiqueta para classificar registros da operação."}
            />
          ) : null}

          {dense.total > 0 ? (
            <>
              <DenseTable
                rows={dense.visibleItems}
                keyForRow={(tag) => tag.id}
                columns={columns}
                sort={dense.sort}
                onSort={dense.toggleSort}
                onRowClick={(tag) => setExpandedId((current) => (current === tag.id ? null : tag.id))}
                expandedKey={expandedId}
                renderDetail={(tag) => <TagDetail tag={tag} onEdit={canUpdate ? () => openEdit(tag) : undefined} />}
              />
              <DenseListPagination
                page={dense.page}
                pageSize={dense.pageSize}
                pageSizeOptions={dense.pageSizeOptions}
                total={dense.total}
                totalPages={dense.totalPages}
                pageStart={dense.pageStart}
                pageEnd={dense.pageEnd}
                onPageChange={dense.setPage}
                onPageSizeChange={dense.setPageSize}
              />
            </>
          ) : null}
        </Card>
      )}

      {modalOpen ? (
        <TagFormModal
          key={editing?.id ?? "new"}
          tag={editing}
          context={context}
          onClose={closeModal}
          onSaved={() => {
            closeModal();
            void refresh();
          }}
        />
      ) : null}
    </section>
  );
}

function SituationPill({ active }: { readonly active: boolean }) {
  return active ? (
    <StatusPill sm label={getTagStatusLabel(true)} bg="var(--ps-ok-fundo)" fg="var(--ps-ok)" dot="var(--ps-ok)" />
  ) : (
    <StatusPill sm label={getTagStatusLabel(false)} bg="var(--ps-superficie-2)" fg="var(--ps-texto-mudo)" dot="var(--ps-texto-mudo)" />
  );
}

function TagDetail({ tag, onEdit }: { readonly tag: TagItem; readonly onEdit?: () => void }) {
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Nome">
            <strong>{tag.name}</strong>
          </DetailProp>
          <DetailProp label="Cor">
            {tag.color ? (
              <span style={etiquetaCellStyle}>
                <span aria-hidden style={{ ...swatchStyle, background: tag.color }} />
                {formatTagColor(tag.color)}
              </span>
            ) : (
              "Sem cor"
            )}
          </DetailProp>
          <DetailProp label="Descrição">{tag.description ?? "Sem descrição"}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Situação">
            <SituationPill active={tag.isActive} />
          </DetailProp>
          <DetailProp label="Criada em">{formatTagDate(tag.createdAt)}</DetailProp>
        </div>
      </div>
      {onEdit ? (
        <div className="pat-ab-detail-actions">
          <Button type="button" size="sm" variant="secondary" aria-label={`Editar etiqueta ${tag.name}`} onClick={onEdit}>
            <Pencil size={14} aria-hidden /> Editar
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export default TagsPage;
