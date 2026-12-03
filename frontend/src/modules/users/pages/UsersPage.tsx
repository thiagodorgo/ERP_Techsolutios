import { AlertTriangle, Ban, CheckCircle2, ChevronDown, Pencil, Plus, RotateCcw, ScrollText, Search, ShieldCheck, UserCheck, Users, UserX } from "lucide-react";
import { Fragment, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { DENSE_LIST_FETCH_LIMIT } from "../../../components/dense-list";
import { InitialsAvatar, KpiStatCard, PageHeader, StatusPill, TablePager } from "../../../components/patterns";
import { Button, Modal } from "../../../components/ui";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { useScreenAppearance } from "../../appearance/useScreenAppearance";
import { AccessGrantDialog } from "../components/AccessGrantDialog";
import { TemporaryPasswordDialog } from "../components/TemporaryPasswordDialog";
import { UserFormModal } from "../components/UserFormModal";
import { filterUsers, formatUserDate, getUserStatusLabel, interpretUserSubmitError, roleLabel } from "../users.adapter";
import { buildUsersAppearanceModel } from "../users.appearance";
import { updateUser } from "../users.service";
import type { User, UsersFilters, UsersStatusFilter, UserStatus } from "../users.types";
import { useUsers } from "../useUsers";

// "Usuários" — PR-C TELAS PADRONIZADAS. Reproduz o bloco `sc_users` do protótipo
// "ERP Web - Telas Padronizadas.dc.html" com os DADOS REAIS de /api/v1/users (useUsers + adapter).
// Nenhum número é fabricado (D-007). Degradações honestas documentadas inline:
//  · "ÚLTIMO ACESSO" do design não existe no contrato (o DTO só traz createdAt) → a coluna é
//    "CRIADO EM" (data real + relativo derivado). Pendência: last_login no DTO (P-USERS-LAST-ACCESS).
//  · "Convites pendentes" do design: o enum REAL é active|inactive (invited é só tolerância
//    defensiva) → o 3º KPI é "Inativos" (derivável); convites reais aparecem no hint se surgirem.
//  · "Ativos: acessaram nos últimos 30 dias" do design não é derivável → critério real é a
//    SITUAÇÃO ativa, com hint honesto.
//  · Os 3 primeiros KPIs são também o filtro REAL de situação (capacidade das antigas tabs
//    Todos/Ativos/Inativos preservada); o seletor de perfil filtra pelos papéis reais da janela.

const STABLE_FILTERS: UsersFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

// Tons do design (sc_users, mapa US): pill de situação com dot.
const STATUS_TONE: Record<UserStatus, { bg: string; fg: string; dot: string }> = {
  active: { bg: "#DCFCE7", fg: "#15803D", dot: "#22C55E" },
  invited: { bg: "#FEF3C7", fg: "#B45309", dot: "#F59E0B" },
  inactive: { bg: "#F1F5F9", fg: "#64748B", dot: "#94A3B8" },
};

// Papéis com acesso total (selo roxo do design) — chaves administrativas reais (RBAC_MATRIX).
const ADMIN_ROLES = new Set(["tenant_admin", "super_admin", "platform_admin"]);

const DAY_MS = 86_400_000;

/** Relativo REAL derivado de createdAt ("hoje", "há 3 dias", "há 2 meses") — nunca fabricado. */
function relativeSince(iso: string, now: Date): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const days = Math.floor((now.getTime() - date.getTime()) / DAY_MS);
  if (days < 0) return null;
  if (days === 0) return "hoje";
  if (days === 1) return "há 1 dia";
  if (days < 30) return `há ${days} dias`;
  const months = Math.floor(days / 30);
  if (months < 12) return months === 1 ? "há 1 mês" : `há ${months} meses`;
  const years = Math.floor(days / 365);
  return years <= 1 ? "há 1 ano" : `há ${years} anos`;
}

function isAdminUser(user: User): boolean {
  return user.roles.some((role) => ADMIN_ROLES.has(role.trim().toLowerCase()));
}

