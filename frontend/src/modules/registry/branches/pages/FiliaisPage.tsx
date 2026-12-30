import { AlertTriangle, Building2, FileImage, Pencil, Plus, Users } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { ProportionBars } from "../../../../components/charts/ProportionBars";
import { usePaletteSource } from "../../../../components/command-palette/sources";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, sortItems, useDenseList } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../../components/patterns";
import { Button, Card, Chip, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useKeptList } from "../../../../hooks/useKeptList";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { readWholeCompanyAccess } from "../../../fleet/guincheiros/guincheiros.service";
import { getBranch } from "../branches.service";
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
const filterLabelStyle = { fontSize: "var(--text-sm)", color: "var(--text-secondary)" } as const;
const countStyle = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 } as const;
const mutedStyle = { color: "var(--text-secondary)" } as const;
const sectionTitleStyle = { marginBottom: 6 } as const;

// Trocar de organização (ou de filial) remonta a página: filtro, detalhe e janela da anterior não aparecem na nova.
export function FiliaisPage() {
  const { activeContext } = useTenantContext();
  return <FiliaisContent key={`${activeContext?.tenantId ?? ""}:${activeContext?.branchId ?? ""}`} />;
}

function FiliaisContent() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const [kindView, setKindView] = useState<BranchKind>("FILIAL");
  const mayRead = can("branches:read");
  const canCreate = can("branches:create");
  const canUpdate = can("branches:update");
  // `enabled`: quem não lê filiais não dispara pedido nenhum (nem de lista nem de total).
  const view = useBranches(FILTERS_BY_KIND[kindView], { enabled: mayRead });
  const { loading } = view;
  // As filiais ativas alimentam a coluna "Filial" dos setores e o campo "Filial" do cadastro de setor; na visão de
  // Filiais a própria lista já as traz, então o segundo pedido só existe fora dela.
  const parents = useBranches(FILIAL_FILTERS, { enabled: mayRead && kindView !== "FILIAL" });
  const kindTotals = useBranchKindTotals({ enabled: mayRead });
  // Se uma atualização falha, a tela mantém a última leitura boa deste tipo (a falha devolve lista vazia).
  const scope = `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}`;
  const { rows: items, total, kept, unavailable } = useKeptList({
    items: view.items,
    total: view.pagination.total,
    failed: view.source === "fallback",
    scope: `${scope}|${kindView}`,
  });
  const keptParents = useKeptList({ items: parents.items, total: parents.pagination.total, failed: parents.source === "fallback", scope });
  const refused = view.refused || parents.refused;
  const canRead = mayRead && !refused;
  const refresh = useCallback(
    async (background = false) => {
      await Promise.all([view.refresh(background), parents.refresh(background), kindTotals.refresh()]);
    },
    [view.refresh, parents.refresh, kindTotals.refresh],
  );
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) && mayRead });

  const [editing, setEditing] = useState<BranchItem | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editRequestId, setEditRequestId] = useState<string | null>(null);
  const [editError, setEditError] = useState(false);
  const [draftDiscarded, setDraftDiscarded] = useState(false);
  const [canCreateFilial, setCanCreateFilial] = useState(false);
  const [kpiFilter, setKpiFilter] = useState<KpiFilter | null>(null);
  const [ufFilter, setUfFilter] = useState<string | null>(null);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  // O servidor recusou a leitura: nada do que estava na tela fica, nem reabre sozinho se o acesso voltar.
  useEffect(() => {
    if (!refused) return;
    if (modalOpen) setDraftDiscarded(true);
    setEditRequestId(null);
    setExpandedKey(null);
    setModalOpen(false);
    setEditing(null);
  }, [refused, modalOpen]);

  // Sem dado (erro ou primeira carga) o cartão mostra "—", nunca um zero fingido.
  const noData = unavailable || (loading && items.length === 0);
  const windowPartial = total > items.length;
  const windowNote = windowPartial ? `nos primeiros ${items.length} de ${total}` : null;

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

  useEffect(() => {
    setCanCreateFilial(false);
    if (!canRead || !canCreate) return;
    const controller = new AbortController();
    void readWholeCompanyAccess(context, { signal: controller.signal }).then(
      (wholeCompany) => { if (!controller.signal.aborted) setCanCreateFilial(wholeCompany); },
      () => { if (!controller.signal.aborted) setCanCreateFilial(false); },
    );
    return () => controller.abort();
  }, [canRead, canCreate, context]);

  useEffect(() => {
    if (!editRequestId || !canRead || !canUpdate) return;
    let current = true;
    void getBranch(context, editRequestId).then((branch) => {
      if (!current) return;
      setEditRequestId(null);
      if (branch) {
        setEditing(branch);
        setModalOpen(true);
      } else {
        setEditError(true);
      }
    }, () => {
      if (!current) return;
      setEditRequestId(null);
      setEditError(true);
    });
    return () => { current = false; };
  }, [canRead, canUpdate, context, editRequestId]);

  // t3-09 — contagens dos blocos clicáveis, sempre sobre a janela carregada (nada fabricado, D-007).
  const kpis = useMemo(() => countBranchKpis(items), [items]);
  const ufData = useMemo(() => countBranchesByUf(items), [items]);

  // Filiais disponíveis como mãe de setor: as ativas da janela carregada.
  const filiais = kindView === "FILIAL" ? items : keptParents.rows;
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
    setEditError(false);
    setEditRequestId(branch.id);
  }

  function closeModal() {
    setModalOpen(false);
    setEditing(null);
  }

  function selectKind(kind: BranchKind) {
    if (kind === kindView) return;
    setKindView(kind);
    setEditRequestId(null);
    setEditError(false);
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
      sortable: true,
      sortValue: (branch) => branch.tradeName ?? branch.name,
      render: (branch) => branch.tradeName || branch.name,
    },
    {
      key: "code",
      header: "Código",
      width: "72px",
      sortable: true,
      tabular: true,
      sortValue: (branch) => branch.code,
      render: (branch) => branch.code || <span style={mutedStyle}>—</span>,
    },
    {
      // t3-01 — coluna CNPJ na lista; sem CNPJ aparece em vermelho.
      key: "cnpj",
      header: "CNPJ",
      width: "136px",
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
      width: "112px",
      sortable: true,
      sortValue: (branch) => situationLabel(branch),
      render: renderBranchStatus,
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
      render: renderBranchStatus,
    },
  ];
  const columns = kindView === "FILIAL" ? filialColumns : typedColumns;

  const dense = useDenseList<BranchItem>({ items: baseItems, columns, filter: filterBranches, defaultSort: { key: "name", dir: "asc" } });

  const paletteSource = (search: string) =>
    sortItems(filterBranches(baseItems, { search, isActive: dense.status }), columns, dense.sort)
      .slice(0, dense.pageSize)
      .map((item) => ({
        id: item.id,
        label: item.name,
        open: () => {
          dense.setSearch(search);
          setExpandedKey(item.id);
        },
      }));
  usePaletteSource(canRead ? paletteSource : null);

  function renderTypedDetail(branch: BranchItem) {
    const mother = parentName(branch);
    return (
      <div className="pat-ab-detail-content" data-detalhe-de={branch.id}>
        <div className="pat-ab-detail-grid">
          <div className="pat-ab-detail-col">
            <div className="pat-ab-detail-label" style={sectionTitleStyle}>Dados do {getBranchKindLabel(branch.kind).toLowerCase()}</div>
            <DetailProp label="Nome"><strong>{branch.name}</strong></DetailProp>
            <DetailProp label="Código">{branch.code || <span style={mutedStyle}>—</span>}</DetailProp>
            <DetailProp label="Situação">{renderBranchStatus(branch)}</DetailProp>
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
    const missing = branchMissingFields(branch);
    return (
      <div className="pat-ab-detail-content" data-detalhe-de={branch.id}>
        <div className="pat-ab-detail-grid">
          <div className="pat-ab-detail-col">
            <div className="pat-ab-detail-label" style={sectionTitleStyle}>Dados da empresa</div>
            {missing.length > 0 ? <DetailProp label="Cadastro">{`Falta completar: ${missing.join(", ")}.`}</DetailProp> : null}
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

  const activeChipLabel = kpiFilter ? KPI_FILTER_LABEL[kpiFilter] : ufFilter ? `UF: ${ufFilter}` : null;
  const kindChipLabel = kindView === "FILIAL" ? null : `Tipo: ${getBranchKindLabel(kindView, true)}`;
  const createLabel = kindView === "SETOR" ? "Novo setor" : "Nova filial";

  const header = (
    <PageHeader
      kicker="Cadastros"
      title="Filiais"
      subtitle="Filiais, setores e UOPs da organização."
      actions={
        canRead ? (
          <>
            {canCreate && (kindView === "SETOR" || (kindView === "FILIAL" && canCreateFilial)) ? (
              <button type="button" className="pat-btn pat-btn--primary" onClick={openCreate}>
                <Plus size={15} aria-hidden /> {createLabel}
              </button>
            ) : null}
          </>
        ) : undefined
      }
    />
  );

  if (!canRead) {
    return (
      <section className="page-stack work-orders-page">
        {header}
        {draftDiscarded ? <p role="alert">O acesso mudou. As alterações que você ainda não salvou foram descartadas.</p> : null}
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode ver os dados das filiais. Quem cuida é a administração da organização." />
      </section>
    );
  }

  return (
    <section className="page-stack work-orders-page">
      {header}

      {kept ? <StaleDataBanner lastUpdatedAt={kept.at} onRetry={() => void refresh()} /> : null}

      {editError ? <p role="alert">Não foi possível abrir o cadastro para edição. Tente novamente pela lista.</p> : null}
      {editRequestId ? <p role="status">Carregando cadastro…</p> : null}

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
              iconColor="var(--ps-ok)"
              iconBg="var(--ps-ok-fundo)"
              value={noData ? "—" : kpis.active}
              label="Filiais ativas"
              hint={noData ? "sem dado agora" : windowPartial ? `nos primeiros ${items.length}` : `de ${kpis.total} cadastradas`}
              pressed={kpiFilter === "ativas"}
              onClick={() => toggleKpi("ativas")}
              ariaLabel={`Filiais ativas: ${noData ? "sem dado" : `${kpis.active} de ${kpis.total}`} — filtrar a lista`}
            />
            <KpiStatCard
              icon={AlertTriangle}
              iconColor="var(--ps-perigo)"
              iconBg="var(--ps-perigo-fundo)"
              value={noData ? "—" : kpis.incomplete}
              label="Cadastro incompleto"
              hint={noData ? "sem dado agora" : windowPartial ? `nos primeiros ${items.length}` : "falta CNPJ, inscrição ou contador"}
              pressed={kpiFilter === "incompleto"}
              onClick={() => toggleKpi("incompleto")}
              ariaLabel={`Cadastro incompleto: ${noData ? "sem dado" : `${kpis.incomplete} filiais`} — filtrar a lista`}
            />
            <KpiStatCard
              icon={FileImage}
              iconColor="var(--ps-aviso)"
              iconBg="var(--ps-aviso-fundo)"
              value={noData ? "—" : kpis.withoutLogo}
              label="Sem logo"
              hint={noData ? "sem dado agora" : windowPartial ? `nos primeiros ${items.length}` : "documentos saem sem a marca"}
              pressed={kpiFilter === "semlogo"}
              onClick={() => toggleKpi("semlogo")}
              ariaLabel={`Sem logo: ${noData ? "sem dado" : `${kpis.withoutLogo} filiais`} — filtrar a lista`}
            />
            <KpiStatCard
              icon={Users}
              iconColor="var(--ps-aviso)"
              iconBg="var(--ps-aviso-fundo)"
              value={noData ? "—" : kpis.withoutAccountant}
              label="Sem contador"
              hint={noData ? "sem dado agora" : windowPartial ? `nos primeiros ${items.length}` : "o contador recebe as notas"}
              pressed={kpiFilter === "semcontador"}
              onClick={() => toggleKpi("semcontador")}
              ariaLabel={`Sem contador: ${noData ? "sem dado" : `${kpis.withoutAccountant} filiais`} — filtrar a lista`}
            />
          </>
        )}
      </div>
      ) : null}

      {kindView === "FILIAL" && !unavailable && items.length > 0 ? (
        <Card title="Filiais por estado" action={windowNote ? <span style={countStyle}>{windowNote}</span> : undefined}>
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
                  color: "var(--color-status-info)",
                }))}
              />
              <p style={{ ...mutedStyle, fontSize: "var(--text-xs)", marginTop: 10 }}>
                Clique no estado para filtrar a lista.
              </p>
            </>
          )}
        </Card>
      ) : null}

      <FilterChip label={dense.search ? `Busca: ${dense.search}` : null} onClear={() => { dense.setSearch(""); setExpandedKey(null); }} />
      <FilterChip label={kindChipLabel} onClear={() => selectKind("FILIAL")} />
      <FilterChip
        label={activeChipLabel}
        onClear={() => {
          setKpiFilter(null);
          setUfFilter(null);
        }}
      />

      <Card
        title={getBranchKindLabel(kindView, true)}
        action={
          <span style={countStyle}>
            {noData ? "—" : `${dense.total} registro(s)`}
            {windowNote ? ` · ${windowNote}` : ""}
          </span>
        }
      >
        <div style={filterRowStyle}>
          <div className="pat-os-tabs" aria-label="Tipos de cadastro">
            {BRANCH_KINDS.map((kind) => {
              const label = getBranchKindLabel(kind, true);
              const total = kindTotals.totals[kind];
              return (
                <button key={kind} type="button" className={`pat-os-tab${kindView === kind ? " pat-os-tab--active" : ""}`}
                  aria-pressed={kindView === kind} onClick={() => selectKind(kind)}>
                  {label}{total === null ? "" : ` · ${total}`}
                </button>
              );
            })}
          </div>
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
        </div>

        {loading && items.length === 0 ? <Skeleton lines={5} /> : null}

        {!loading && unavailable ? (
          <StatePanel
            embedded
            tone="error"
            title="Não foi possível carregar as filiais"
            detail="Verifique a conexão e tente de novo."
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
          />
        ) : null}

        {!loading && !unavailable && dense.total === 0 ? (
          <StatePanel
            embedded
            tone="empty"
            title={kindView === "FILIAL" ? "Nenhuma filial cadastrada" : kindView === "SETOR" ? "Nenhum setor cadastrado" : "Nenhuma UOP cadastrada"}
            detail={
              dense.hasActiveFilters || kpiFilter || ufFilter
                ? "Ajuste os filtros para encontrar cadastros."
                : kindView === "FILIAL"
                  ? "Cadastre a matriz e as filiais do grupo com CNPJ, endereço e logo. Os documentos do pátio usam esses dados."
                  : kindView === "SETOR"
                    ? "Cadastre os setores de cada filial. Cada setor pertence a uma filial."
                    : "As UOPs vêm do cadastro do sistema anterior e aparecem aqui quando existirem."
            }
          />
        ) : null}

        {!unavailable && dense.total > 0 ? (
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

      {modalOpen && (editing ? canUpdate : canCreate) ? (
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

function renderBranchStatus(branch: BranchItem) {
  const tone = branch.status === "inactive"
    ? { bg: "var(--surface-panel-muted)", fg: "var(--text-secondary)" }
    : branch.kind === "FILIAL" && isBranchProfileIncomplete(branch)
      ? { bg: "var(--ps-aviso-fundo)", fg: "var(--ps-aviso)" }
      : { bg: "var(--ps-ok-fundo)", fg: "var(--ps-ok)" };
  return <StatusPill label={situationLabel(branch)} {...tone} sm />;
}

export default FiliaisPage;
