import { AlertTriangle, Building2, FileImage, Pencil, Plus, RefreshCw, Users, X } from "lucide-react";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";

import { ProportionBars } from "../../../../components/charts/ProportionBars";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, useDenseList } from "../../../../components/dense-list";
import { KpiStatCard } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, EmptyState, SearchBar, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { BranchFormModal } from "../components/BranchFormModal";
import { BranchLogoPreview } from "../components/BranchLogoPreview";
import {
  countBranchesByUf,
  countBranchKpis,
  filterBranches,
  formatBranchAddress,
  formatCnpj,
  hasBranchLogo,
  isBranchProfileIncomplete,
} from "../branches.adapter";
import type { BranchActiveFilter, BranchItem, BranchesFilters } from "../branches.types";
import { useBranches } from "../useBranches";

// Tela "Filiais" (B-LEG-M12-11b · tela 3 da maquete lote-cadastros-m12, aprovada pelo dono em 03/12:
// 12/12 itens MOSTRAR). As "empresas" do sistema velho são FILIAIS da organização (D-M02-7 /
// EM-GLOBAL-empresa-e-filial). Padrão D-PADRAO-BLOCOS-CLICAVEIS: blocos que filtram + linha de uma
// altura que abre o detalhe embaixo. FORA desta tela (blocos próprios): consulta à Receita
// (t3-02/03/04 → B-LEG-M12-11R) e o selo do servidor fiscal (t3-12 → M07, PR #713).
// Carrega a janela de trabalho (limit) uma vez; busca/ordenação/paginação são client-side.
const STABLE_FILTERS: BranchesFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

// Situação (enum `status`) — FEMININO (filial). Desativar/reativar acontece no modal de edição.
const ACTIVE_TABS: readonly { value: BranchActiveFilter; label: string }[] = [
  { value: "all", label: "Todas" },
  { value: "active", label: "Ativas" },
  { value: "inactive", label: "Inativas" },
];

type KpiFilter = "ativas" | "incompleto" | "semlogo" | "semcontador";

const KPI_FILTER_LABEL: Record<KpiFilter, string> = {
  ativas: "Filiais ativas",
  incompleto: "Cadastro incompleto",
  semlogo: "Sem logo",
  semcontador: "Sem contador",
};

const filterRowStyle = { display: "flex", alignItems: "center", gap: "var(--space-8)", flexWrap: "wrap" } as const;
const filterLabelStyle = { fontSize: "var(--text-xs)", color: "var(--text-secondary)", fontWeight: 700, textTransform: "uppercase", letterSpacing: ".04em" } as const;
const countStyle = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 } as const;
const mutedStyle = { color: "var(--text-secondary)" } as const;
const gridStyle = { display: "grid", gridTemplateColumns: "minmax(0, 1.6fr) minmax(0, 1fr)", gap: 16, alignItems: "start" } as const;
const sectionTitleStyle = { marginBottom: 6 } as const;

