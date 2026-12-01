import { Pencil, Plus, RefreshCw } from "lucide-react";
import type { CSSProperties } from "react";
import { useMemo, useState } from "react";

import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, useDenseList } from "../../../../components/dense-list";
import { Alert, Button, Card, Chip, EmptyState, SearchBar, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { FaqFormModal } from "../components/FaqFormModal";
import { filterFaq, getFaqScopeLabel, getFaqStatusLabel, getFaqStatusTone, truncateText } from "../faq.adapter";
import type { FaqActiveFilter, FaqFilters, FaqItem } from "../faq.types";
import { useFaq } from "../useFaq";

// Dúvidas (FAQ) — B-LEG-M12-10. Ligada ao endpoint real /api/v1/faq. A tela de organização
// lista as dúvidas ativas/inativas; a criação/edição exige faq:manage (o servidor é a autoridade).
const STABLE_FILTERS: FaqFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

const ACTIVE_TABS: readonly { value: FaqActiveFilter; label: string }[] = [
  { value: "all", label: "Todas" },
  { value: "active", label: "Ativas" },
  { value: "inactive", label: "Inativas" },
];

const filterRowStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", flexWrap: "wrap" };
const filterLabelStyle: CSSProperties = { fontSize: "var(--text-xs)", color: "var(--text-secondary)", fontWeight: 700, textTransform: "uppercase", letterSpacing: ".04em" };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
const mutedStyle: CSSProperties = { color: "var(--text-secondary)" };
const answerCellStyle: CSSProperties = { maxWidth: 360, display: "inline-block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", verticalAlign: "bottom" };

export function FaqPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const { items, pagination, loading, error, refresh } = useFaq(STABLE_FILTERS);
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });

  const [editing, setEditing] = useState<FaqItem | null>(null);
  const [modalOpen, setModalOpen] = useState(false);

  const canManage = can("faq:manage");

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

  function openCreate() {
    setEditing(null);
    setModalOpen(true);
  }

  function openEdit(faq: FaqItem) {
    setEditing(faq);
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditing(null);
  }

  const columns: DenseColumn<FaqItem>[] = [
    {
      key: "topic",
      header: "Tópico",
      sortable: true,
      sortValue: (faq) => faq.topic,
      render: (faq) => <strong>{faq.topic}</strong>,
    },
    {
      key: "subject",
      header: "Assunto",
      sortable: true,
      sortValue: (faq) => faq.subject,
      render: (faq) => faq.subject || <span style={mutedStyle}>—</span>,
    },
    {
      key: "answer",
      header: "Resposta",
      sortable: true,
      sortValue: (faq) => faq.answer,
      render: (faq) =>
        faq.answer ? (
          <span style={answerCellStyle} title={faq.answer}>
            {truncateText(faq.answer)}
          </span>
        ) : (
          <span style={mutedStyle}>—</span>
        ),
    },
    {
      key: "scope",
      header: "Disponível para",
      sortable: true,
      sortValue: (faq) => getFaqScopeLabel(faq.isGlobal),
      render: (faq) => <span style={mutedStyle}>{getFaqScopeLabel(faq.isGlobal)}</span>,
    },
    {
      key: "status",
      header: "Situação",
      sortable: true,
      sortValue: (faq) => getFaqStatusLabel(faq.isActive),
      render: (faq) => <Chip tone={getFaqStatusTone(faq.isActive)}>{getFaqStatusLabel(faq.isActive)}</Chip>,
    },
    {
      key: "actions",
      header: "Ações",
      render: (faq) =>
        canManage ? (
          <div className="work-orders-row-actions" onClick={(event) => event.stopPropagation()}>
            <Button type="button" size="sm" variant="secondary" aria-label={`Editar dúvida ${faq.topic}`} onClick={() => openEdit(faq)}>
              <Pencil size={14} aria-hidden /> Editar
            </Button>
          </div>
        ) : (
          <span style={countStyle}>—</span>
        ),
    },
  ];

  const dense = useDenseList<FaqItem>({ items, columns, filter: filterFaq, defaultSort: { key: "topic", dir: "asc" } });

  return (
    <section className="page-stack work-orders-page">
      <header className="page-heading page-heading--row">
        <div>
          <span>Ajuda</span>
          <h1>Dúvidas</h1>
          <p>Respostas da operação — tópico, assunto e orientação.</p>
        </div>
        <div className="work-orders-actions">
          <SearchBar value={dense.search} onChange={dense.setSearch} placeholder="Buscar por tópico, assunto ou resposta…" />
          {canManage ? (
            <Button type="button" onClick={openCreate}>
              <Plus size={16} aria-hidden /> Nova dúvida
            </Button>
          ) : null}
        </div>
      </header>

      {error ? (
        <Alert title="Não foi possível carregar as dúvidas" tone="warning">
          {error}
        </Alert>
      ) : null}

      <div style={filterRowStyle}>
        <span style={filterLabelStyle}>Situação</span>
        {ACTIVE_TABS.map((tab) => (
          <Button
            key={tab.value}
            type="button"
            size="sm"
            variant={dense.status === tab.value ? "primary" : "ghost"}
            aria-pressed={dense.status === tab.value}
            onClick={() => dense.setStatus(tab.value)}
          >
            {tab.label}
          </Button>
        ))}
        {error ? (
          <Button type="button" size="sm" variant="secondary" onClick={() => void refresh()}>
            <RefreshCw size={14} aria-hidden /> Tentar novamente
          </Button>
        ) : null}
      </div>

      <Card
        title="Dúvidas cadastradas"
        action={
          <span style={countStyle}>
            {dense.total} registro(s)
            {pagination.total > items.length ? ` · janela: primeiras ${items.length} de ${pagination.total}` : ""}
          </span>
        }
      >
        {loading && items.length === 0 ? <Skeleton lines={5} /> : null}

        {!loading && !error && dense.total === 0 ? (
          <EmptyState
            title="Nenhuma dúvida cadastrada"
            detail={dense.hasActiveFilters ? "Ajuste a busca ou a situação para encontrar dúvidas." : "Cadastre a primeira dúvida para orientar a operação."}
          />
        ) : null}

        {!error && dense.total > 0 ? (
          <>
            <DenseTable rows={dense.visibleItems} keyForRow={(faq) => faq.id} columns={columns} sort={dense.sort} onSort={dense.toggleSort} />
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

      {modalOpen ? (
        <FaqFormModal
          key={editing?.id ?? "new"}
          faq={editing}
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

export default FaqPage;
