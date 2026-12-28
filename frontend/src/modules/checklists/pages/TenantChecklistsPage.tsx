import { Archive, Copy, ExternalLink, Eye, FileClock, FilePenLine, Lock, Plus, RotateCcw, Search, Send, Settings } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { ProportionBars } from "../../../components/charts/ProportionBars";
import type { DenseColumn } from "../../../components/dense-list";
import { DenseListPagination, DenseTable, useDenseList } from "../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../components/patterns";
import { Button, Card, Skeleton } from "../../../components/ui";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { buildChecklistApiContext } from "../checklist.api-context";
import {
  addComponentToDraft,
  buildChecklistInputFromDraft,
  createEmptyChecklistDraft,
  defaultComponentForType,
  hasChecklistPendingChanges,
} from "../checklist.builder";
import { checklistStatusLabel, checklistTypeLabel, resolveChecklistComponentTypeLabel } from "../checklist.constants";
import { checklistEditorPath, reactivateLockReason, resolveWriteError } from "../checklist-editor.model";
import {
  createTenantChecklist,
  getTenantChecklist,
  listTenantChecklistComponents,
  listTenantChecklists,
  updateTenantChecklist,
} from "../checklist.service";
import { resolveChecklistComponentTile } from "../checklist-tiles";
import { CHECKLIST_TOAST_HANDOFF_KEY } from "./ChecklistEditorPage";
import { isChecklistRefusal } from "./ChecklistRunsPage";
import { ChecklistToast, useChecklistToast } from "../components/ChecklistToast";
import type {
  TenantChecklist,
  TenantChecklistBuilderDraft,
  TenantChecklistComponentCatalogItem,
  TenantChecklistStatus,
  TenantChecklistType,
} from "../types";

// CHECKLIST P1 PR-02a — a LISTA de "Modelos de Checklist" recriada sobre o protótipo do dono
// (Modelos de Checklist.dc.html, bloco scList): header com kicker ADMINISTRAÇÃO, busca 230px,
// filtro de situação, 4 KPI mini-cards contados do payload REAL (D-007), tabela nova com tile do
// primeiro componente, pills de situação e ações-ícone com toast.
//
// CHECKLIST P1 PR-02b — a ponte do builder antigo abaixo da lista MORREU: abrir um modelo (clique
// na linha, ação "Editar/Ver modelo" e "Novo modelo" instantâneo) navega para a sub-rota do EDITOR
// (`/administrator/checklists/:checklistId`), sob o mesmo gate `tenant_checklists:read`.

type ChecklistFilter = TenantChecklistStatus | "all" | "pending_changes";

/**
 * B-SAN3-22 (E3-07/E3b-09, CE-29 da lista) — Inativar/Reativar a partir da LISTA. A listagem não traz `activeRuns`,
 * então o gesto vai direto (sem leitura prévia), com o `updatedAt` da linha; o servidor decide:
 *  · 409 `template_has_active_runs` (Reativar com vistoria em andamento) → relê o detalhe e avisa com N;
 *  · 409 `template_changed_since_read` → relê, atualiza a linha e pede para tentar de novo;
 *  · releitura que falha → aviso de "não confirmado".
 * Pura nas dependências (o smoke a exercita com respostas fabricadas).
 */
export async function toggleChecklistStatusFromList(
  checklist: TenantChecklist,
  deps: {
    readonly update: (id: string, input: { status: TenantChecklistStatus; expectedUpdatedAt: string }) => Promise<TenantChecklist>;
    readonly readDetail: (id: string) => Promise<TenantChecklist>;
  },
): Promise<{ readonly row: TenantChecklist | null; readonly message: string; readonly tone: "ok" | "warn" }> {
  const nextStatus: TenantChecklistStatus = checklist.status === "inactive" ? "draft" : "inactive";
  try {
    const saved = await deps.update(checklist.id, { status: nextStatus, expectedUpdatedAt: checklist.updatedAt });
    return {
      row: saved,
      message:
        nextStatus === "inactive"
          ? "Modelo inativado — não entra em novas ordens."
          : "Modelo reativado como rascunho. Publique para enviar ao aplicativo.",
      tone: "ok",
    };
  } catch (error) {
    const outcome = await resolveWriteError(error, () => deps.readDetail(checklist.id));
    if (outcome.kind === "other") {
      return { row: null, message: error instanceof Error ? error.message : "Falha ao alterar a situação do modelo.", tone: "warn" };
    }
    if (outcome.kind === "unknown") return { row: null, message: outcome.message, tone: "warn" };
    if (outcome.kind === "conflict") {
      return {
        row: outcome.latest,
        message: "Outra pessoa alterou este modelo depois que a lista foi carregada. A linha foi atualizada — confira e tente de novo.",
        tone: "warn",
      };
    }
    return {
      row: outcome.latest,
      message: nextStatus === "draft" ? reactivateLockReason(outcome.lock) || outcome.message : outcome.message,
      tone: "warn",
    };
  }
}