export function FiliaisPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const { items, pagination, loading, error, refresh } = useBranches(STABLE_FILTERS);
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });

  const [editing, setEditing] = useState<BranchItem | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [kpiFilter, setKpiFilter] = useState<KpiFilter | null>(null);
  const [ufFilter, setUfFilter] = useState<string | null>(null);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  const canRead = can("branches:read");
  const canCreate = can("branches:create");
  const canUpdate = can("branches:update");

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

  // t3-09 — contagens dos blocos clicáveis, sempre sobre a janela carregada (nada fabricado, D-007).
  const kpis = useMemo(() => countBranchKpis(items), [items]);
  const ufData = useMemo(() => countBranchesByUf(items), [items]);

  const baseItems = useMemo(() => {
    return items.filter((item) => {
      if (kpiFilter === "ativas" && item.status !== "active") return false;
      if (kpiFilter === "incompleto" && !(item.status === "active" && isBranchProfileIncomplete(item))) return false;
      if (kpiFilter === "semlogo" && !(item.status === "active" && !hasBranchLogo(item))) return false;
      if (kpiFilter === "semcontador" && !(item.status === "active" && !item.accountantName)) return false;
      if (ufFilter && item.state !== ufFilter) return false;
      return true;
    });
  }, [items, kpiFilter, ufFilter]);

  function openCreate() {
    setEditing(null);
    setModalOpen(true);
  }

  function openEdit(branch: BranchItem) {
    setEditing(branch);
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditing(null);
  }

  function toggleKpi(filter: KpiFilter) {
    setKpiFilter((current) => (current === filter ? null : filter));
    setExpandedKey(null);
  }

  function toggleUf(uf: string) {
    setUfFilter((current) => (current === uf ? null : uf));
    setExpandedKey(null);
  }

  const columns: DenseColumn<BranchItem>[] = [
    {
      key: "name",
      header: "Filial",
      width: "30%",
      sortable: true,
      sortValue: (branch) => branch.tradeName ?? branch.name,
      render: (branch) => <strong>{branch.tradeName || branch.name}</strong>,
    },
    {
      key: "code",
      header: "Código",
      width: "11%",
      sortable: true,
      tabular: true,
      sortValue: (branch) => branch.code,
      render: (branch) => branch.code || <span style={mutedStyle}>—</span>,
    },
    {
      // t3-01 — coluna CNPJ na lista; sem CNPJ aparece em vermelho.
      key: "cnpj",
      header: "CNPJ",
      width: "22%",
      sortable: true,
      tabular: true,
      sortValue: (branch) => branch.cnpj ?? "",
      render: (branch) => (branch.cnpj ? formatCnpj(branch.cnpj) : <Chip tone="danger">sem CNPJ</Chip>),
    },
    {
      key: "city",
      header: "Cidade",
      width: "19%",
      sortable: true,
      sortValue: (branch) => [branch.city ?? "", branch.state ?? ""].join(" "),
      render: (branch) =>
        branch.city || branch.state ? [branch.city, branch.state].filter(Boolean).join(" · ") : <span style={mutedStyle}>—</span>,
    },
    {
      key: "status",
      header: "Situação",
      width: "12%",
      sortable: true,
      sortValue: (branch) => situationLabel(branch),
      render: (branch) => <Chip tone={situationTone(branch)}>{situationLabel(branch)}</Chip>,
    },
  ];

  const dense = useDenseList<BranchItem>({ items: baseItems, columns, filter: filterBranches, defaultSort: { key: "name", dir: "asc" } });

  function renderDetail(branch: BranchItem) {
    const address = formatBranchAddress(branch);
    return (
      <div className="pat-ab-detail-content" data-detalhe-de={branch.id}>
        <div className="pat-ab-detail-grid">
          <div className="pat-ab-detail-col">
            <div className="pat-ab-detail-label" style={sectionTitleStyle}>Dados da empresa</div>
            <Prop label="Razão social"><strong>{branch.name}</strong></Prop>
            <Prop label="Nome fantasia">{branch.tradeName ?? <span style={mutedStyle}>não informado</span>}</Prop>
            <Prop label="CNPJ">{branch.cnpj ? formatCnpj(branch.cnpj) : <Chip tone="danger">não informado</Chip>}</Prop>
            <Prop label="Inscrição estadual">{branch.stateRegistration ?? <span style={mutedStyle}>não informada</span>}</Prop>
            <Prop label="Telefone">{branch.phone ?? <span style={mutedStyle}>—</span>}</Prop>
          </div>
          <div className="pat-ab-detail-col">
            <div className="pat-ab-detail-label" style={sectionTitleStyle}>Endereço, contato e contador</div>
            <Prop label="Endereço">{address ?? <span style={mutedStyle}>—</span>}</Prop>
            <Prop label="E-mail da empresa">{branch.companyEmail ?? <span style={mutedStyle}>—</span>}</Prop>
            <Prop label="Contato / responsável">
              {branch.contactName || branch.contactPhone
                ? [branch.contactName, branch.contactPhone].filter(Boolean).join(" · ")
                : <span style={mutedStyle}>—</span>}
            </Prop>
            <Prop label="Contador">
              {branch.accountantName ? (
                <>
                  {branch.accountantName}
                  {branch.accountantEmail || branch.accountantPhone ? (
                    <span style={mutedStyle}>{` · ${[branch.accountantEmail, branch.accountantPhone].filter(Boolean).join(" · ")}`}</span>
                  ) : null}
                </>
              ) : (
                <Chip tone="warning">sem contador</Chip>
              )}
            </Prop>
          </div>
          <div className="pat-ab-detail-col">
            <div className="pat-ab-detail-label" style={sectionTitleStyle}>Marca</div>
            <div className="pat-ab-detail-field">
              <span className="pat-ab-detail-label">Logo:</span>
              {hasBranchLogo(branch) ? (
                <BranchLogoPreview context={context} branchId={branch.id} logoAttachmentId={branch.logoAttachmentId} width={84} height={40} alt={`Logo da filial ${branch.tradeName || branch.name}`} />
              ) : (
                <span style={mutedStyle}>sem logo · os documentos saem só com o nome</span>
              )}
            </div>
          </div>
        </div>
        {canUpdate ? (
          <div className="pat-ab-detail-actions">
            <button type="button" className="pat-btn pat-btn--sm" onClick={() => openEdit(branch)}>
              <Pencil size={14} aria-hidden="true" /> Editar dados da empresa
            </button>
          </div>
        ) : null}
      </div>
    );
  }

  if (!canRead) {
    return (
      <section className="page-stack work-orders-page">
        <header className="page-heading page-heading--row">
          <div>
            <span>Cadastros</span>
            <h1>Filiais</h1>
          </div>
        </header>
        <Alert title="Acesso não permitido" tone="warning">
          Seu perfil não pode ver os dados das filiais. Quem cuida é a administração da organização.
        </Alert>
      </section>
    );
  }

  const activeChipLabel = kpiFilter ? KPI_FILTER_LABEL[kpiFilter] : ufFilter ? `UF: ${ufFilter}` : null;

  return (
    <section className="page-stack work-orders-page">
      <header className="page-heading page-heading--row">
        <div>
          <span>Cadastros</span>
          <h1>Filiais</h1>
          <p>As empresas do grupo: dados cadastrais, endereço, contatos, contador e marca usada nos documentos.</p>
        </div>
        <div className="work-orders-actions">
          <SearchBar value={dense.search} onChange={dense.setSearch} placeholder="Buscar por nome, código ou CNPJ…" />
          {canCreate ? (
            <Button type="button" onClick={openCreate}>
              <Plus size={16} aria-hidden /> Nova filial
            </Button>
          ) : null}
        </div>
      </header>

      {error ? (
        <Alert title="Não foi possível carregar as filiais" tone="warning">
          {error}
        </Alert>
      ) : null}

      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={loading ? true : undefined}>
        {loading && items.length === 0 ? (
          Array.from({ length: 4 }).map((_, index) => (
            <div key={index} className="pat-kpi" aria-hidden="true">
              <div className="pat-skel" style={{ width: 30, height: 30, borderRadius: 9 }} />
              <div className="pat-skel" style={{ width: "70%", height: 22, marginTop: 12 }} />
              <div className="pat-skel" style={{ width: "50%", height: 11, marginTop: 8 }} />
            </div>
          ))
        ) : (
          <>
            <KpiStatCard
              icon={Building2}
              iconColor="#15803D"
              iconBg="#DCFCE7"
              value={kpis.active}
              label="Filiais ativas"
              hint={`de ${kpis.total} cadastradas`}
              pressed={kpiFilter === "ativas"}
              onClick={() => toggleKpi("ativas")}
              ariaLabel={`Filiais ativas: ${kpis.active} de ${kpis.total} — filtrar a lista`}
            />
            <KpiStatCard
              icon={AlertTriangle}
              iconColor="#DC2626"
              iconBg="#FEF2F2"
              value={kpis.incomplete}
              label="Cadastro incompleto"
              hint="falta CNPJ, inscrição ou contador"
              pressed={kpiFilter === "incompleto"}
              onClick={() => toggleKpi("incompleto")}
              ariaLabel={`Cadastro incompleto: ${kpis.incomplete} filiais — filtrar a lista`}
            />
            <KpiStatCard
              icon={FileImage}
              iconColor="#B45309"
              iconBg="#FFFBEB"
              value={kpis.withoutLogo}
              label="Sem logo"
              hint="documentos saem sem a marca"
              pressed={kpiFilter === "semlogo"}
              onClick={() => toggleKpi("semlogo")}
              ariaLabel={`Sem logo: ${kpis.withoutLogo} filiais — filtrar a lista`}
            />
            <KpiStatCard
              icon={Users}
              iconColor="#B45309"
              iconBg="#FFFBEB"
              value={kpis.withoutAccountant}
              label="Sem contador"
              hint="o contador recebe as notas"
              pressed={kpiFilter === "semcontador"}
              onClick={() => toggleKpi("semcontador")}
              ariaLabel={`Sem contador: ${kpis.withoutAccountant} filiais — filtrar a lista`}
            />
          </>
        )}
      </div>

      <div style={gridStyle}>
        <Card
          title="Filiais"
          action={
            <span style={countStyle}>
              {dense.total} registro(s)
              {pagination.total > items.length ? ` · janela: primeiras ${items.length} de ${pagination.total}` : ""}
            </span>
          }
        >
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

          {activeChipLabel ? (
            <div className="pat-filtro-chip-bar">
              <span className="pat-filtro-chip">
                {activeChipLabel}
                <button
                  type="button"
                  aria-label={`Limpar o filtro ${activeChipLabel}`}
                  onClick={() => {
                    setKpiFilter(null);
                    setUfFilter(null);
                  }}
                >
                  <X size={11} aria-hidden="true" />
                </button>
              </span>
            </div>
          ) : null}

          {loading && items.length === 0 ? <Skeleton lines={5} /> : null}

          {!loading && !error && dense.total === 0 ? (
            <EmptyState
              title="Nenhuma filial cadastrada"
              detail={
                dense.hasActiveFilters || kpiFilter || ufFilter
                  ? "Ajuste a busca ou os filtros para encontrar filiais."
                  : "Cadastre a matriz e as filiais do grupo com CNPJ, endereço e logo. Os documentos do pátio usam esses dados."
              }
            />
          ) : null}

          {!error && dense.total > 0 ? (
            <>
              <DenseTable
                rows={dense.visibleItems}
                keyForRow={(branch) => branch.id}
                columns={columns}
                sort={dense.sort}
                onSort={dense.toggleSort}
                onRowClick={(branch) => setExpandedKey((current) => (current === branch.id ? null : branch.id))}
                expandedKey={expandedKey}
                renderDetail={renderDetail}
                cellTitle={(branch, key) =>
                  key === "name" ? `${branch.tradeName || branch.name} — ${branch.name}` : undefined
                }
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

        <Card title="Filiais por estado">
          {ufData.length === 0 ? (
            <p style={mutedStyle}>Nenhuma filial com UF cadastrada.</p>
          ) : (
            <>
              <ProportionBars
                ariaLabel="Filiais por estado"
                pressedKey={ufFilter ? `uf_${ufFilter}` : null}
                onSelect={(key) => toggleUf(key.replace(/^uf_/, ""))}
                items={ufData.map((entry) => ({
                  key: `uf_${entry.uf}`,
                  label: entry.uf,
                  value: entry.count,
                  displayValue: String(entry.count),
                  color: "#2563EB",
                }))}
              />
              <p style={{ ...mutedStyle, fontSize: "var(--text-xs)", marginTop: 10 }}>
                Clique no estado para filtrar a lista. Responde “onde está a operação”.
              </p>
            </>
          )}
        </Card>
      </div>

      {modalOpen ? (
        <BranchFormModal
          key={editing?.id ?? "new"}
          branch={editing}
          context={context}
          onClose={closeModal}
          onSaved={() => {
            closeModal();
            void refresh();
          }}
          onLogoChanged={() => {
            void refresh();
          }}
        />
      ) : null}
    </section>
  );
}

function situationLabel(branch: BranchItem): string {
  if (branch.status === "inactive") return "Inativa";
  return isBranchProfileIncomplete(branch) ? "Incompleta" : "Ativa";
}

function situationTone(branch: BranchItem): "default" | "success" | "warning" {
  if (branch.status === "inactive") return "default";
  return isBranchProfileIncomplete(branch) ? "warning" : "success";
}

function Prop({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="pat-ab-detail-field">
      <span className="pat-ab-detail-label">{label}</span>
      <span className="pat-ab-detail-val">{children}</span>
    </div>
  );
}

export default FiliaisPage;
