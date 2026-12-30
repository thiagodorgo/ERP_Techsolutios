import { AlertTriangle, Building2, FileImage, Pencil, Plus, Users } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { ProportionBars } from "../../../../components/charts/ProportionBars";
import type { DenseColumn } from "../../../../components/dense-list";
import { DENSE_LIST_PARAM, DenseTable, DENSE_LIST_FETCH_LIMIT, sortItems, useDenseList } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill, TablePager } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useKeptList } from "../../../../hooks/useKeptList";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { usePaletteSource } from "../../../../components/command-palette/sources";
import { ApiError } from "../../../../services/api/client";
import { readWholeCompanyAccess } from "../../../fleet/guincheiros/guincheiros.service";
import { getBranch, listBranchesFromApi } from "../branches.service";
import { BranchFormModal } from "../components/BranchFormModal";
import { BranchLogoPreview } from "../components/BranchLogoPreview";
import {
  branchReceitaSummary,
  receitaStatusLabel,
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
// altura que abre o detalhe embaixo. A busca lateral consulta o servidor; a ordenação
// e a paginação operam sobre a janela declarada acima da lista.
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
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  return <FiliaisContent key={JSON.stringify([session?.user.id, activeContext?.tenantId, activeContext?.branchId])} />;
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
  const [params, setParams] = useSearchParams();
  const search = params.get(DENSE_LIST_PARAM.search)?.trim() ?? "";
  const rawStatus = params.get(DENSE_LIST_PARAM.status);
  const status = rawStatus === "active" || rawStatus === "inactive" ? rawStatus : "all";
  const filters = useMemo(() => ({ ...FILTERS_BY_KIND[kindView], search, isActive: status } as const), [kindView, search, status]);
  const view = useBranches(filters, { enabled: mayRead });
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
    scope: `${scope}|${kindView}|${search}|${status}`,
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
  const [canCreateFilial, setCanCreateFilial] = useState(false);
  const [kpiFilter, setKpiFilter] = useState<KpiFilter | null>(null);
  const [ufFilter, setUfFilter] = useState<string | null>(null);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [selectedResult, setSelectedResult] = useState<{ id: string; search: string } | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [loadingEdit, setLoadingEdit] = useState(false);
  const [discardedDraft, setDiscardedDraft] = useState(false);
  const editRequest = useRef<AbortController | null>(null);
  const dirtyDraft = useRef(false);
  const allowedToEdit = useRef(false);
  allowedToEdit.current = canRead && canUpdate;

  useEffect(() => () => editRequest.current?.abort(), []);

  useEffect(() => {
    if (canRead) return;
    editRequest.current?.abort();
    if (dirtyDraft.current) setDiscardedDraft(true);
    dirtyDraft.current = false;
    setLoadingEdit(false);
    setEditError(null);
    setExpandedKey(null);
    setSelectedResult(null);
    setModalOpen(false);
    setEditing(null);
  }, [canRead]);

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
    editRequest.current?.abort();
    setLoadingEdit(false);
    setEditError(null);
    setEditing(null);
    setModalOpen(true);
  }

  async function openEdit(branch: BranchItem) {
    editRequest.current?.abort();
    const request = new AbortController();
    editRequest.current = request;
    setLoadingEdit(true);
    setEditError(null);
    try {
      const fresh = await getBranch(context, branch.id, request.signal);
      if (request.signal.aborted || !allowedToEdit.current) return;
      if (!fresh) throw new Error("Cadastro indisponível");
      setEditing(fresh);
      setModalOpen(true);
    } catch (error) {
      if (request.signal.aborted) return;
      setEditError(error instanceof ApiError && (error.status === 403 || error.status === 404)
        ? "Seu perfil não pode abrir esta filial para edição."
        : "Não foi possível abrir os dados para edição. Tente de novo.");
    } finally {
      if (!request.signal.aborted) setLoadingEdit(false);
    }
  }

  function closeModal() {
    dirtyDraft.current = false;
    setModalOpen(false);
    setEditing(null);
  }

  function selectKind(kind: BranchKind) {
    if (kind === kindView) return;
    editRequest.current?.abort();
    setLoadingEdit(false);
    setEditError(null);
    setKindView(kind);
    setSelectedResult(null);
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
      width: "15%",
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
      render: (branch) => branch.name,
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
  const openResult = useRef<(branch: BranchItem, term: string) => void>(() => undefined);
  openResult.current = (branch, term) => {
    if (!canRead) return;
    setKpiFilter(null);
    setUfFilter(null);
    setExpandedKey(null);
    setSelectedResult({ id: branch.id, search: term });
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.set(DENSE_LIST_PARAM.search, term);
      next.delete(DENSE_LIST_PARAM.status);
      next.delete(DENSE_LIST_PARAM.page);
      return next;
    }, { replace: true });
  };

  const paletteOwner = useMemo(() => ({ context, kindView }), [context, kindView]);
  const activePaletteOwner = useRef<typeof paletteOwner | null>(null);
  activePaletteOwner.current = canRead ? paletteOwner : null;
  useEffect(() => {
    activePaletteOwner.current = canRead ? paletteOwner : null;
    return () => { activePaletteOwner.current = null; };
  }, [canRead, paletteOwner]);

  const paletteSource = useCallback(async (term: string) => {
    const found = await listBranchesFromApi(paletteOwner.context, { kind: paletteOwner.kindView, search: term, limit: 8 });
    if (activePaletteOwner.current !== paletteOwner || found.source !== "api") return [];
    return found.items.map((branch) => ({
      id: branch.id,
      label: [branch.tradeName || branch.name, formatCnpj(branch.cnpj) || branch.code].filter(Boolean).join(" · "),
      open: () => {
        if (activePaletteOwner.current === paletteOwner) openResult.current(branch, term);
      },
    }));
  }, [paletteOwner]);
  usePaletteSource(canRead ? paletteSource : null);

  useEffect(() => {
    if (!selectedResult || selectedResult.search !== search || loading) return;
    const ordered = sortItems(filterBranches(baseItems, { search, isActive: status }), columns, dense.sort);
    const index = ordered.findIndex(({ id }) => id === selectedResult.id);
    if (index < 0) return;
    setExpandedKey(selectedResult.id);
    setSelectedResult(null);
    const page = Math.floor(index / dense.pageSize) + 1;
    if (page !== dense.page) dense.setPage(page);
  }, [baseItems, columns, dense, loading, search, selectedResult, status]);

  function openReceitaWarning(branch: BranchItem) {
    setKpiFilter(null);
    setUfFilter(null);
    setSelectedResult({ id: branch.id, search });
  }

  const receitaWarnings = items.filter(({ kind, receitaStatus }) =>
    kind === "FILIAL" && receitaStatus && receitaStatus.toUpperCase() !== "ATIVA");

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
            <DetailProp label="Situação na Receita">{branchReceitaSummary(branch)}</DetailProp>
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
  const shownTotal = !kpiFilter && !ufFilter ? total : dense.total;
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
      <section className="page-stack work-orders-page filiais-page">
        {header}
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode ver os dados das filiais. Quem cuida é a administração da organização." />
        {discardedDraft ? <Alert tone="warning" title="Alterações descartadas">O acesso mudou e o rascunho da filial foi descartado.</Alert> : null}
      </section>
    );
  }

  return (
    <section className="page-stack work-orders-page filiais-page">
      {header}
      <style>{`
        .filiais-page .branch-form .ui-field small {
          font-weight: 400;
        }
        .ps-shell:has(.filiais-page) .command-palette__option[aria-selected="true"] {
          background: var(--tela-info);
          color: var(--text-inverse);
        }
        @media (max-width: 980px) {
          .filiais-page .pat-ab-table thead th,
          .filiais-page .pat-ab-row > td {
            padding-inline: var(--space-8);
          }
          .filiais-page .pat-ab-detail-field {
            flex-wrap: wrap;
          }
        }
      `}</style>

      {kept ? <StaleDataBanner lastUpdatedAt={kept.at} onRetry={() => void refresh()} /> : null}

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
            <div style={{ maxHeight: "calc(var(--space-32) * 6)", overflowY: "auto" }}>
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
            </div>
          )}
        </Card>
      ) : null}

      {receitaWarnings.length ? (
        <Alert tone="warning" title="Situação na Receita">
          <span>Notas e cobranças dessas filiais podem ser recusadas. Confira com o contador.</span>
          <span style={{ ...filterRowStyle, maxHeight: "calc(var(--space-32) * 3)", overflowY: "auto" }}>
            {receitaWarnings.map((branch) => (
              <Button key={branch.id} type="button" variant="secondary" size="sm" onClick={() => openReceitaWarning(branch)}>
                {branch.tradeName || branch.name} · {formatCnpj(branch.cnpj)} · {receitaStatusLabel(branch.receitaStatus ?? "")}
              </Button>
            ))}
          </span>
        </Alert>
      ) : null}
      {loadingEdit ? <p role="status">Carregando os dados para edição…</p> : null}
      {editError ? <Alert tone="warning" title="Edição da filial">{editError}</Alert> : null}
      <FilterChip label={search ? `Busca: ${search}` : null} onClear={() => dense.setSearch("")} />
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
            {noData ? "—" : `${shownTotal} ${shownTotal === 1 ? "registro" : "registros"}`}
            {windowNote ? ` · ${windowNote}` : ""}
          </span>
        }
      >
        <div style={filterRowStyle}>
          <div className="pat-os-tabs" role="group" aria-label="Tipos de cadastro">
            {BRANCH_KINDS.map((kind) => {
              const label = getBranchKindLabel(kind, true);
              const count = kindTotals.totals[kind];
              return (
                <button key={kind} type="button" className={kindView === kind ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
                  aria-pressed={kindView === kind} onClick={() => selectKind(kind)}>
                  {label} ({count ?? "—"})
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
                ? "Ajuste a busca ou os filtros para encontrar cadastros."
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
            <TablePager
              pageSize={dense.pageSize}
              pageSizeOptions={dense.pageSizeOptions}
              rangeLabel={`${dense.pageStart}–${dense.pageEnd} de ${dense.total}`}
              canPrev={dense.page > 1}
              canNext={dense.page < dense.totalPages}
              onPrev={() => dense.setPage(dense.page - 1)}
              onNext={() => dense.setPage(dense.page + 1)}
              onPageSize={dense.setPageSize}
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
          canCreateFilial={canCreateFilial}
          parentOptions={activeFiliais}
          parentName={editing ? parentName(editing) : undefined}
          onClose={closeModal}
          canLookup={canUpdate}
          canSave={editing ? canUpdate : canCreate}
          onDirtyChange={(dirty) => { dirtyDraft.current = dirty; }}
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
  const missing = branch.kind === "FILIAL" ? branchMissingFields(branch) : [];
  const tone = branch.status === "inactive"
    ? { bg: "var(--surface-panel-muted)", fg: "var(--text-secondary)" }
    : branch.kind === "FILIAL" && isBranchProfileIncomplete(branch)
      ? { bg: "var(--ps-aviso-fundo)", fg: "var(--ps-aviso)" }
      : { bg: "var(--ps-ok-fundo)", fg: "var(--ps-ok)" };
  return (
    <span title={missing.length ? `Falta: ${missing.join(", ")}` : undefined}>
      <StatusPill label={situationLabel(branch)} {...tone} sm />
    </span>
  );
}

export default FiliaisPage;