const FILTER_OPTIONS: readonly { readonly value: ChecklistFilter; readonly label: string }[] = [
  { value: "all", label: "Todas as situações" },
  { value: "published", label: "Publicados" },
  { value: "draft", label: "Rascunhos" },
  { value: "pending_changes", label: "Com alterações não publicadas" },
  { value: "inactive", label: "Inativos" },
];

/** KPIs contados do payload REAL da lista — zeros honestos, nunca fabricação (D-007). */
export function computeChecklistKpis(checklists: readonly TenantChecklist[]) {
  return {
    publicados: checklists.filter((checklist) => checklist.status === "published").length,
    rascunhos: checklists.filter((checklist) => checklist.status === "draft").length,
    alteracoesNaoPublicadas: checklists.filter((checklist) => hasChecklistPendingChanges(checklist)).length,
    inativos: checklists.filter((checklist) => checklist.status === "inactive").length,
  };
}

const KPI_CARDS = [
  { key: "publicados", filter: "published", label: "Publicados", hint: "disponíveis no aplicativo", icon: Send, color: "var(--ps-ok)", bg: "var(--ps-ok-fundo)" },
  { key: "rascunhos", filter: "draft", label: "Rascunhos", hint: "ainda não publicados", icon: FilePenLine, color: "var(--text-secondary)", bg: "var(--surface-panel-muted)" },
  { key: "alteracoesNaoPublicadas", filter: "pending_changes", label: "Alterações não publicadas", hint: "o campo ainda usa a versão antiga", icon: FileClock, color: "var(--ps-aviso)", bg: "var(--ps-aviso-fundo)" },
  { key: "inativos", filter: "inactive", label: "Inativos", hint: "fora das novas ordens", icon: Archive, color: "var(--text-muted)", bg: "var(--surface-panel-muted)" },
] as const satisfies readonly { key: keyof ReturnType<typeof computeChecklistKpis>; filter: ChecklistFilter; label: string; hint: string; icon: typeof Send; color: string; bg: string }[];

const TYPE_ORDER: readonly TenantChecklistType[] = ["towing_collection", "towing_delivery", "technical_evidence", "custom"];

const STATUS_PILL: Record<TenantChecklistStatus, { readonly bg: string; readonly fg: string }> = {
  draft: { bg: "var(--surface-panel-muted)", fg: "var(--text-secondary)" },
  published: { bg: "var(--ps-ok-fundo)", fg: "var(--ps-ok)" },
  inactive: { bg: "var(--ps-superficie-2)", fg: "var(--ps-texto-mudo)" },
  archived: { bg: "var(--ps-superficie-2)", fg: "var(--text-muted)" },
};

/** "hoje" quando for hoje; senão dd/mm/aaaa (pt-BR), como no protótipo. */
export function formatChecklistUpdatedAt(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const sameDay =
    date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  return sameDay ? "hoje" : date.toLocaleDateString("pt-BR");
}

/** Rótulo da ação de situação — o mesmo verbo no title e no aria-label (a11y). */
function statusActionLabel(checklist: { readonly status: TenantChecklistStatus }): string {
  return checklist.status === "inactive" ? "Reativar modelo" : "Inativar modelo";
}

/**
 * Esconde-fino das ações de LINHA, como função pura.
 * A junta do PR-02a mostrou que os smokes SSR não provam isto: sem efeitos, a lista nunca carrega
 * e os `doesNotMatch` passam vazios. Decidir aqui torna a regra auditável por teste de unidade —
 * lembrando que a autoridade final é sempre o backend (§2.4); a UI só deixa de oferecer.
 */
