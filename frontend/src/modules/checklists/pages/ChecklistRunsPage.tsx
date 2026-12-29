import { ClipboardList, Play, Truck, Wrench } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";

import { ProportionBars } from "../../../components/charts/ProportionBars";
import type { DenseColumn } from "../../../components/dense-list";
import { DenseListPagination, DenseTable, useDenseList } from "../../../components/dense-list";
import { normalizeText } from "../../../components/command-palette/logic";
import { usePaletteSource } from "../../../components/command-palette/sources";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../components/patterns";
import { Button, Card, Skeleton } from "../../../components/ui";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ApiError } from "../../../services/api/client";
import { listAvailableChecklists } from "../checklist-runtime.service";
import { checklistStatusLabel, checklistTypeLabel as typeLabel, resolveChecklistComponentTypeLabel } from "../checklist.constants";
import type { ChecklistApiContext, ChecklistAvailableItem, TenantChecklistType } from "../types";
import { useNarrowScreen } from "../../registry/price-tables/useNarrowScreen";

// Junta PR-02a: o mapa local dizia "Customizado" e "Coleta/Reboque" enquanto o resto do módulo já
// usava "Personalizado" e "Guincho — Coleta". Uma copy só, vinda de checklist.constants.

const TYPE_CARDS: readonly { readonly type: TenantChecklistType; readonly icon: typeof Truck }[] = [
  { type: "towing_collection", icon: Truck },
  { type: "towing_delivery", icon: Truck },
  { type: "technical_evidence", icon: Wrench },
  { type: "custom", icon: ClipboardList },
];

/** A recusa do servidor (401/403) é a única leitura que tira os dados da tela. */
export function isChecklistRefusal(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}

type Loaded = { readonly scope: string; readonly items: readonly ChecklistAvailableItem[]; readonly at: string };

