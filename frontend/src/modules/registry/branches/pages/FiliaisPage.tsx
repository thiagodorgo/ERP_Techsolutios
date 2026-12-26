import { AlertTriangle, Building2, FileImage, Layers, MapPin, Pencil, Plus, RefreshCw, Users, X } from "lucide-react";
import { useCallback, useMemo, useState } from "react";

import { ProportionBars } from "../../../../components/charts/ProportionBars";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, useDenseList } from "../../../../components/dense-list";
import { DetailProp, KpiStatCard } from "../../../../components/patterns";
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
  getBranchKindLabel,
  formatBranchDate,
  formatCnpj,
  hasBranchLogo,
  branchMissingFields,
  isBranchProfileIncomplete,
} from "../branches.adapter";
import type { BranchActiveFilter, BranchItem, BranchKind, BranchesFilters } from "../branches.types";
import { BRANCH_KINDS } from "../branches.types";
import { useBranches, useBranchKindTotals } from "../useBranches";

// Tela "Filiais" (B-LEG-M12-11b · tela 3 da maquete lote-cadastros-m12, aprovada pelo dono em 03/12:
// 12/12 itens MOSTRAR). As "empresas" do sistema velho são FILIAIS da organização (D-M02-7 /
// EM-GLOBAL-empresa-e-filial). Padrão D-PADRAO-BLOCOS-CLICAVEIS: blocos que filtram + linha de uma
// altura que abre o detalhe embaixo. FORA desta tela (blocos próprios): consulta à Receita
// (t3-02/03/04 → B-LEG-M12-11R) e o selo do servidor fiscal (t3-12 → M07, PR #713).
// Carrega a janela de trabalho (limit) uma vez; busca/ordenação/paginação são client-side.
// F3 (B-FECHA-CADASTROS-USUARIO) — Setores e UOPs vivem NESTA página, como filiais tipadas (M12 pergunta 1 = A): três
// blocos clicáveis por tipo trocam a lista (o tipo vai ao servidor, `kind`) e os totais vêm do servidor, um pedido por tipo.
const FILIAL_FILTERS: BranchesFilters = { search: "", isActive: "all", kind: "FILIAL", limit: DENSE_LIST_FETCH_LIMIT };
const SETOR_FILTERS: BranchesFilters = { ...FILIAL_FILTERS, kind: "SETOR" };
const UOP_FILTERS: BranchesFilters = { ...FILIAL_FILTERS, kind: "UOP" };
const FILTERS_BY_KIND: Record<BranchKind, BranchesFilters> = { FILIAL: FILIAL_FILTERS, SETOR: SETOR_FILTERS, UOP: UOP_FILTERS };

// Bloco de tipo: ícone e tom por TOKEN (a catraca de telas não aceita hex novo); fundo = tom do token diluído em branco.
const tint = (token: string) => `color-mix(in srgb, var(${token}) 14%, white)`;
const KIND_BLOCKS: readonly { readonly kind: BranchKind; readonly icon: typeof Building2; readonly token: string; readonly hint: string }[] = [
  { kind: "FILIAL", icon: Building2, token: "--color-status-info", hint: "as empresas do grupo" },
  { kind: "SETOR", icon: Layers, token: "--color-status-success", hint: "divisões de cada filial" },
  { kind: "UOP", icon: MapPin, token: "--color-status-warning", hint: "unidades operacionais" },
];

// Situação (enum `status`) — FEMININO (filial). Desativar/reativar acontece no modal de edição.
const ACTIVE_TABS: readonly { value: BranchActiveFilter; label: string }[] = [
  { value: "all", label: "Todas" },
  { value: "active", label: "Ativas" },
  { value: "inactive", label: "Inativas" },
];

// Setor é masculino ("Ativo"/"Inativo"); filial e UOP são femininos.
const ACTIVE_TABS_MASC: readonly { value: BranchActiveFilter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "active", label: "Ativos" },
  { value: "inactive", label: "Inativos" },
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
// Lista + gráfico lado a lado; em tela estreita o gráfico desce para baixo (a lista nunca passa de ~620 px de largura mínima,
// então "CNPJ" e "Situação" não são cortados a 924 px).
const gridStyle = { display: "flex", flexWrap: "wrap", gap: 16, alignItems: "flex-start" } as const;
const listPaneStyle = { flex: "3 1 620px", minWidth: 0 } as const;
const sidePaneStyle = { flex: "1 1 260px", minWidth: 0 } as const;
const sectionTitleStyle = { marginBottom: 6 } as const;

