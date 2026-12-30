import { Ban, Building2, Pencil, Plus, RefreshCw, RotateCcw, UserMinus } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ProportionBars } from "../../../../components/charts/ProportionBars";

import { usePaletteSource } from "../../../../components/command-palette/sources";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, sortItems, useDenseList } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { ApiError } from "../../../../services/api/client";
import { useKeptList } from "../../../../hooks/useKeptList";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { TeamFormModal } from "../components/TeamFormModal";
import {
  filterTeams,
  filterUsersWithoutTeam,
  formatTeamDate,
  formatTeamMemberCount,
  getTeamOperationalStatusLabel,
  getTeamStatusLabel,
  getTeamTypeLabel,
  getTeamStatusTone,
  isAdministrativeTeam, teamLeaderOutsideScopeLabel, teamMissingFields } from "../teams.adapter";
import { getTeam, listTenantUsers, updateTeam } from "../teams.service";
import type { Team, TeamsFilters, TeamsStatusFilter, TenantUser } from "../teams.types";
import { useTeams } from "../useTeams";

// Lista de "Equipes" (cadastro) — ligada ao endpoint real /api/v1/teams.
// Carrega a janela de trabalho (limit) uma vez; busca/ordenação/paginação são client-side.
const STABLE_FILTERS: TeamsFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

const STATUS_TABS: readonly { value: TeamsStatusFilter; label: string }[] = [
  { value: "all", label: "Todas" },
  { value: "active", label: "Ativas" },
  { value: "inactive", label: "Inativas" },
];

const filterRowStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", flexWrap: "wrap" };
const sectionTitleStyle: CSSProperties = { marginBottom: 6 };
const memberTextStyle: CSSProperties = { margin: 0, fontSize: "var(--text-sm)" };
const memberListStyle: CSSProperties = { ...memberTextStyle, paddingLeft: "var(--space-16)" };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };

function withoutMembership(team: Team): Team {
  return { ...team, members: [], memberCount: null, leaderUserId: null, leaderOutsideScope: false };
}

// Trocar de organização (ou de filial) sem recarregar remonta a página inteira: lista, filtro, detalhe aberto e formulário
// da organização anterior não aparecem na nova nem podem ser salvos nela.
export function EquipesPage() {
  const { activeContext } = useTenantContext();
  return <EquipesContent key={`${activeContext?.tenantId ?? ""}:${activeContext?.branchId ?? ""}`} />;
}