export function UsersPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const { items, pagination, loading, error, refresh } = useUsers(STABLE_FILTERS);
  const { appearance } = useScreenAppearance("usuarios");
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });

  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<UsersStatusFilter>("all");
  const [roleFilter, setRoleFilter] = useState("all");
  const [adminOnly, setAdminOnly] = useState(false);
  const [reviewOnly, setReviewOnly] = useState(false);
  const [invitedOnly, setInvitedOnly] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(20);

  const [editing, setEditing] = useState<User | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [pendingToggle, setPendingToggle] = useState<User | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // B-APP-ORG-2S (S3) — a provisória da criação vive SÓ aqui, até o diálogo fechar (plano 1.8.3 §2.3).
  const [revealed, setRevealed] = useState<{ readonly userName: string; readonly temporaryPassword: string } | null>(null);
  // B-APP-ORG-2S (S3) — "Dar acesso a este login neste pátio", aberto pela recusa `email_in_group` da criação.
  const [grantDraft, setGrantDraft] = useState<{ readonly email: string; readonly name: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const canManage = can("users.manage");
  // Trilha de auditoria visível para quem enxerga auditoria (auditor/tenant_admin/manager/support).
  const canSeeAudit = can("audit.read") || can("audit:read");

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
    setNotice(null);
    setEditing(null);
    setModalOpen(true);
  }

  function openEdit(user: User) {
    setEditing(user);
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditing(null);
  }

  // Ativação/desativação lógica (PATCH status) com confirmação (capacidade preservada da tela antiga).
  async function confirmToggle() {
    const target = pendingToggle;
    if (!target) return;
    setBusyId(target.id);
    setActionError(null);
    try {
      await updateUser(context, target.id, { status: target.status === "active" ? "inactive" : "active" });
      setPendingToggle(null);
      await refresh();
    } catch (submitError) {
      const feedback = interpretUserSubmitError(submitError, "update");
      setActionError(feedback.message);
    } finally {
      setBusyId(null);
    }
  }

  // KPIs 100% derivados da janela REAL carregada (D-007 — nada fabricado).
  const stats = useMemo(() => {
    let ativos = 0;
    let inativos = 0;
    let convidados = 0;
    let admins = 0;
    let novosNoMes = 0;
    const cutoff = Date.now() - 30 * DAY_MS;
    for (const user of items) {
      if (user.status === "active") ativos += 1;
      else if (user.status === "invited") convidados += 1;
      else inativos += 1;
      if (isAdminUser(user)) admins += 1;
      const created = new Date(user.createdAt).getTime();
      if (Number.isFinite(created) && created >= cutoff) novosNoMes += 1;
    }
    return { total: items.length, ativos, inativos, convidados, admins, novosNoMes };
  }, [items]);

  // Opções REAIS do seletor de perfil: só papéis presentes na janela carregada (nunca inventadas).
  const roleOptions = useMemo(() => {
    const keys = new Set<string>();
    for (const user of items) for (const role of user.roles) keys.add(role);
    return [...keys]
      .map((value) => ({ value, label: roleLabel(value) }))
      .sort((a, b) => a.label.localeCompare(b.label, "pt-BR"));
  }, [items]);

  const now = new Date();
  const appearanceModel = useMemo(() => buildUsersAppearanceModel(items, now), [items]);
  const filtered = useMemo(() => {
    const base = filterUsers(items, { search, isActive: status });
    const byRole = roleFilter === "all" ? base : base.filter((user) => user.roles.includes(roleFilter));
    const byAdmin = adminOnly ? byRole.filter(isAdminUser) : byRole;
    const byReview = reviewOnly ? byAdmin.filter((user) => user.status === "inactive" || user.roles.length === 0) : byAdmin;
    return invitedOnly ? byReview.filter((user) => user.status === "invited") : byReview;
  }, [adminOnly, invitedOnly, items, reviewOnly, search, status, roleFilter]);

  // Paginação client-side (TablePager padronizado); página "clampada" quando o filtro encolhe.
  const total = filtered.length;
  const maxPage = Math.max(0, Math.ceil(total / pageSize) - 1);
  const effectivePage = Math.min(page, maxPage);
  const start = effectivePage * pageSize;
  const end = Math.min(start + pageSize, total);
  const pageItems = filtered.slice(start, end);

  // Janela parcial (o hook carrega os primeiros N do servidor) — declarada no pager e no hint do KPI.
  const windowPartial = pagination.total > items.length;

  const hasFilters = Boolean(search.trim()) || status !== "all" || roleFilter !== "all" || adminOnly || reviewOnly || invitedOnly;
  const kpiSkeleton = loading && items.length === 0;

  // Os 3 primeiros KPIs filtram por situação (toggle) — capacidade das antigas tabs preservada.
  const toggleStatus = (value: UsersStatusFilter) => {
    setAdminOnly(false);
    setReviewOnly(false);
    setInvitedOnly(false);
    setStatus((current) => (current === value ? "all" : value));
    setPage(0);
  };

  return (
    <div className={`users-appearance users-appearance--${appearance.toLowerCase()}`} data-aparencia={appearance} style={{ color: "#0F172A" }}>
      <PageHeader
        kicker="ADMINISTRAÇÃO"
        title="Usuários"
        subtitle="Quem acessa a organização, com qual perfil e desde quando — com trilha de auditoria."
        actions={
          <>
            <div className="pat-header-search">
              <Search size={15} aria-hidden="true" style={{ flexShrink: 0 }} />
              <input
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setPage(0);
                }}
                placeholder="Buscar por nome ou e-mail…"
                aria-label="Buscar por nome ou e-mail"
              />
            </div>
            <select
              className="pat-select"
              value={roleFilter}
              onChange={(event) => {
                setAdminOnly(false);
                setReviewOnly(false);
                setInvitedOnly(false);
                setRoleFilter(event.target.value);
                setPage(0);
              }}
              aria-label="Filtrar por perfil de acesso"
            >
              <option value="all">Todos os perfis</option>
              {roleOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            {canManage ? (
              <button type="button" className="pat-btn pat-btn--primary" onClick={openCreate}>
                <Plus size={15} aria-hidden="true" />
                Novo usuário
              </button>
            ) : null}
          </>
        }
      />

      {/* Opção A — composição fiel da referência aprovada, com BI derivado da janela real. */}
      {appearance === "A" ? <div className="users-kpi-grid" aria-live="polite">
        {kpiSkeleton ? (
          Array.from({ length: 4 }).map((_, index) => (
            <div key={index} className="pat-kpi" aria-hidden="true">
              <div className="pat-skel" style={{ width: 30, height: 30, borderRadius: 9 }} />
              <div className="pat-skel" style={{ width: 54, height: 24, marginTop: 12 }} />
              <div className="pat-skel" style={{ width: "70%", height: 12, marginTop: 8 }} />
            </div>
          ))
        ) : (
          <>
            <KpiStatCard
              icon={Users}
              iconColor="#2563EB"
              iconBg="#EFF6FF"
              value={stats.total}
              label="Usuários com acesso"
              hint={
                windowPartial
                  ? `primeiros ${items.length} de ${pagination.total} carregados`
                  : `na organização ${activeContext?.tenantName ?? "ativa"}`
              }
              tag={stats.novosNoMes > 0 ? { label: `+${stats.novosNoMes} no mês`, bg: "#DCFCE7", fg: "#15803D" } : undefined}
              onClick={() => toggleStatus("all")}
              ariaLabel="Mostrar todos os usuários"
            />
            <KpiStatCard
              icon={UserCheck}
              iconColor="#15803D"
              iconBg="#F0FDF4"
              value={stats.ativos}
              label="Ativos"
              hint="com situação ativa na organização"
              tag={stats.total > 0 ? { label: `${Math.round((stats.ativos / stats.total) * 100)}% do total`, bg: "#DCFCE7", fg: "#15803D" } : undefined}
              border={status === "active" ? "#93C5FD" : undefined}
              onClick={() => toggleStatus("active")}
              ariaLabel={status === "active" ? "Remover o filtro de usuários ativos" : "Mostrar somente usuários ativos"}
            />
            {/* 3º slot do design ("Convites pendentes") → "Inativos": o enum real é active|inactive.
                Convites reais (se o backend passar a emitir) aparecem no hint — nunca fabricados. */}
            <KpiStatCard
              icon={UserX}
              iconColor="#B45309"
              iconBg="#FFFBEB"
              value={stats.inativos}
              label="Inativos"
              hint={stats.convidados > 0 ? `${stats.convidados} convite(s) aguardando primeiro acesso` : "sem acesso até serem reativados"}
              tag={stats.inativos > 0 ? { label: "revisar", bg: "#FEF3C7", fg: "#B45309" } : { label: "nenhum", bg: "#DCFCE7", fg: "#15803D" }}
              border={status === "inactive" ? "#93C5FD" : undefined}
              onClick={() => toggleStatus("inactive")}
              ariaLabel={status === "inactive" ? "Remover o filtro de usuários inativos" : "Mostrar somente usuários inativos"}
            />
            <KpiStatCard
              icon={ShieldCheck}
              iconColor="#7E22CE"
              iconBg="#FAF5FF"
              value={stats.admins}
              label="Com acesso total"
              hint="perfis administrativos"
              tag={stats.admins > 0 ? { label: "revisar", bg: "#F3E8FF", fg: "#7E22CE" } : undefined}
              border={adminOnly ? "#93C5FD" : undefined}
              onClick={() => {
                setAdminOnly((current) => !current);
                setReviewOnly(false);
                setInvitedOnly(false);
                setStatus("all");
                setRoleFilter("all");
                setPage(0);
              }}
              ariaLabel={adminOnly ? "Remover o filtro de acesso total" : "Mostrar somente usuários com acesso total"}
            />
          </>
        )}
      </div> : null}

      {/* Opção B — leitura analítica: distribuição por perfil e fatos objetivos do cadastro. */}
      {appearance === "B" ? (
        <div className="pat-analitico users-analytics" aria-label="Análise dos usuários">
          <section className="pat-an-card">
            <div className="pat-an-card__title">Situação <small>janela carregada</small></div>
            <div className="users-metric-list">
              <button type="button" onClick={() => toggleStatus("active")} aria-pressed={status === "active"}><span>Ativos</span><b>{appearanceModel.statuses.active}</b></button>
              <button type="button" onClick={() => toggleStatus("inactive")} aria-pressed={status === "inactive"}><span>Inativos</span><b>{appearanceModel.statuses.inactive}</b></button>
              <button type="button" onClick={() => { setInvitedOnly((current) => !current); setAdminOnly(false); setReviewOnly(false); setStatus("all"); setRoleFilter("all"); setPage(0); }} aria-pressed={invitedOnly}><span>Convites pendentes</span><b>{appearanceModel.statuses.invited}</b></button>
            </div>
          </section>
          <section className="pat-an-card">
            <div className="pat-an-card__title">Perfis de acesso <small>catálogo fixo</small></div>
            <div className="users-profile-bars">
              {appearanceModel.profiles.length === 0 ? <span className="pat-cell-sub">Sem perfis na janela carregada.</span> : appearanceModel.profiles.map((profile) => (
                <button key={profile.key} type="button" onClick={() => { setAdminOnly(false); setReviewOnly(false); setInvitedOnly(false); setRoleFilter(profile.key); setPage(0); }} aria-pressed={roleFilter === profile.key}>
                  <span title={profile.label}>{profile.label}</span><i style={{ width: `${Math.max(8, (profile.count / Math.max(1, items.length)) * 100)}%` }} /><b>{profile.count}</b>
                </button>
              ))}
            </div>
          </section>
          <section className="pat-an-card">
            <div className="pat-an-card__title">Movimento <small>dados reais</small></div>
            <div className="users-fact-grid">
              <div><b>{appearanceModel.createdLast30Days}</b><span>criados em 30 dias</span></div>
              <div><b>{appearanceModel.multipleProfiles}</b><span>com mais de um perfil</span></div>
              <div><b>{appearanceModel.withoutTeam}</b><span>sem equipe vinculada</span></div>
            </div>
          </section>
        </div>
      ) : null}

      {/* Opção C — saúde do acesso sem pontuação inventada: cada número é diretamente auditável. */}
      {appearance === "C" ? (
        <div className="users-health" aria-label="Saúde do acesso">
          <button type="button" className="users-health__hero" onClick={() => { setReviewOnly((current) => !current); setAdminOnly(false); setInvitedOnly(false); setStatus("all"); setRoleFilter("all"); setPage(0); }} aria-pressed={reviewOnly}>
            <ShieldCheck size={22} aria-hidden="true" /><span><b>{appearanceModel.needsReview}</b><small>cadastros para revisar</small></span>
          </button>
          <button type="button" onClick={() => { setAdminOnly(false); setReviewOnly(false); setInvitedOnly(false); setRoleFilter("all"); setStatus("all"); setPage(0); }}><b>{items.length}</b><span>usuários na janela</span></button>
          <button type="button" onClick={() => { setAdminOnly(false); setReviewOnly(false); setInvitedOnly(false); setRoleFilter("all"); setStatus("all"); setPage(0); }}><b>{appearanceModel.multipleProfiles}</b><span>com múltiplos perfis</span></button>
          <button type="button" onClick={() => { setAdminOnly(false); setReviewOnly(false); setInvitedOnly(false); setRoleFilter("all"); setStatus("all"); setPage(0); }}><b>{appearanceModel.withoutTeam}</b><span>sem equipe</span></button>
        </div>
      ) : null}

      {error ? (
        <div role="alert" className="pat-banner pat-banner--warning">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>Não foi possível carregar os usuários.</span>
          <button type="button" className="pat-link" onClick={() => void refresh()}>
            Tentar novamente
          </button>
        </div>
      ) : null}

      <div role="status" aria-live="polite">
        {notice ? (
          <div className="pat-banner pat-banner--info">
            <CheckCircle2 size={14} aria-hidden="true" />
            <span>{notice}</span>
          </div>
        ) : null}
      </div>

      {actionError ? (
        <div role="alert" className="pat-banner pat-banner--error">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>{actionError}</span>
        </div>
      ) : null}

      {hasFilters ? (
        <div className="users-filter-chip" role="status">
          <span>Filtro aplicado à lista</span>
          <button type="button" onClick={() => { setSearch(""); setStatus("all"); setRoleFilter("all"); setAdminOnly(false); setReviewOnly(false); setInvitedOnly(false); setPage(0); }}>Limpar filtros</button>
        </div>
      ) : null}

      {/* Lista padronizada: linha compacta abre um único detalhe; ações vivem fora da linha. */}
      <div className="pat-table users-table">
        <table className="pat-ab-table">
          <thead><tr><th>USUÁRIO</th><th>PERFIL DE ACESSO</th><th>EQUIPE</th><th>SITUAÇÃO</th><th>CRIADO EM</th><th aria-label="Abrir detalhe" /></tr></thead>
          <tbody>
            {loading && items.length === 0 ? [0, 1, 2, 3].map((index) => (
              <tr key={index} className="pat-ab-row" aria-hidden="true"><td colSpan={6}><div className="pat-skel" style={{ height: 12 }} /></td></tr>
            )) : !error && total === 0 ? (
              <tr><td colSpan={6}><div className="pat-table__empty"><div className="pat-table__empty-title">Nenhum usuário encontrado</div><div className="pat-table__empty-detail">{hasFilters ? "Ajuste a busca ou os filtros para encontrar usuários." : "Cadastre o primeiro usuário para dar acesso à organização."}</div></div></td></tr>
            ) : pageItems.map((user) => {
              const tone = STATUS_TONE[user.status] ?? STATUS_TONE.inactive;
              const since = relativeSince(user.createdAt, now);
              const admin = isAdminUser(user);
              const expanded = expandedId === user.id;
              const roleText = user.roles.length === 0 ? "Sem perfil" : user.roles.map(roleLabel).join(", ");
              const teamText = !user.teams || user.teams.length === 0 ? "Sem equipe" : user.teams.map((team) => team.name).join(", ");
              return (
                <Fragment key={user.id}>
                  <tr className="pat-ab-row" tabIndex={0} aria-expanded={expanded} onClick={() => setExpandedId(expanded ? null : user.id)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setExpandedId(expanded ? null : user.id); } }}>
                    <td title={`${user.name}${user.email ? ` — ${user.email}` : ""}`}><span className="users-row-name"><InitialsAvatar name={user.name} size={26} />{user.name}</span></td>
                    <td title={roleText}>{roleText}{admin ? " · acesso total" : ""}</td>
                    <td title={teamText}>{teamText}</td>
                    <td><StatusPill label={getUserStatusLabel(user.status)} bg={tone.bg} fg={tone.fg} dot={tone.dot} /></td>
                    <td title={since ? `${formatUserDate(user.createdAt)} · ${since}` : formatUserDate(user.createdAt)}>{formatUserDate(user.createdAt)}</td>
                    <td><span className="pat-chevron-icon"><ChevronDown size={15} aria-hidden="true" /></span></td>
                  </tr>
                  {expanded ? (
                    <tr className="pat-ab-detail-row"><td colSpan={6} className="pat-ab-detail-cell"><div className="pat-ab-detail-content">
                      <div className="pat-ab-detail-grid">
                        <div className="pat-ab-detail-col"><span className="pat-ab-detail-label">Identificação</span><span className="pat-ab-detail-field"><b>Nome:</b> {user.name}</span><span className="pat-ab-detail-field"><b>E-mail:</b> {user.email ?? "Não informado"}</span></div>
                        <div className="pat-ab-detail-col"><span className="pat-ab-detail-label">Acesso</span><span className="pat-ab-detail-field"><b>Perfis:</b> {roleText}</span><span className="pat-ab-detail-field"><b>Situação:</b> {getUserStatusLabel(user.status)}</span></div>
                        <div className="pat-ab-detail-col"><span className="pat-ab-detail-label">Vínculos</span><span className="pat-ab-detail-field"><b>Equipes:</b> {teamText}</span><span className="pat-ab-detail-field"><b>Criado:</b> {formatUserDate(user.createdAt)}</span></div>
                      </div>
                      <div className="users-detail-actions">
                        {canManage ? <button type="button" className="pat-btn" onClick={() => openEdit(user)}><Pencil size={14} aria-hidden="true" />Editar usuário</button> : null}
                        {canManage ? <button type="button" className="pat-btn" disabled={busyId === user.id} onClick={() => setPendingToggle(user)}>{user.status === "active" ? <Ban size={14} aria-hidden="true" /> : <RotateCcw size={14} aria-hidden="true" />}{user.status === "active" ? "Desativar acesso" : "Reativar acesso"}</button> : null}
                        {canSeeAudit ? <Link className="pat-btn" to={`/audit?actorId=${user.id}`}><ScrollText size={14} aria-hidden="true" />Ver auditoria</Link> : null}
                      </div>
                    </div></td></tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>

        {!loading && !error && total > 0 ? (
          <TablePager
            pageSize={pageSize}
            onPageSize={(size) => {
              setPageSize(size);
              setPage(0);
            }}
            rangeLabel={`${start + 1}–${end} de ${total}${windowPartial ? ` (de ${pagination.total} no total)` : ""}`}
            onPrev={() => setPage(Math.max(0, effectivePage - 1))}
            onNext={() => setPage(Math.min(maxPage, effectivePage + 1))}
            canPrev={effectivePage > 0}
            canNext={end < total}
          />
        ) : null}
      </div>

      {modalOpen ? (
        <UserFormModal
          key={editing?.id ?? "new"}
          user={editing}
          context={context}
          onClose={closeModal}
          onSaved={(saved, temporaryPassword) => {
            closeModal();
            if (saved && temporaryPassword) setRevealed({ userName: saved.name, temporaryPassword });
            void refresh();
          }}
          onRequestAccessGrant={(draft) => {
            closeModal();
            setGrantDraft(draft);
          }}
        />
      ) : null}

      {grantDraft ? (
        <AccessGrantDialog
          email={grantDraft.email}
          initialName={grantDraft.name}
          context={context}
          onClose={() => setGrantDraft(null)}
          onGranted={(granted) => {
            setGrantDraft(null);
            setNotice(`${granted?.name ?? "O login"} agora tem acesso a este pátio, com a senha que já usa.`);
            void refresh();
          }}
        />
      ) : null}

      {revealed ? (
        <TemporaryPasswordDialog
          userName={revealed.userName}
          temporaryPassword={revealed.temporaryPassword}
          onClose={() => setRevealed(null)}
        />
      ) : null}

      {pendingToggle ? (
        <Modal
          title={pendingToggle.status === "active" ? "Desativar usuário" : "Ativar usuário"}
          open
          onClose={() => setPendingToggle(null)}
        >
          <p>
            {pendingToggle.status === "active"
              ? `Desativar o acesso de ${pendingToggle.name}? A pessoa deixa de entrar na organização até ser reativada.`
              : `Reativar o acesso de ${pendingToggle.name}?`}
          </p>
          <footer style={{ display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" }}>
            <Button type="button" variant="ghost" onClick={() => setPendingToggle(null)} disabled={busyId === pendingToggle.id}>
              Cancelar
            </Button>
            <Button
              type="button"
              variant={pendingToggle.status === "active" ? "danger" : "primary"}
              disabled={busyId === pendingToggle.id}
              onClick={() => void confirmToggle()}
            >
              {busyId === pendingToggle.id ? "Salvando…" : pendingToggle.status === "active" ? "Desativar" : "Ativar"}
            </Button>
          </footer>
        </Modal>
      ) : null}
    </div>
  );
}

export default UsersPage;
