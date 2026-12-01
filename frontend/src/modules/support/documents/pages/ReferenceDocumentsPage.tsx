import { RefreshCw } from "lucide-react";
import type { CSSProperties } from "react";

import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, useDenseList } from "../../../../components/dense-list";
import { Alert, Button, Card, Chip, EmptyState, SearchBar, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useTenantContext } from "../../../../providers/TenantProvider";
import {
  filterReferenceDocuments,
  formatReferenceDocumentDate,
  getReferenceDocumentScopeLabel,
  getReferenceDocumentStatusLabel,
  getReferenceDocumentStatusTone,
} from "../reference-document.adapter";
import type { ReferenceDocumentActiveFilter, ReferenceDocumentFilters, ReferenceDocumentItem } from "../reference-document.types";
import { useReferenceDocuments } from "../useReferenceDocuments";

// Manuais — B-LEG-M12-10. Somente leitura (decisão 4 = C): documentos estáticos do acervo,
// com título, versão e data. A permissão de leitura é faq:read (o servidor é a autoridade).
const STABLE_FILTERS: ReferenceDocumentFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

const ACTIVE_TABS: readonly { value: ReferenceDocumentActiveFilter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "active", label: "Ativos" },
  { value: "inactive", label: "Inativos" },
];

const filterRowStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", flexWrap: "wrap" };
const filterLabelStyle: CSSProperties = { fontSize: "var(--text-xs)", color: "var(--text-secondary)", fontWeight: 700, textTransform: "uppercase", letterSpacing: ".04em" };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
const mutedStyle: CSSProperties = { color: "var(--text-secondary)" };

export function ReferenceDocumentsPage() {
  const { activeContext } = useTenantContext();
  const { items, pagination, loading, error, refresh } = useReferenceDocuments(STABLE_FILTERS);
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });

  const columns: DenseColumn<ReferenceDocumentItem>[] = [
    {
      key: "title",
      header: "Documento",
      sortable: true,
      sortValue: (document) => document.title,
      render: (document) => <strong>{document.title}</strong>,
    },
    {
      key: "version",
      header: "Versão",
      sortable: true,
      tabular: true,
      sortValue: (document) => document.version,
      render: (document) => document.version || <span style={mutedStyle}>—</span>,
    },
    {
      key: "documentDate",
      header: "Data do documento",
      sortable: true,
      tabular: true,
      sortValue: (document) => document.documentDate ?? "",
      render: (document) => <span style={mutedStyle}>{formatReferenceDocumentDate(document.documentDate)}</span>,
    },
    {
      key: "scope",
      header: "Disponível para",
      sortable: true,
      sortValue: (document) => getReferenceDocumentScopeLabel(document.isGlobal),
      render: (document) => <span style={mutedStyle}>{getReferenceDocumentScopeLabel(document.isGlobal)}</span>,
    },
    {
      key: "status",
      header: "Situação",
      sortable: true,
      sortValue: (document) => getReferenceDocumentStatusLabel(document.isActive),
      render: (document) => <Chip tone={getReferenceDocumentStatusTone(document.isActive)}>{getReferenceDocumentStatusLabel(document.isActive)}</Chip>,
    },
  ];

  const dense = useDenseList<ReferenceDocumentItem>({ items, columns, filter: filterReferenceDocuments, defaultSort: { key: "title", dir: "asc" } });

  return (
    <section className="page-stack work-orders-page">
      <header className="page-heading page-heading--row">
        <div>
          <span>Ajuda</span>
          <h1>Manuais</h1>
          <p>Documentos da operação — normas, instruções e materiais de referência.</p>
        </div>
        <div className="work-orders-actions">
          <SearchBar value={dense.search} onChange={dense.setSearch} placeholder="Buscar por documento ou versão…" />
        </div>
      </header>

      {error ? (
        <Alert title="Não foi possível carregar os manuais" tone="warning">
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
        title="Manuais disponíveis"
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
            title="Nenhum manual disponível"
            detail={dense.hasActiveFilters ? "Ajuste a busca ou a situação para encontrar manuais." : "Os manuais do acervo aparecem aqui quando disponíveis."}
          />
        ) : null}

        {!error && dense.total > 0 ? (
          <>
            <DenseTable rows={dense.visibleItems} keyForRow={(document) => document.id} columns={columns} sort={dense.sort} onSort={dense.toggleSort} />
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
    </section>
  );
}

export default ReferenceDocumentsPage;