export function rowActionVisibility(input: {
  readonly canUpdate: boolean;
  readonly canWrite: boolean;
  readonly canReadRuns: boolean;
}): { readonly open: "edit" | "view"; readonly toggleStatus: boolean; readonly duplicate: boolean; readonly runs: boolean } {
  return {
    open: input.canUpdate ? "edit" : "view",
    toggleStatus: input.canUpdate,
    duplicate: input.canWrite,
    // Leitura de execuções tem gate PRÓPRIO — não herda o de escrita.
    runs: input.canReadRuns,
  };
}

/** Resumo da linha: rótulos PT-BR (mapa local) dos 3 primeiros tipos + " · +N" quando houver mais. */
export function summarizeChecklistComponents(
  components: readonly { readonly type: string; readonly label: string }[],
): string {
  const names = components
    .slice(0, 3)
    .map((component) => resolveChecklistComponentTypeLabel(component.type, component.label))
    .join(" · ");
  return components.length > 3 ? `${names} · +${components.length - 3}` : names;
}

export function TenantChecklistsPage({
  // Costura de teste (SSR não executa efeitos, então o smoke jamais veria o estado carregado):
  // com `initialChecklists`, o primeiro render nasce carregado com esse payload e o markup real
  // das linhas/ações fica auditável. Em produção a prop não é passada — comportamento intocado.
  initialChecklists,
  initialExpandedId,
}: {
  readonly initialChecklists?: readonly TenantChecklist[];
  readonly initialExpandedId?: string;
} = {}) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  // RBAC (§2.4 — a UI só molda; o backend é a autoridade): esconde-fino de TODO botão de escrita
  // dos papéis somente-leitura (o backend já responde 403; a tela não oferece o que não pode).
  const canCreate = can("tenant_checklists:create");
  const canUpdate = can("tenant_checklists:update");
  const canPublish = can("tenant_checklists:publish");
  const canWrite = canCreate || canUpdate || canPublish;
  // "Ver execuções" é LEITURA — gate próprio (junta PR-02a), não o canWrite.
  const canReadRuns = can("checklist_runs:read");
  const navigate = useNavigate();
  const location = useLocation();
  const apiContext = useMemo(() => buildChecklistApiContext(activeContext, session?.accessToken), [activeContext, session?.accessToken]);
  const { toast, showToast } = useChecklistToast();
  const [checklists, setChecklists] = useState<TenantChecklist[]>(() => [...(initialChecklists ?? [])]);
  const [components, setComponents] = useState<TenantChecklistComponentCatalogItem[]>([]);
  // Junta PR-02a (MÉDIA): iniciar em `false` fazia o primeiro frame comitado ser o vazio-hero
  // ("Nenhum modelo ainda — crie o primeiro"), afirmando ausência de dados que existem, ~30ms
  // antes do skeleton. O protótipo nunca mostra o vazio pré-fetch (stLoading é estado próprio).
  const [loading, setLoading] = useState(initialChecklists === undefined);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<ChecklistFilter>("all");
  const [searchTerm, setSearchTerm] = useState("");
  const [typeFilter, setTypeFilter] = useState<TenantChecklistType | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(initialExpandedId ?? null);
  const [refused, setRefused] = useState(false);
  const [loadedAt, setLoadedAt] = useState<string | null>(null);
  // Só a resposta do último pedido vale; uma gravação também descarta a lista pedida antes dela.
  const request = useRef(0);

  const organization = `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}`;
  const shownOrganization = useRef(organization);

  useEffect(() => {
    // Junta PR-02a (BAIXA): ao TROCAR de organização, zera o que está na tela antes do fetch —
    // senão a lista da organização anterior persiste visível durante a troca (§7).
    const changedOrganization = shownOrganization.current !== organization;
    if (changedOrganization) {
      shownOrganization.current = organization;
      setChecklists([]);
      setExpandedId(null);
      setLoadedAt(null);
      setRefused(false);
    }
    // Só a mesma organização recarrega por trás da lista; outra mostra o esqueleto, nunca o "nenhum modelo".
    void loadChecklists(!changedOrganization && checklists.length > 0 && !loading);
    return () => {
      request.current += 1;
    };
  }, [apiContext]);
  useAutoRefresh((background) => loadChecklists(background), { enabled: Boolean(apiContext) && !refused && !saving });

  useEffect(() => {
    // PR-02b: "Salvar e sair" no editor confirma a gravação AQUI — o toast não sobrevive à troca
    // de rota, então a mensagem viaja no state e é consumida uma única vez.
    const handoff = (location.state as Record<string, unknown> | null)?.[CHECKLIST_TOAST_HANDOFF_KEY];
    if (typeof handoff !== "string" || handoff.length === 0) return;

    showToast(handoff, "ok");
    navigate(location.pathname, { replace: true, state: null });
  }, [location.key]);

  const kpis = useMemo(() => computeChecklistKpis(checklists), [checklists]);
  const searched = useMemo(
    () => checklists.filter((checklist) => checklist.name.toLowerCase().includes(searchTerm.trim().toLowerCase())),
    [checklists, searchTerm],
  );
  const filteredChecklists = useMemo(
    () =>
      searched.filter((checklist) => {
        const matchesStatus =
          statusFilter === "all" ||
          (statusFilter === "pending_changes" ? hasChecklistPendingChanges(checklist) : checklist.status === statusFilter);
        return matchesStatus && (!typeFilter || checklist.type === typeFilter);
      }),
    [searched, statusFilter, typeFilter],
  );

  async function loadChecklists(background = false) {
    if (!apiContext) {
      setLoading(false);
      setLoadError("Selecione uma organização ativa para carregar os modelos.");
      return;
    }

    const mine = ++request.current;
    if (!background) {
      setLoading(true);
      setLoadError(null);
    }

    try {
      const [nextChecklists, nextComponents] = await Promise.all([
        listTenantChecklists(apiContext),
        listTenantChecklistComponents(apiContext),
      ]);
      if (request.current !== mine) return;
      setChecklists(nextChecklists);
      setComponents(nextComponents);
      setLoadedAt(new Date().toISOString());
      setLoadError(null);
      setRefused(false);
    } catch (error) {
      if (request.current !== mine) return;
      // Recusa do servidor: nada do que estava na tela fica. Queda de rede ou erro 5xx: sem dados → card de
      // erro; com dados → faixa de dados desatualizados, sem esconder o que já veio.
      if (isChecklistRefusal(error)) {
        setChecklists([]);
        setExpandedId(null);
        setStatusFilter("all");
        setTypeFilter(null);
        setLoadError(null);
        setRefused(true);
      } else {
        setLoadError("A conexão com o servidor falhou. Verifique sua internet e tente novamente — nenhum modelo foi alterado.");
      }
    } finally {
      if (request.current === mine) setLoading(false);
    }
  }

  /** PR-02b: abrir um modelo é NAVEGAR para o editor (rota própria, deep-linkável). */
  function openChecklist(checklist: TenantChecklist) {
    navigate(checklistEditorPath(checklist.id));
  }

  // "Novo modelo" instantâneo do protótipo: cria o rascunho "Novo modelo" (Guincho — Coleta) via
  // POST existente e ABRE o editor no modelo recém-criado. O contrato do backend exige ≥1
  // componente no create, então o rascunho nasce com os componentes padrão do tipo.
  async function handleCreateModel() {
    if (!apiContext) return;

    setSaving(true);

    try {
      const draft = applyTypeDefaults({ ...createEmptyChecklistDraft("towing_collection"), name: "Novo modelo" });
      const saved = await createTenantChecklist(apiContext, buildChecklistInputFromDraft(draft));
      request.current += 1;
      setChecklists((current) => [saved, ...current]);
      openChecklist(saved);
    } catch (item) {
      showToast(item instanceof Error ? item.message : "Falha ao criar o modelo.", "warn");
    } finally {
      setSaving(false);
    }
  }

  // Junta PR-02a (ALTA): o protótipo não desenhou nenhuma ação de Inativar/Reativar, e sem ela a
  // tela perdia o ÚNICO caminho de tirar de circulação um modelo criado por engano pelo "Novo
  // modelo" instantâneo — lixo irremovível pela UI. A capacidade existe no backend e volta aqui
  // (o redesign não pode custar capacidade real); o lugar definitivo dela é o editor, no PR-02c.
  async function handleToggleStatus(checklist: TenantChecklist) {
    if (!apiContext) return;
    const context = apiContext;

    setSaving(true);
    try {
      const result = await toggleChecklistStatusFromList(checklist, {
        update: (id, input) => updateTenantChecklist(context, id, input),
        readDetail: (id) => getTenantChecklist(context, id),
      });
      const row = result.row;
      if (row) {
        request.current += 1;
        setChecklists((current) => upsertChecklist(current, row));
      }
      showToast(result.message, result.tone);
    } finally {
      setSaving(false);
    }
  }

  function applyTypeDefaults(draft: TenantChecklistBuilderDraft): TenantChecklistBuilderDraft {
    if (draft.components.length > 0) {
      return draft;
    }

    const defaultsByType = {
      towing_collection: ["vehicle_selector", "photo_upload"],
      towing_delivery: ["comparison", "acknowledgement"],
      technical_evidence: ["before_after"],
      custom: [],
    } as const;

    return defaultsByType[draft.type].reduce<TenantChecklistBuilderDraft>((currentDraft, componentType) => {
      const component = defaultComponentForType(componentType, components);
      return component ? addComponentToDraft(currentDraft, component) : currentDraft;
    }, draft);
  }

  const columns: DenseColumn<TenantChecklist>[] = [
    {
      key: "name",
      header: "Modelo",
      sortable: true,
      sortValue: (checklist) => checklist.name,
      render: (checklist) => {
        // Tile vem da FONTE ÚNICA do módulo (checklist-tiles) — lista e editor leem o mesmo mapa.
        const tile = resolveChecklistComponentTile(orderedComponents(checklist)[0]?.type ?? "photo_upload");
        const TileIcon = tile.Icon;
        return (
          <span style={{ display: "inline-flex", alignItems: "center", gap: "var(--space-8)" }}>
            <TileIcon size={15} style={{ color: tile.fg }} aria-hidden="true" />
            <strong>{checklist.name}</strong>
          </span>
        );
      },
    },
    { key: "content", header: "Conteúdo", render: (checklist) => summarizeChecklistComponents(orderedComponents(checklist)) },
    { key: "type", header: "Tipo", sortable: true, width: 140, sortValue: (checklist) => checklistTypeLabel[checklist.type], render: (checklist) => checklistTypeLabel[checklist.type] },
    {
      key: "status",
      header: "Situação",
      sortable: true,
      width: 110,
      sortValue: (checklist) => checklistStatusLabel[checklist.status],
      render: (checklist) => <StatusPill sm label={checklistStatusLabel[checklist.status]} {...STATUS_PILL[checklist.status]} />,
    },
    { key: "version", header: "Versão", sortable: true, align: "right", tabular: true, width: 76, sortValue: (checklist) => checklist.version, render: (checklist) => `v${checklist.version}` },
    { key: "updated", header: "Atualizado", sortable: true, tabular: true, width: 100, sortValue: (checklist) => Date.parse(checklist.updatedAt) || 0, render: (checklist) => formatChecklistUpdatedAt(checklist.updatedAt) },
  ];
  const dense = useDenseList<TenantChecklist>({ items: filteredChecklists, columns, filter: keepAll });

  const hasData = checklists.length > 0;
  const showSkeleton = loading && !hasData;
  const showErrorCard = !loading && loadError !== null && !hasData;
  const countByType = (type: TenantChecklistType) => searched.filter((checklist) => checklist.type === type).length;
  const toggleStatusFilter = (filter: ChecklistFilter) => {
    setStatusFilter((current) => (current === filter ? "all" : filter));
    setExpandedId(null);
  };
  const toggleType = (type: TenantChecklistType) => {
    setTypeFilter((current) => (current === type ? null : type));
    setExpandedId(null);
  };
  const filterLabel =
    [
      statusFilter === "all" ? null : FILTER_OPTIONS.find((option) => option.value === statusFilter)?.label,
      typeFilter ? checklistTypeLabel[typeFilter] : null,
    ]
      .filter(Boolean)
      .join(" · ") || null;

  const header = (
    <PageHeader
      kicker="ADMINISTRAÇÃO"
      title="Modelos de Checklist"
      subtitle="Configure os checklists que a equipe de campo preenche no aplicativo — perguntas, fotos obrigatórias, mapa de avarias e assinatura do cliente."
      actions={
        refused ? undefined : (
          <>
            <div className="ckb-search">
              <Search size={15} aria-hidden="true" />
              <input value={searchTerm} onChange={(event) => setSearchTerm(event.target.value)} placeholder="Buscar modelo…" aria-label="Buscar modelo" />
            </div>
            <select
              className="ckb-select"
              value={statusFilter}
              onChange={(event) => {
                setStatusFilter(event.target.value as ChecklistFilter);
                setExpandedId(null);
              }}
              aria-label="Filtrar por situação"
            >
              {FILTER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            {canCreate ? (
              <button type="button" className="pat-btn pat-btn--primary" onClick={() => void handleCreateModel()} disabled={saving || !apiContext}>
                <Plus size={15} aria-hidden="true" />
                Novo modelo
              </button>
            ) : null}
          </>
        )
      }
    />
  );

  return (
    <div className="page-stack ckb-page">
      {header}

      {refused ? (
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso aos modelos de checklist. Peça ao administrador da organização." />
      ) : null}

      {!refused && showSkeleton ? <ChecklistListSkeleton /> : null}

      {!refused && showErrorCard ? (
        <StatePanel
          tone="error"
          title="Não foi possível carregar os modelos"
          detail={loadError}
          actions={<StatePanelAction label="Tentar de novo" onClick={() => void loadChecklists()} />}
        />
      ) : null}

      {!refused && !showSkeleton && !showErrorCard ? (
        <>
          {loadError && hasData ? <StaleDataBanner lastUpdatedAt={loadedAt} onRetry={() => void loadChecklists()} /> : null}

          {!canWrite ? (
            <div className="ckb-readonly-banner">
              <div className="ckb-readonly-tile" aria-hidden="true">
                <Lock size={16} />
              </div>
              <div>
                <div className="ckb-readonly-title">Você está no modo somente leitura</div>
                <div className="ckb-readonly-sub">Seu perfil permite consultar os modelos, mas não criar, editar ou publicar.</div>
              </div>
            </div>
          ) : null}

          {hasData ? (
            <>
              <div className="pat-kpi-row pat-kpi-row--4">
                {KPI_CARDS.map((card) => (
                  <KpiStatCard
                    key={card.key}
                    icon={card.icon}
                    iconBg={card.bg}
                    iconColor={card.color}
                    value={kpis[card.key].toLocaleString("pt-BR")}
                    label={card.label}
                    hint={card.hint}
                    pressed={statusFilter === card.filter}
                    border={statusFilter === card.filter ? "var(--color-status-info)" : undefined}
                    onClick={() => toggleStatusFilter(card.filter)}
                  />
                ))}
              </div>

              <Card title="Modelos por tipo">
                <ProportionBars
                  ariaLabel="Modelos por tipo"
                  pressedKey={typeFilter ? checklistTypeLabel[typeFilter] : null}
                  onSelect={(key) => toggleType(TYPE_ORDER.find((type) => checklistTypeLabel[type] === key)!)}
                  items={TYPE_ORDER.filter((type) => countByType(type) > 0).map((type) => ({
                    key: checklistTypeLabel[type],
                    label: checklistTypeLabel[type],
                    value: countByType(type),
                    displayValue: countByType(type).toLocaleString("pt-BR"),
                    color: "var(--color-status-info)",
                  }))}
                />
              </Card>

              <FilterChip
                label={filterLabel}
                onClear={() => {
                  setStatusFilter("all");
                  setTypeFilter(null);
                  setExpandedId(null);
                }}
              />

              <Card title="Modelos">
                {filteredChecklists.length === 0 ? (
                  <StatePanel tone="empty" embedded title="Nenhum modelo encontrado" detail="Ajuste a busca ou o filtro de situação." />
                ) : (
                  <>
                    <DenseTable
                      rows={dense.visibleItems}
                      keyForRow={(checklist) => checklist.id}
                      columns={columns}
                      sort={dense.sort}
                      onSort={dense.toggleSort}
                      cellTitle={(checklist, key) =>
                        key === "name" ? checklist.name : key === "content" ? summarizeChecklistComponents(orderedComponents(checklist)) : undefined
                      }
                      onRowClick={(checklist) => setExpandedId((current) => (current === checklist.id ? null : checklist.id))}
                      expandedKey={expandedId}
                      renderDetail={renderChecklistDetail}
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
                )}
              </Card>
            </>
          ) : (
            <StatePanel
              tone="empty"
              title="Nenhum modelo ainda — crie o primeiro"
              detail="Um modelo define o que o guincheiro precisa fotografar, marcar e assinar em campo. Comece por uma vistoria de coleta: leva menos de 5 minutos."
              actions={
                canCreate ? <StatePanelAction label="Criar primeiro modelo" onClick={() => void handleCreateModel()} /> : undefined
              }
            />
          )}
        </>
      ) : null}

      <ChecklistToast toast={toast} />
    </div>
  );

  function renderChecklistDetail(checklist: TenantChecklist) {
    const rowActions = rowActionVisibility({ canUpdate, canWrite, canReadRuns });
    const openLabel = rowActions.open === "edit" ? "Editar modelo" : "Ver modelo";
    return (
      <div className="pat-ab-detail-content">
        <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
          <div className="pat-ab-detail-col">
            <DetailProp label="Tipo">{checklistTypeLabel[checklist.type]}</DetailProp>
            <DetailProp label="Situação">
              <StatusPill sm label={checklistStatusLabel[checklist.status]} {...STATUS_PILL[checklist.status]} />
              {hasChecklistPendingChanges(checklist) ? <StatusPill sm label="Alterações não publicadas" bg="var(--ps-aviso-fundo)" fg="var(--ps-aviso)" /> : null}
            </DetailProp>
            <DetailProp label="Versão">{`v${checklist.version}`}</DetailProp>
          </div>
          <div className="pat-ab-detail-col">
            <DetailProp label="Campos">{checklist.components.length}</DetailProp>
            <DetailProp label="Atualizado">{formatChecklistUpdatedAt(checklist.updatedAt)}</DetailProp>
            <DetailProp label="Publicado em">{checklist.publishedAt ? formatChecklistUpdatedAt(checklist.publishedAt) : "—"}</DetailProp>
          </div>
        </div>
        <DetailProp label="O que se preenche">{summarizeChecklistComponents(orderedComponents(checklist)) || "—"}</DetailProp>
        <div className="pat-ab-detail-actions">
          <Button type="button" size="sm" onClick={() => openChecklist(checklist)}>
            {rowActions.open === "edit" ? <Settings size={14} aria-hidden /> : <Eye size={14} aria-hidden />} {openLabel}
          </Button>
          {rowActions.toggleStatus ? (
            <Button type="button" size="sm" variant="secondary" disabled={saving} onClick={() => void handleToggleStatus(checklist)}>
              {checklist.status === "inactive" ? <RotateCcw size={14} aria-hidden /> : <Archive size={14} aria-hidden />} {statusActionLabel(checklist)}
            </Button>
          ) : null}
          {rowActions.duplicate ? (
            <Button type="button" size="sm" variant="ghost" onClick={() => showToast("Duplicar modelo estará disponível em breve.", "info")}>
              <Copy size={14} aria-hidden /> Duplicar modelo
            </Button>
          ) : null}
          {/* Junta PR-02a (BAIXA): "Ver execuções" é ação de LEITURA — gate próprio. */}
          {rowActions.runs ? (
            <Button type="button" size="sm" variant="ghost" onClick={() => navigate("/operations/checklists")}>
              <ExternalLink size={14} aria-hidden /> Ver execuções deste modelo
            </Button>
          ) : null}
        </div>
      </div>
    );
  }
}

function orderedComponents(checklist: TenantChecklist) {
  return [...checklist.components].sort((a, b) => a.orderIndex - b.orderIndex);
}

// Busca, situação e tipo já foram aplicados acima; a lista densa só ordena e pagina.
function keepAll(items: readonly TenantChecklist[]): TenantChecklist[] {
  return [...items];
}

function ChecklistListSkeleton() {
  return (
    <div className="ckb-skl-card" aria-busy="true">
      <Skeleton lines={5} />
    </div>
  );
}

function upsertChecklist(current: TenantChecklist[], checklist: TenantChecklist): TenantChecklist[] {
  const exists = current.some((item) => item.id === checklist.id);
  if (!exists) return [checklist, ...current];
  return current.map((item) => (item.id === checklist.id ? checklist : item));
}