export function FiliaisPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const [kindView, setKindView] = useState<BranchKind>("FILIAL");
  const canRead = can("branches:read");
  const canCreate = can("branches:create");
  const canUpdate = can("branches:update");
  // `enabled`: quem não lê filiais não dispara pedido nenhum (nem de lista nem de total).
  const view = useBranches(FILTERS_BY_KIND[kindView], { enabled: canRead });
  const { items, pagination, loading, error } = view;
  // As filiais ativas alimentam a coluna "Filial" dos setores e o campo "Filial" do cadastro de setor; na visão de
  // Filiais a própria lista já as traz, então o segundo pedido só existe fora dela.
  const parents = useBranches(FILIAL_FILTERS, { enabled: canRead && kindView !== "FILIAL" });
  const kindTotals = useBranchKindTotals({ enabled: canRead });
  const refresh = useCallback(
    async (background = false) => {
      await Promise.all([view.refresh(background), parents.refresh(background), kindTotals.refresh()]);
    },
    [view.refresh, parents.refresh, kindTotals.refresh],
  );
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) && canRead });

  const [editing, setEditing] = useState<BranchItem | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [kpiFilter, setKpiFilter] = useState<KpiFilter | null>(null);
  const [ufFilter, setUfFilter] = useState<string | null>(null);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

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

  // Filiais disponíveis como mãe de setor: as ativas da janela carregada.
  const filiais = kindView === "FILIAL" ? items : parents.items;
  const filialById = useMemo(() => new Map(filiais.map((filial) => [filial.id, filial])), [filiais]);
  const activeFiliais = useMemo(() => filiais.filter((filial) => filial.status === "active"), [filiais]);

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

  function selectKind(kind: BranchKind) {
    if (kind === kindView) return;
    setKindView(kind);
    setKpiFilter(null);
    setUfFilter(null);
    setExpandedKey(null);
  }

  function toggleKpi(filter: KpiFilter) {
    setKpiFilter((current) => (current === filter ? null : filter));
    setExpandedKey(null);
  }

  function toggleUf(uf: string) {
    setUfFilter((current) => (current === uf ? null : uf));
    setExpandedKey(null);
  }

  const kindLabel = getBranchKindLabel(kindView);
  const parentName = (branch: BranchItem) => (branch.parentBranchId ? filialById.get(branch.parentBranchId)?.name : undefined);

  const filialColumns: DenseColumn<BranchItem>[] = [
    {
      key: "name",
      header: "Filial",
      width: "26%",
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
      width: "21%",
      sortable: true,
      tabular: true,
      sortValue: (branch) => branch.cnpj ?? "",
      render: (branch) => (branch.cnpj ? formatCnpj(branch.cnpj) : <Chip tone="danger">sem CNPJ</Chip>),
    },
    {
      key: "city",
      header: "Cidade",
      width: "18%",
      sortable: true,
      sortValue: (branch) => [branch.city ?? "", branch.state ?? ""].join(" "),
      render: (branch) =>
        branch.city || branch.state ? [branch.city, branch.state].filter(Boolean).join(" · ") : <span style={mutedStyle}>—</span>,
    },
    {
      key: "status",
      header: "Situação",
      width: "18%",
      sortable: true,
      sortValue: (branch) => situationLabel(branch),
      render: (branch) => {
        const missing = branch.kind === "FILIAL" ? branchMissingFields(branch) : [];
        return (
          <>
            <Chip tone={situationTone(branch)}>{situationLabel(branch)}</Chip>
            {missing.length > 0 ? (
              <span title={`Falta: ${missing.join(", ")}`} style={{ marginLeft: "var(--space-8)" }}>
                <Chip tone="warning">Falta completar</Chip>
              </span>
            ) : null}
          </>
        );
      },
    },
  ];

  // Setor e UOP não são empresa: sem CNPJ, sem cidade, sem "cadastro incompleto". O setor mostra a filial-mãe.
  const typedColumns: DenseColumn<BranchItem>[] = [
    {
      key: "name",
      header: kindLabel,
      width: kindView === "SETOR" ? "34%" : "52%",
      sortable: true,
      sortValue: (branch) => branch.name,
      render: (branch) => <strong>{branch.name}</strong>,
    },
    {
      key: "code",
      header: "Código",
      width: "14%",
      sortable: true,
      tabular: true,
      sortValue: (branch) => branch.code,
      render: (branch) => branch.code || <span style={mutedStyle}>—</span>,
    },
    ...(kindView === "SETOR"
      ? [
          {
            key: "parent",
            header: "Filial",
            width: "32%",
            sortable: true,
            sortValue: (branch: BranchItem) => parentName(branch) ?? "",
            render: (branch: BranchItem) => parentName(branch) ?? <span style={mutedStyle}>—</span>,
          } satisfies DenseColumn<BranchItem>,
        ]
      : []),
    {
      key: "status",
      header: "Situação",
      width: "14%",
      sortable: true,
      sortValue: (branch) => situationLabel(branch),
      render: (branch) => <Chip tone={situationTone(branch)}>{situationLabel(branch)}</Chip>,
    },
  ];
  const columns = kindView === "FILIAL" ? filialColumns : typedColumns;

  const dense = useDenseList<BranchItem>({ items: baseItems, columns, filter: filterBranches, defaultSort: { key: "name", dir: "asc" } });

  function renderTypedDetail(branch: BranchItem) {
    const mother = parentName(branch);
    return (
      <div className="pat-ab-detail-content" data-detalhe-de={branch.id}>
        <div className="pat-ab-detail-grid">
          <div className="pat-ab-detail-col">
            <div className="pat-ab-detail-label" style={sectionTitleStyle}>Dados do {getBranchKindLabel(branch.kind).toLowerCase()}</div>
            <DetailProp label="Nome"><strong>{branch.name}</strong></DetailProp>
            <DetailProp label="Código">{branch.code || <span style={mutedStyle}>—</span>}</DetailProp>
            <DetailProp label="Situação"><Chip tone={situationTone(branch)}>{situationLabel(branch)}</Chip></DetailProp>
          </div>
          {branch.kind === "SETOR" ? (
            <div className="pat-ab-detail-col">
              <div className="pat-ab-detail-label" style={sectionTitleStyle}>Vínculo</div>
              <DetailProp label="Filial">{mother ?? <span style={mutedStyle}>não carregada</span>}</DetailProp>
              <DetailProp label="Cadastrado em">{formatBranchDate(branch.createdAt)}</DetailProp>
            </div>
          ) : (
            <div className="pat-ab-detail-col">
              <div className="pat-ab-detail-label" style={sectionTitleStyle}>Vínculo</div>
              <DetailProp label="Cadastrado em">{formatBranchDate(branch.createdAt)}</DetailProp>
            </div>
          )}
        </div>
        {canUpdate && branch.kind === "SETOR" ? (
          <div className="pat-ab-detail-actions">
            <button type="button" className="pat-btn pat-btn--sm" onClick={() => openEdit(branch)}>
              <Pencil size={14} aria-hidden="true" /> Editar setor
            </button>
          </div>
        ) : null}
      </div>
    );
  }

  function renderDetail(branch: BranchItem) {
    if (branch.kind !== "FILIAL") return renderTypedDetail(branch);
    const address = formatBranchAddress(branch);
    return (
      <div className="pat-ab-detail-content" data-detalhe-de={branch.id}>
        <div className="pat-ab-detail-grid">
          <div className="pat-ab-detail-col">
            <div className="pat-ab-detail-label" style={sectionTitleStyle}>Dados da empresa</div>
            <DetailProp label="Razão social"><strong>{branch.name}</strong></DetailProp>
            <DetailProp label="Nome fantasia">{branch.tradeName ?? <span style={mutedStyle}>não informado</span>}</DetailProp>
            <DetailProp label="CNPJ">{branch.cnpj ? formatCnpj(branch.cnpj) : <Chip tone="danger">não informado</Chip>}</DetailProp>
            <DetailProp label="Inscrição estadual">{branch.stateRegistration ?? <span style={mutedStyle}>não informada</span>}</DetailProp>
            <DetailProp label="Telefone">{branch.phone ?? <span style={mutedStyle}>—</span>}</DetailProp>
          </div>
          <div className="pat-ab-detail-col">
            <div className="pat-ab-detail-label" style={sectionTitleStyle}>Endereço, contato e contador</div>
            <DetailProp label="Endereço">{address ?? <span style={mutedStyle}>—</span>}</DetailProp>
            <DetailProp label="E-mail da empresa">{branch.companyEmail ?? <span style={mutedStyle}>—</span>}</DetailProp>
            <DetailProp label="Contato / responsável">
              {branch.contactName || branch.contactPhone
                ? [branch.contactName, branch.contactPhone].filter(Boolean).join(" · ")
                : <span style={mutedStyle}>—</span>}
            </DetailProp>
            <DetailProp label="Contador">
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
            </DetailProp>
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
  const kindChipLabel = kindView === "FILIAL" ? null : `Tipo: ${getBranchKindLabel(kindView, true)}`;
  const createLabel = kindView === "SETOR" ? "Novo setor" : "Nova filial";

  return (
    <section className="page-stack work-orders-page">
      <header className="page-heading page-heading--row">
        <div>
          <span>Cadastros</span>
          <h1>Filiais</h1>
          <p>Filiais, setores e UOPs da organização.</p>
        </div>
        <div className="work-orders-actions">
          <SearchBar value={dense.search} onChange={dense.setSearch} placeholder="Buscar por nome, código ou CNPJ…" />
          {canCreate && kindView !== "UOP" ? (
            <Button type="button" onClick={openCreate}>
              <Plus size={16} aria-hidden /> {createLabel}
            </Button>
          ) : null}
        </div>
      </header>

      {error ? (
        <Alert title="Não foi possível carregar as filiais" tone="warning">
          {error}
        </Alert>
      ) : null}

      <div className="pat-kpi-row pat-kpi-row--3" aria-label="Tipos de cadastro">
        {BRANCH_KINDS.map((kind) => {
          const block = KIND_BLOCKS.find((entry) => entry.kind === kind)!;
          const total = kindTotals.totals[kind];
          const label = getBranchKindLabel(kind, true);
          return (
            <KpiStatCard
              key={kind}
              icon={block.icon}
              iconColor={`var(${block.token})`}
              iconBg={tint(block.token)}
              value={total === null ? "—" : total}
              label={label}
              hint={block.hint}
              pressed={kindView === kind}
              onClick={() => selectKind(kind)}
              ariaLabel={`${label}: ${total === null ? "total indisponível" : `${total} cadastrados`} — ver a lista`}
            />
          );
        })}
      </div>

      {kindView === "FILIAL" ? (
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
      ) : null}

      <div style={gridStyle}>
        <div style={listPaneStyle}>
        <Card
          title={getBranchKindLabel(kindView, true)}
          action={
            <span style={countStyle}>
              {dense.total} registro(s)
              {pagination.total > items.length ? ` · janela: primeiras ${items.length} de ${pagination.total}` : ""}
            </span>
          }
        >
          <div style={filterRowStyle}>
            <span style={filterLabelStyle}>Situação</span>
            {(kindView === "SETOR" ? ACTIVE_TABS_MASC : ACTIVE_TABS).map((tab) => (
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

          {kindChipLabel || activeChipLabel ? (
            <div className="pat-filtro-chip-bar">
              {kindChipLabel ? (
                <span className="pat-filtro-chip">
                  {kindChipLabel}
                  <button type="button" aria-label={`Limpar o filtro ${kindChipLabel}`} onClick={() => selectKind("FILIAL")}>
                    <X size={11} aria-hidden="true" />
                  </button>
                </span>
              ) : null}
              {activeChipLabel ? (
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
              ) : null}
            </div>
          ) : null}

          {loading && items.length === 0 ? <Skeleton lines={5} /> : null}

          {!loading && !error && dense.total === 0 ? (
            <EmptyState
              title={kindView === "FILIAL" ? "Nenhuma filial cadastrada" : kindView === "SETOR" ? "Nenhum setor cadastrado" : "Nenhuma UOP cadastrada"}
              detail={
                dense.hasActiveFilters || kpiFilter || ufFilter
                  ? "Ajuste a busca ou os filtros para encontrar cadastros."
                  : kindView === "FILIAL"
                    ? "Cadastre a matriz e as filiais do grupo com CNPJ, endereço e logo. Os documentos do pátio usam esses dados."
                    : kindView === "SETOR"
                      ? "Cadastre os setores de cada filial. Cada setor pertence a uma filial."
                      : "As UOPs vêm do cadastro do sistema anterior e aparecem aqui quando existirem."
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
                cellTitle={(branch, key) => {
                  if (key === "name") return branch.kind === "FILIAL" ? `${branch.tradeName || branch.name} — ${branch.name}` : branch.name;
                  if (key === "parent") return parentName(branch);
                  if (key === "cnpj") return formatCnpj(branch.cnpj) ?? undefined;
                  if (key === "city") return [branch.city, branch.state].filter(Boolean).join(" · ") || undefined;
                  return undefined;
                }}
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
        </div>

        {kindView === "FILIAL" ? (
        <div style={sidePaneStyle}>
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
        ) : null}
      </div>

      {modalOpen ? (
        <BranchFormModal
          key={editing?.id ?? "new"}
          branch={editing}
          context={context}
          initialKind={kindView === "SETOR" ? "SETOR" : "FILIAL"}
          parentOptions={activeFiliais}
          parentName={editing ? parentName(editing) : undefined}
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

// "Incompleta" é regra de EMPRESA (CNPJ, inscrição, contador): só a filial é cobrada; setor e UOP são Ativo/Inativo.
function situationLabel(branch: BranchItem): string {
  const masculine = branch.kind === "SETOR";
  if (branch.status === "inactive") return masculine ? "Inativo" : "Inativa";
  return branch.kind === "FILIAL" && isBranchProfileIncomplete(branch) ? "Incompleta" : masculine ? "Ativo" : "Ativa";
}

function situationTone(branch: BranchItem): "default" | "success" | "warning" {
  if (branch.status === "inactive") return "default";
  return branch.kind === "FILIAL" && isBranchProfileIncomplete(branch) ? "warning" : "success";
}

export default FiliaisPage;