function EquipesContent() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const { items: fetched, pagination, source, refused, loading, refresh } = useTeams(STABLE_FILTERS);
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });
  // A última leitura boa fica disponível durante uma falha de conexão. A recusa limpa a lista.
  const scope = `${activeContext?.tenantId ?? ""}:${activeContext?.branchId ?? ""}`;
  const { rows: items, total, kept, unavailable } = useKeptList({ items: fetched, total: pagination.total, failed: source === "fallback" && !refused, scope });

  const [editing, setEditing] = useState<Team | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const sending = useRef(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [users, setUsers] = useState<TenantUser[]>([]);
  const [showUsersWithoutTeam, setShowUsersWithoutTeam] = useState(false);
  const [showDepartments, setShowDepartments] = useState(false);
  const [typeFilter, setTypeFilter] = useState<string | null>(null);
  const [expandedTeamId, setExpandedTeamId] = useState<string | null>(null);
  const [teamDetails, setTeamDetails] = useState<Record<string, Team>>({});
  const [refusedDetails, setRefusedDetails] = useState<ReadonlySet<string>>(new Set());
  const [detailLoadingId, setDetailLoadingId] = useState<string | null>(null);
  const [detailErrorId, setDetailErrorId] = useState<string | null>(null);
  // Só a leitura mais nova do detalhe vale: uma resposta atrasada nunca cobre a que veio depois.
  const detailRequest = useRef(0);
  const [openingId, setOpeningId] = useState<string | null>(null);

  const canRead = can("teams:read") && !refused;
  const canCreate = can("teams:create");
  const canUpdate = can("teams:update");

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

  // Carrega os usuários da organização uma vez para resolver líder e popular os seletores.
  useEffect(() => {
    if (!activeContext || refused) return;
    let active = true;
    void listTenantUsers(context).then((loaded) => {
      if (active) setUsers(loaded);
    });
    return () => {
      active = false;
    };
  }, [activeContext, context, refused]);

  const usersById = useMemo(() => new Map(users.map((user) => [user.id, user.name])), [users]);
  const usersWithoutTeam = useMemo(() => filterUsersWithoutTeam(users), [users]);
  // Departamento = equipe administrativa. Contagem sobre a janela carregada (nada fabricado, D-007).
  const departments = useMemo(() => items.filter(isAdministrativeTeam), [items]);
  const listed = showDepartments ? departments : items;
  // Sem dado (erro ou primeira carga) o cartão mostra "—", nunca um zero fingido.
  const noData = unavailable || (loading && items.length === 0);
  const windowPartial = total > items.length;
  const windowNote = windowPartial ? `nos primeiros ${items.length} de ${total}` : null;
  const byType = useMemo(() => {
    const counts = new Map<string, number>();
    for (const team of listed) counts.set(team.type, (counts.get(team.type) ?? 0) + 1);
    return [...counts].map(([type, value]) => ({ type, label: getTeamTypeLabel(type as Team["type"]), value })).sort((a, b) => b.value - a.value);
  }, [listed]);
  const shownTeams = useMemo(() => (typeFilter ? listed.filter((team) => team.type === typeFilter) : listed), [listed, typeFilter]);

  // A recusa limpa a listagem e os detalhes; o formulário aberto conserva o texto digitado.
  useEffect(() => {
    if (!refused) return;
    detailRequest.current += 1;
    setExpandedTeamId(null);
    setTeamDetails({});
    setEditing((team) => team ? withoutMembership(team) : null);
    setUsers([]);
    setActionError(null);
  }, [refused]);

  const forgetTeamMembers = useCallback((teamId: string) => {
    detailRequest.current += 1;
    setDetailLoadingId(null);
    setRefusedDetails((previous) => new Set(previous).add(teamId));
    setTeamDetails((previous) => {
      const next = { ...previous };
      delete next[teamId];
      return next;
    });
    setEditing((team) => team?.id === teamId ? withoutMembership(team) : team);
  }, []);

  function openCreate() {
    setEditing(null);
    setModalOpen(true);
  }

  // A edição parte do cadastro lido agora, nunca do que ficou guardado na página; sem essa leitura, não abre.
  async function openEdit(team: Team) {
    setOpeningId(team.id);
    setActionError(null);
    const fresh = await loadTeamDetail(team.id);
    setOpeningId(null);
    if (fresh === "superseded") return;
    if (!fresh) {
      setActionError(`Não foi possível abrir a edição de ${team.name}. Verifique a conexão e tente de novo.`);
      return;
    }
    setEditing(fresh);
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditing(null);
  }

  async function toggleActive(team: Team) {
    if (sending.current) return;
    if (team.isActive && !window.confirm(`Desativar ${team.name}?`)) return;
    sending.current = true;
    setBusyId(team.id);
    setActionError(null);
    try {
      await updateTeam(context, team.id, { isActive: !team.isActive });
      await refresh();
    } catch {
      setActionError(`Não foi possível ${team.isActive ? "desativar" : "reativar"} a equipe ${team.name}. Tente novamente.`);
    } finally {
      sending.current = false;
      setBusyId(null);
    }
  }

  function resolveLeader(team: Team): string {
    if (refusedDetails.has(team.id)) return "—";
    if (!team.leaderUserId) return teamLeaderOutsideScopeLabel(team) ?? "—";
    // Distingue "sem líder" de "líder não resolvido" (ex.: lista de usuários indisponível).
    return usersById.get(team.leaderUserId) ?? "Líder indisponível";
  }

  async function toggleTeamDetail(team: Team) {
    if (expandedTeamId === team.id) {
      setExpandedTeamId(null);
      return;
    }
    setExpandedTeamId(team.id);
    // A lista não traz observações nem integrantes: só o detalhe do servidor os tem, e ele é relido a cada abertura.
    await loadTeamDetail(team.id);
  }

  async function loadTeamDetail(teamId: string): Promise<Team | null | "superseded"> {
    const request = ++detailRequest.current;
    const current = () => detailRequest.current === request;
    setDetailLoadingId(teamId);
    setDetailErrorId(null);
    try {
      const detail = await getTeam(context, teamId);
      if (!current()) return "superseded";
      if (detail) {
        setTeamDetails((details) => ({ ...details, [teamId]: detail }));
        setRefusedDetails((previous) => {
          if (!previous.has(teamId)) return previous;
          const next = new Set(previous);
          next.delete(teamId);
          return next;
        });
      } else setDetailErrorId(teamId);
      return detail;
    } catch (error) {
      if (!current()) return "superseded";
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) forgetTeamMembers(teamId);
      setDetailErrorId(teamId);
      return null;
    } finally {
      if (current()) setDetailLoadingId(null);
    }
  }

  // Cadastro ou integrantes mudaram: o detalhe guardado envelheceu.
  function reloadAfterChange() {
    setTeamDetails({});
    if (expandedTeamId) void loadTeamDetail(expandedTeamId);
    void refresh();
  }

  function withDetail(team: Team): Team {
    if (refusedDetails.has(team.id)) return withoutMembership(team);
    const detail = teamDetails[team.id];
    const members = (detail?.members ?? team.members).map((member) => ({ ...member, userName: member.userName ?? usersById.get(member.userId) ?? null }));
    return { ...team, notes: detail?.notes ?? team.notes, members };
  }

  function toggleType(type: string) {
    setTypeFilter((current) => (current === type ? null : type));
    setExpandedTeamId(null);
    dense.setPage(1);
  }

  function toggleDepartments() {
    setShowDepartments((value) => !value);
    setTypeFilter(null);
    setExpandedTeamId(null);
    dense.setPage(1);
  }

  const columns: DenseColumn<Team>[] = [
    { key: "name", header: "Nome", width: "24%", sortable: true, sortValue: (team) => team.name, render: (team) => {
      const missing = teamMissingFields(team);
      return (
        <>
          <strong>{team.name}</strong>
          {missing.length > 0 ? (
            <span title={`Falta: ${missing.join(", ")}`} style={{ marginLeft: "var(--space-8)" }}>
              <Chip tone="warning">Falta completar</Chip>
            </span>
          ) : null}
        </>
      );
    } },
    {
      key: "type",
      header: "Tipo",
      width: "26%",
      sortable: true,
      sortValue: (team) => getTeamTypeLabel(team.type),
      render: (team) => <Chip>{getTeamTypeLabel(team.type)}</Chip>,
    },
    { key: "leader", header: "Líder", width: "16%", sortable: true, sortValue: (team) => resolveLeader(team), render: (team) => resolveLeader(team) },
    {
      key: "members",
      header: "Membros",
      width: "17%",
      sortable: true,
      align: "right",
      tabular: true,
      sortValue: (team) => refusedDetails.has(team.id) ? "—" : formatTeamMemberCount(team),
      render: (team) => refusedDetails.has(team.id) ? "—" : formatTeamMemberCount(team),
    },
    {
      key: "status",
      header: "Situação",
      width: "17%",
      sortable: true,
      sortValue: (team) => getTeamStatusLabel(team.isActive),
      render: (team) => <Chip tone={getTeamStatusTone(team.isActive)}>{isAdministrativeTeam(team) ? (team.isActive ? "Ativo" : "Inativo") : getTeamStatusLabel(team.isActive)}</Chip>,
    },
  ];

  const dense = useDenseList<Team>({
    items: shownTeams,
    columns,
    filter: (teams, base) => filterTeams(teams, { search: base.search, isActive: base.isActive }),
    defaultSort: { key: "name", dir: "asc" },
  });

  const paletteSource = (search: string) =>
    sortItems(filterTeams(shownTeams, { search, isActive: dense.status }), columns, dense.sort)
      .slice(0, dense.pageSize)
      .map((item) => ({
        id: item.id,
        label: item.name,
        open: () => {
          dense.setSearch(search);
          setExpandedTeamId(item.id);
          void loadTeamDetail(item.id);
        },
      }));
  usePaletteSource(canRead ? paletteSource : null);

  // Ações no detalhe, nunca na linha (D-PADRAO-BLOCOS-CLICAVEIS).
  function renderActions(team: Team): ReactNode {
    if (!canUpdate) return null;
    return (
      <div className="pat-ab-detail-actions">
        <button type="button" className="pat-btn pat-btn--sm" aria-label={`Editar ${team.name}`} disabled={openingId === team.id} onClick={() => void openEdit(team)}>
          <Pencil size={14} aria-hidden="true" /> {isAdministrativeTeam(team) ? "Editar departamento" : "Editar equipe"}
        </button>
        <button
          type="button"
          className="pat-btn pat-btn--sm"
          disabled={busyId === team.id}
          aria-label={team.isActive ? `Desativar ${team.name}` : `Reativar ${team.name}`}
          onClick={() => void toggleActive(team)}
        >
          {team.isActive ? <Ban size={14} aria-hidden="true" /> : <RotateCcw size={14} aria-hidden="true" />}
          {team.isActive ? "Desativar" : "Reativar"}
        </button>
      </div>
    );
  }

  const header = (
    <PageHeader
      kicker="Cadastros"
      title="Equipes"
      subtitle="Equipes de campo e departamentos da organização, com líder, integrantes e situação."
      actions={
        canRead && canCreate ? (
          <button type="button" className="pat-btn pat-btn--primary" onClick={openCreate}>
            <Plus size={15} aria-hidden /> Nova equipe
          </button>
        ) : undefined
      }
    />
  );

  return (
    <section className="page-stack work-orders-page">
      {header}

      {!canRead ? <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso às equipes. Peça ao administrador da organização." /> : null}
      {canRead ? <>
      {kept ? <StaleDataBanner lastUpdatedAt={kept.at} onRetry={() => void refresh()} /> : null}

      <div className="pat-kpi-row pat-kpi-row--4" aria-live="polite">
        <KpiStatCard
          icon={Building2}
          iconColor="var(--color-status-info)"
          iconBg="var(--surface-panel-muted)"
          value={noData ? "—" : departments.length}
          label="Departamentos"
          hint={noData ? "sem dado agora" : windowPartial ? `nos primeiros ${items.length}` : "equipes administrativas"}
          ariaLabel={`Departamentos: ${noData ? "total indisponível" : departments.length} — filtrar a lista`}
          onClick={toggleDepartments}
          pressed={showDepartments}
        />
        <KpiStatCard
          icon={UserMinus}
          iconColor="var(--ps-aviso)"
          iconBg="var(--ps-aviso-fundo)"
          value={users.length === 0 ? "—" : usersWithoutTeam.length}
          label="Usuários sem equipe"
          hint="sem equipe e sem departamento"
          ariaLabel="Usuários sem equipe"
          onClick={() => setShowUsersWithoutTeam((value) => !value)}
          pressed={showUsersWithoutTeam}
        />
      </div>

      {byType.length > 0 ? (
        <Card title={showDepartments ? "Departamentos por tipo" : "Equipes por tipo"} action={windowNote ? <span style={countStyle}>{windowNote}</span> : undefined}>
          <ProportionBars
            ariaLabel="Equipes por tipo"
            pressedKey={typeFilter}
            onSelect={toggleType}
            items={byType.map((entry) => ({ key: entry.type, label: entry.label, value: entry.value, displayValue: String(entry.value), color: "var(--color-status-info)" }))}
          />
        </Card>
      ) : null}

      {actionError ? (
        <Alert title="Ação não concluída" tone="danger">
          {actionError}
        </Alert>
      ) : null}

      <div style={filterRowStyle}>
        {STATUS_TABS.map((tab) => (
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

      <FilterChip label={dense.search ? `Busca: ${dense.search}` : null} onClear={() => { dense.setSearch(""); setExpandedTeamId(null); }} />
      <FilterChip label={showDepartments ? "departamentos" : null} onClear={toggleDepartments} />
      <FilterChip label={showUsersWithoutTeam ? "usuários sem equipe" : null} onClear={() => setShowUsersWithoutTeam(false)} />
      <FilterChip label={typeFilter ? `tipo ${getTeamTypeLabel(typeFilter as Team["type"])}` : null} onClear={() => toggleType(typeFilter!)} />

      {showUsersWithoutTeam ? (
        <Card title="Usuários sem equipe">
          {usersWithoutTeam.length === 0 ? (
            <StatePanel embedded tone="empty" title="Todos os usuários estão vinculados" detail="Não há usuários sem equipe nesta organização." />
          ) : (
            <div className="ui-table-wrap">
              <table className="ui-table dense-table">
                <thead><tr><th scope="col">Usuário</th><th scope="col">Situação</th></tr></thead>
                <tbody>
                  {usersWithoutTeam.map((user) => (
                    <tr key={user.id}><td><strong>{user.name}</strong></td><td>{user.active ? "Ativo" : "Inativo"}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : null}

      <Card
        title={showDepartments ? "Departamentos" : "Equipes cadastradas"}
        action={
          <span style={countStyle}>
            {noData ? "—" : `${dense.total} registro(s)`}
            {windowNote ? ` · ${windowNote}` : ""}
          </span>
        }
      >
        {loading && items.length === 0 ? <Skeleton lines={5} /> : null}

        {!loading && unavailable ? (
          <StatePanel
            embedded
            tone="error"
            title="Não foi possível carregar as equipes"
            detail="Verifique a conexão e tente de novo."
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
          />
        ) : null}

        {!loading && !unavailable && dense.total === 0 ? (
          <StatePanel
            embedded
            tone="empty"
            title={showDepartments ? "Nenhum departamento cadastrado" : "Nenhuma equipe cadastrada"}
            detail={
              dense.hasActiveFilters
                ? `Ajuste a busca ou o filtro de situação para encontrar ${showDepartments ? "departamentos" : "equipes"}.`
                : showDepartments
                  ? "Use “Nova equipe” e escolha o tipo Departamento."
                  : "Cadastre a primeira equipe para começar a operar."
            }
          />
        ) : null}

        {!unavailable && dense.total > 0 ? (
          <>
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(team) => team.id}
              columns={columns}
              sort={dense.sort}
              onSort={dense.toggleSort}
              expandedKey={expandedTeamId}
              onRowClick={(team) => void toggleTeamDetail(team)}
              renderDetail={(team) => {
                const complete = withDetail(team);
                return (
                  <TeamRowDetail
                    team={complete}
                    leaderName={resolveLeader(team)}
                    detailState={detailLoadingId === team.id ? "loading" : detailErrorId === team.id || refusedDetails.has(team.id) ? "error" : "loaded"}
                    onRetry={() => void loadTeamDetail(team.id)}
                    actions={renderActions(complete)}
                  />
                );
              }}
              cellTitle={(team, key) => (key === "name" ? team.name : key === "leader" ? resolveLeader(team) : undefined)}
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

      </> : null}
      {modalOpen ? (
        <TeamFormModal
          key={editing?.id ?? "new"}
          team={editing}
          context={context}
          users={users}
          allowTypeChoice
          accessRefused={refused || (editing !== null && refusedDetails.has(editing.id))}
          onMemberReadRefused={forgetTeamMembers}
          onClose={closeModal}
          onSaved={() => {
            closeModal();
            reloadAfterChange();
          }}
          onMembersChanged={reloadAfterChange}
        />
      ) : null}
    </section>
  );
}

export default EquipesPage;

export function TeamRowDetail({
  team,
  leaderName,
  detailState = "loaded",
  onRetry,
  actions,
}: {
  readonly team: Team;
  readonly leaderName: string;
  readonly detailState?: "loading" | "error" | "loaded";
  readonly onRetry?: () => void;
  readonly actions?: ReactNode;
}) {
  return (
    <div className="pat-ab-detail-content" data-detalhe-de={team.id}>
      <div className="pat-ab-detail-grid">
        <div className="pat-ab-detail-col">
          <div className="pat-ab-detail-label" style={sectionTitleStyle}>{isAdministrativeTeam(team) ? "Dados do departamento" : "Dados da equipe"}</div>
          <DetailProp label="Nome"><strong>{team.name}</strong></DetailProp>
          <DetailProp label="Tipo">{getTeamTypeLabel(team.type)}</DetailProp>
          <DetailProp label="Líder">{leaderName}</DetailProp>
          <DetailProp label="Status">{getTeamOperationalStatusLabel(team.status)}</DetailProp>
          <DetailProp label="Observações">{detailState === "loading" ? "Carregando…" : detailState === "error" ? "Não carregadas" : team.notes || "—"}</DetailProp>
          <DetailProp label={isAdministrativeTeam(team) ? "Criado em" : "Criada em"}>{formatTeamDate(team.createdAt)}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <div className="pat-ab-detail-label" style={sectionTitleStyle}>Membros</div>
          {detailState === "loading" ? (
            <p style={memberTextStyle}>Carregando integrantes…</p>
          ) : detailState === "error" ? (
            <p role="alert" style={memberTextStyle}>
              Não foi possível carregar os integrantes e as observações.{" "}
              <button type="button" className="pat-btn pat-btn--sm" onClick={onRetry}>Tentar novamente</button>
            </p>
          ) : team.members.length === 0 ? (
            <p style={memberTextStyle}>Nenhum integrante vinculado.</p>
          ) : (
            <ul style={memberListStyle}>
              {team.members.map((member) => (
                <li key={member.id}>{member.userName ?? "Usuário"}{member.roleInTeam ? ` — ${member.roleInTeam}` : ""}</li>
              ))}
            </ul>
          )}
        </div>
      </div>
      {actions}
    </div>
  );
}