export function ChecklistRunsPage({ tabs = null }: { readonly tabs?: ReactNode } = {}) {
  const navigate = useNavigate();
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  // RBAC (§2.4) — só quem pode INICIAR uma execução vê o botão (o backend valida checklist_runs:create).
  const canStartRun = can("checklist_runs:create");
  const [loadedData, setLoadedData] = useState<Loaded | null>(null);
  const [typeFilter, setTypeFilter] = useState<TenantChecklistType | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // Item escolhido na busca da barra lateral: a lista mostra só ele, aberto, até "Limpar filtro".
  const [focusId, setFocusId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [refused, setRefused] = useState(false);
  const context = useMemo(() => buildChecklistContext(session?.accessToken, activeContext), [activeContext, session?.accessToken]);
  const scope = `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}`;
  // Só a resposta do último pedido vale (troca de organização descarta a atrasada).
  const request = useRef(0);

  const load = useCallback(
    async (background = false) => {
      if (!context) return;
      const mine = ++request.current;
      if (!background) {
        setRefused(false);
        setLoading(true);
      }
      try {
        const available = await listAvailableChecklists(context);
        if (request.current !== mine) return;
        setLoadedData({ scope, items: available, at: new Date().toISOString() });
        setFailed(false);
        setRefused(false);
      } catch (error) {
        if (request.current !== mine) return;
        if (isChecklistRefusal(error)) {
          setLoadedData(null);
          setExpandedId(null);
          setTypeFilter(null);
          setRefused(true);
          setFailed(false);
        } else {
          setFailed(true);
        }
      } finally {
        if (request.current === mine) setLoading(false);
      }
    },
    [context, scope],
  );

  useEffect(() => {
    void load();
    return () => {
      request.current += 1;
    };
  }, [load]);
  useAutoRefresh(load, { enabled: Boolean(context) && !refused });

  const data = loadedData?.scope === scope ? loadedData : null;
  const items = useMemo(() => data?.items ?? [], [data]);

  const denseFilter = useCallback(
    (list: readonly ChecklistAvailableItem[]) => list.filter((item) => (!typeFilter || item.type === typeFilter) && (!focusId || item.id === focusId)),
    [typeFilter, focusId],
  );

  const paletteSource = useCallback(
    (query: string) =>
      items
        .filter((item) => normalizeText(item.name).includes(normalizeText(query)))
        .map((item) => ({
          id: item.id,
          label: item.name,
          open: () => {
            setTypeFilter(null);
            setFocusId(item.id);
            setExpandedId(item.id);
          },
        })),
    [items],
  );
  usePaletteSource(refused ? null : paletteSource);

  const columns: DenseColumn<ChecklistAvailableItem>[] = [
    { key: "name", header: "Checklist", sortable: true, sortValue: (item) => item.name, render: (item) => <strong>{item.name}</strong> },
    { key: "type", header: "Tipo", sortable: true, width: 170, sortValue: (item) => typeLabel[item.type], render: (item) => typeLabel[item.type] },
    { key: "version", header: "Versão", sortable: true, align: "right", tabular: true, width: 80, sortValue: (item) => item.version, render: (item) => `v${item.version}` },
    { key: "components", header: "Campos", sortable: true, align: "right", tabular: true, width: 90, sortValue: (item) => item.components.length, render: (item) => item.components.length },
  ];

  // CA-I: na janela estreita, a coluna que também está no detalhe sai da linha.
  const tight = useNarrowScreen("(max-width: 800px)");
  const dense = useDenseList<ChecklistAvailableItem>({ items, columns, filter: denseFilter, defaultSort: { key: "name", dir: "asc" } });
  const scoped = items;

  if (!context) {
    return <StatePanel tone="error" title="Contexto operacional indisponível" detail="Selecione uma organização e uma filial antes de executar checklists." />;
  }

  const noData = !data;
  const countOf = (type: TenantChecklistType) => scoped.filter((item) => item.type === type).length;
  const toggleType = (type: TenantChecklistType | null) => {
    setFocusId(null);
    setTypeFilter((current) => (current === type ? null : type));
    setExpandedId(null);
  };

  const header = (
    <>
      <PageHeader kicker="Operação" title="Checklists" subtitle="As vistorias da equipe de campo, do início à assinatura." />
      {tabs}
    </>
  );

  if (refused) {
    return (
      <div className="page-stack">
        {header}
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso aos checklists operacionais. Peça ao administrador da organização." />
      </div>
    );
  }

  return (
    <div className="page-stack">
      {header}
      {failed && data ? <StaleDataBanner lastUpdatedAt={data.at} onRetry={() => void load()} /> : null}

      <div className="pat-kpi-row pat-kpi-row--5" aria-busy={loading || undefined}>
        <KpiStatCard
          icon={ClipboardList}
          iconBg="var(--surface-panel-muted)"
          iconColor="var(--color-status-info)"
          value={noData ? "—" : scoped.length.toLocaleString("pt-BR")}
          label="Publicados"
          hint={noData ? "sem dado agora" : "todos os tipos"}
          pressed={!typeFilter}
          onClick={() => toggleType(null)}
        />
        {TYPE_CARDS.map((card) => (
          <KpiStatCard
            key={card.type}
            icon={card.icon}
            iconBg="var(--surface-panel-muted)"
            iconColor="var(--color-status-info)"
            value={noData ? "—" : countOf(card.type).toLocaleString("pt-BR")}
            label={typeLabel[card.type]}
            hint={noData ? "sem dado agora" : "deste tipo"}
            pressed={typeFilter === card.type}
            border={typeFilter === card.type ? "var(--color-status-info)" : undefined}
            onClick={() => toggleType(card.type)}
          />
        ))}
      </div>

      {scoped.length > 0 ? (
        <Card title="Checklists por tipo">
          <ProportionBars
            ariaLabel="Checklists por tipo"
            pressedKey={typeFilter ? typeLabel[typeFilter] : null}
            onSelect={(key) => toggleType(TYPE_CARDS.find((card) => typeLabel[card.type] === key)!.type)}
            items={TYPE_CARDS.filter((card) => countOf(card.type) > 0).map((card) => ({
              key: typeLabel[card.type],
              label: typeLabel[card.type],
              value: countOf(card.type),
              displayValue: countOf(card.type).toLocaleString("pt-BR"),
              color: "var(--color-status-info)",
            }))}
          />
        </Card>
      ) : null}

      <FilterChip label={focusId ? (items.find((item) => item.id === focusId)?.name ?? null) : typeFilter ? typeLabel[typeFilter] : null} onClear={() => toggleType(null)} />

      <Card title="Checklists publicados">
        {loading && !data ? <Skeleton lines={4} /> : null}
        {!loading && failed && !data ? (
          <StatePanel
            tone="error"
            embedded
            title="Falha ao carregar checklists"
            detail="Não foi possível carregar checklists disponíveis."
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void load()} />}
          />
        ) : null}
        {data && dense.total === 0 ? (
          <StatePanel
            tone="empty"
            embedded
            title={items.length === 0 ? "Nenhum checklist publicado" : "Nenhum checklist neste filtro"}
            detail={items.length === 0 ? "Publique um checklist na aba Montagem para poder iniciar a vistoria." : "Limpe o filtro de tipo para ver todos."}
          />
        ) : null}
        {dense.total > 0 ? (
          <>
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(item) => item.id}
              columns={tight ? columns.filter((column) => column.key !== "type") : columns}
              sort={dense.sort}
              onSort={dense.toggleSort}
              cellTitle={(item, key) => (key === "name" ? item.name : undefined)}
              onRowClick={(item) => setExpandedId((current) => (current === item.id ? null : item.id))}
              expandedKey={expandedId}
              renderDetail={(item) => (
                <div className="pat-ab-detail-content">
                  <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
                    <div className="pat-ab-detail-col">
                      <DetailProp label="Tipo">{typeLabel[item.type]}</DetailProp>
                      <DetailProp label="Situação">
                        <StatusPill sm label={checklistStatusLabel[item.status] ?? "Publicado"} bg="var(--ps-ok-fundo)" fg="var(--ps-ok)" />
                      </DetailProp>
                    </div>
                    <div className="pat-ab-detail-col">
                      <DetailProp label="Versão">{`v${item.version}`}</DetailProp>
                      <DetailProp label="Campos">{item.components.length}</DetailProp>
                    </div>
                  </div>
                  <DetailProp label="Descrição">{item.description ?? "Checklist operacional publicado para execução."}</DetailProp>
                  <DetailProp label="O que se preenche">
                    {item.components.map((component) => resolveChecklistComponentTypeLabel(component.type, component.label)).join(" · ") || "—"}
                  </DetailProp>
                  {canStartRun ? (
                    <div className="pat-ab-detail-actions">
                      <Button type="button" size="sm" onClick={() => navigate(`/operations/checklists/${item.id}/run`)}>
                        <Play size={14} aria-hidden /> Iniciar execução
                      </Button>
                    </div>
                  ) : null}
                </div>
              )}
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
  );
}

export function buildChecklistContext(
  token: string | undefined,
  activeContext: ReturnType<typeof useTenantContext>["activeContext"],
): ChecklistApiContext | null {
  if (!activeContext) return null;

  return {
    token,
    tenantId: activeContext.tenantId,
    branchId: activeContext.branchId,
    role: activeContext.role,
    permissions: activeContext.permissions,
  };
}
