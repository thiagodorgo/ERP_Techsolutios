import { useCompactOperationalTable } from "../../../hooks/useCompactOperationalTable";
import { AlertTriangle, Ban, CheckCircle2, ChevronDown, ChevronUp, Eye, Mail, Monitor, Pencil, Plus, RotateCcw, ScrollText, SlidersHorizontal, Truck } from "lucide-react";
import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";

import { usePaletteSource } from "../../../components/command-palette";
import { DENSE_LIST_FETCH_LIMIT, DenseTable, type DenseColumn } from "../../../components/dense-list";
import { InitialsAvatar, PageHeader, StatePanel, StatePanelAction, StatusPill, TablePager } from "../../../components/patterns";
import { Button, Modal } from "../../../components/ui";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { SingleDesignNotice } from "../../appearance";
import type { Appearance } from "../../appearance/appearance.storage";
import { useNavigationMenu } from "../../navigation/useNavigationMenu";
import { readWholeCompanyAccess } from "../../fleet/guincheiros/guincheiros.service";
import { StaleDataBanner } from "../../../components/patterns/StaleDataBanner";
import { isAdministrativeTeam } from "../../registry/teams/teams.adapter";
import { useAccessHistory } from "../../sessions/useAccessHistory";
import { useSessions } from "../../sessions/useSessions";
import { AccessGrantDialog } from "../components/AccessGrantDialog";
import { PermissoesExtrasDialog } from "../components/PermissoesExtrasDialog";
import { UserScreenAccessDialog } from "../components/UserScreenAccessDialog";
import { WorkOrderCreateGrantDialog } from "../components/WorkOrderCreateGrantDialog";
import { LateEntryGrantDialog } from "../components/LateEntryGrantDialog";
import { InvitationResultDialog } from "../components/InvitationResultDialog";
import { OrganizationViewBadge, OrganizationViewControl } from "../components/OrganizationViewControl";
import { ResendInvitationFlow } from "../components/ResendInvitationFlow";
import { CompletePersonalDataDialog } from "../components/CompletePersonalDataDialog";
import { deadlineSentence, missingLabel, remainingLabel } from "../personal-data-status";
import { useUserPersonalData } from "../useUserPersonalData";
import { TemporaryPasswordDialog } from "../components/TemporaryPasswordDialog";
import { UserAsTowDriverDialog } from "../components/UserAsTowDriverDialog";
import { hasTowDriverRequestPermissions, readTowDriverPatiosModule, USER_AS_TOW_DRIVER_REQUESTS, useTowDriverRead } from "../user-as-tow-driver-access";
import { UserFormModal } from "../components/UserFormModal";
import {
  type ActiveFilterChip,
  type MatrixState,
  UsersAnalyticsB,
  UsersCompositionA,
  UsersFilterChips,
  UsersHealthC,
  UsersKpisA,
  UsersKpisB,
  UsersKpiSkeleton,
  UsersMatrixC,
} from "../components/UsersAccessPanels";
import { getUserStatusLabel, hasOrganizationView, interpretCreationInvitation, interpretUserSubmitError, matchesSecondFactorFilter, profileRoles, userRoleLabel, userSituation } from "../users.adapter";
import {
  attentionSignals,
  buildRoleModuleMatrix,
  buildUsersAccessModel,
  explainUserAccess,
  formatLastAccess,
  formatSpDateTime,
  joinUserAccess,
  matchesUserSearch,
  PROFILE_ORDER,
  profileTone,
  RECENCY_META,
  RECENCY_ORDER,
  type Recency,
  relativeDays,
  relativeMinutes,
  resolveUserFilter,
  type RoleModuleMatrix,
  type UserAccessRow,
} from "../users.appearance";
import { getUserDetails, updateUser } from "../users.service";
import type { InvitationStatus, RoleDefinition, User, UsersFilters, UserSituation } from "../users.types";
import { useRoleDefinitions } from "../useRoleDefinitions";
import { useUsers } from "../useUsers";

// "Usuários" — B-LEG-M11-06: as três aparências aprovadas (`screen-refs/usuarios-3opcoes.reference.html`) sobre a lista
// padronizada (linha de 1 altura, sem botão; o clique abre o detalhe embaixo, um por vez). Fontes REAIS, nada fabricado
// (D-007): /users; o último acesso de /sessions/access-history (audit.read) e as sessões de /sessions (sessions:read),
// juntados pelo e-mail; a definição dos perfis de /roles (roles.manage). Sem a permissão de uma fonte, o que depende
// dela sai "—" com o motivo. Fica fora o que a referência marca "falta no backend": entradas por dia e por hora,
// tentativas recusadas, duas etapas, convites e a pontuação de 0 a 100 (pesos sem aprovação do dono).

const STABLE_FILTERS: UsersFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

const STATUS_TONE: Record<UserSituation, { bg: string; fg: string; dot: string }> = {
  active: { bg: "var(--tela-ok-fundo-2)", fg: "var(--tela-ok)", dot: "var(--tela-ok-vivo)" },
  invited: { bg: "var(--tela-aviso-fundo-2)", fg: "var(--tela-aviso)", dot: "var(--tela-aviso-vivo)" },
  expired: { bg: "var(--tela-aviso-fundo-2)", fg: "var(--tela-aviso)", dot: "var(--tela-aviso-vivo)" },
  inactive: { bg: "var(--tela-neutro-fundo)", fg: "var(--tela-texto-3)", dot: "var(--tela-texto-4)" },
};

const HEADER: Record<"A" | "B" | "C", { kicker: string; subtitle: string }> = {
  A: { kicker: "ADMINISTRAÇÃO", subtitle: "Quem acessa a organização, com qual perfil e desde quando — com trilha de auditoria." },
  B: { kicker: "ADMINISTRAÇÃO · VISÃO ANALÍTICA", subtitle: "Quem entra, quando entra e onde o acesso pede revisão — com a lista logo abaixo." },
  C: { kicker: "ADMINISTRAÇÃO · SAÚDE DO ACESSO", subtitle: "Quem tem acesso a quê e quem não usa mais — para revisar o acesso antes que vire risco." },
};

const GROUPS_C: Record<Recency, { label: string; fg: string; bg: string; note: string }> = {
  hoje: { label: "Entraram hoje", fg: "var(--tela-ok)", bg: "var(--tela-ok-fundo-2)", note: "em uso agora" },
  "7d": { label: "Entraram nos últimos 7 dias", fg: "var(--tela-info-forte)", bg: "var(--tela-info-fundo-2)", note: "uso regular" },
  "30d": { label: "Último acesso entre 8 e 30 dias", fg: "var(--tela-aviso)", bg: "var(--tela-aviso-fundo-2)", note: "uso esporádico" },
  dormente: { label: "Sem acesso há mais de 30 dias", fg: "var(--tela-perigo)", bg: "var(--tela-perigo-fundo-2)", note: "revisar: o acesso ainda é necessário?" },
  nunca: { label: "Nunca acessaram", fg: "var(--tela-roxo)", bg: "var(--tela-roxo-fundo-2)", note: "cobrar o primeiro acesso" },
  inativo: { label: "Inativos", fg: "var(--tela-texto-2)", bg: "var(--tela-neutro-fundo)", note: "sem acesso até serem reativados" },
  desconhecido: { label: "Último acesso indisponível", fg: "var(--tela-texto-2)", bg: "var(--tela-neutro-fundo)", note: "o seu perfil não consulta os acessos" },
};

function ProfileCell({ row }: { readonly row: UserAccessRow }) {
  // A "Visão da organização" é concessão, não perfil: nunca vira chip nem entra no "+N"; aparece no selo próprio.
  const roles = profileRoles(row.user.roles);
  const view = hasOrganizationView(row.user.roles) ? <OrganizationViewBadge roles={row.user.roles} /> : null;
  if (roles.length === 0) return view ?? <span className="pat-cell-sub">Sem perfil</span>;
  const tone = profileTone(roles[0]);
  return (
    <span className="users-profile-cell">
      <span className="pat-role-chip" style={{ background: tone.bg, color: tone.fg }}>
        {userRoleLabel(roles[0])}
      </span>
      {roles.length > 1 ? (
        <span className="users-more" title={roles.slice(1).map(userRoleLabel).join(", ")}>
          +{roles.length - 1}
        </span>
      ) : null}
      {row.isAdmin ? <span className="pat-admin-badge">acesso total</span> : null}
      {view}
    </span>
  );
}

function LastAccessCell({ row, now, compact = false }: { readonly row: UserAccessRow; readonly now: Date; readonly compact?: boolean }) {
  if (row.lastAccessAt) {
    const text = formatLastAccess(row.lastAccessAt, now);
    const color = row.recency === "inativo" ? RECENCY_META.inativo.color : RECENCY_META[row.recency].color;
    return (
      <span className="users-last" title={`${text.full} · ${text.sub}`}>
        <i style={{ background: color }} aria-hidden="true" />
        {compact ? <span>{text.main}</span> : <><b>{text.main}</b><small>{text.sub}</small></>}
      </span>
    );
  }
  if (row.recency === "nunca") {
    return (
      <span className="users-last">
        <i style={{ background: RECENCY_META.nunca.color }} aria-hidden="true" />
        <b style={{ color: "var(--tela-roxo)" }}>Nunca acessou</b>
      </span>
    );
  }
  return (
    <span className="users-last users-last--unknown" title="Último acesso indisponível">
      —
    </span>
  );
}

function SessionsList({ row, now }: { readonly row: UserAccessRow; readonly now: Date }) {
  if (row.sessions === null) return <span className="pat-ab-detail-note users-sessions-note">Seu perfil não vê as sessões.</span>;
  if (row.sessions.length === 0) return <span className="pat-ab-detail-note users-sessions-note">Nenhuma sessão aberta.</span>;
  return (
    <span className="users-sessions">
      {row.sessions.map((session) => {
        const login = new Date(session.loginAt);
        const activity = new Date(session.lastActivityAt);
        return (
          <span key={session.id} className="users-sessions__item">
            <Monitor size={13} aria-hidden="true" />
            <span>{session.deviceLabel}</span>
            <small>
              {Number.isNaN(login.getTime()) ? "" : `entrou ${formatLastAccess(login, now).main.toLowerCase()}`}
              {Number.isNaN(activity.getTime()) ? "" : ` · ativa ${relativeMinutes(activity, now)}`}
            </small>
          </span>
        );
      })}
    </span>
  );
}

function DetailField({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="pat-ab-detail-field">
      <span className="pat-ab-detail-label">{label}:</span> <span className="pat-ab-detail-val">{children}</span>
    </div>
  );
}

// B-LEG-M11-06 (VOLTA A1) — a ficha explica o acesso pela definição REAL de cada perfil (GET /roles), sem recortar aos
// nove perfis do formulário. O que não veio do servidor sai "indisponível", nunca "sem acesso"; perfil de plataforma é
// explicado à parte. É explicação: quem autoriza cada operação continua sendo o servidor.
function PermitsColumn({
  user,
  matrix,
  definitions,
  state,
}: {
  readonly user: User;
  readonly matrix: RoleModuleMatrix | null;
  readonly definitions: readonly RoleDefinition[];
  readonly state: MatrixState;
}) {
  if (!matrix) {
    const note =
      state === "loading" ? "Carregando a definição dos perfis…" : state === "error" ? "Definição dos perfis indisponível no momento." : "Seu perfil não vê a definição dos perfis.";
    return <span className="pat-ab-detail-note">{note}</span>;
  }
  const access = explainUserAccess(user, matrix, definitions);
  const hasKnown = access.knownRoles > 0;
  return (
    <>
      {access.platformRoles.length ? (
        <DetailField label="Plataforma">
          {`${access.platformRoles.map(userRoleLabel).join(", ")} — o acesso vem da plataforma, fora da definição dos perfis da organização`}
        </DetailField>
      ) : null}
      {hasKnown ? (
        <>
          <DetailField label="Altera">{access.changes.length ? access.changes.join(", ") : "—"}</DetailField>
          <DetailField label="Só consulta">{access.reads.length ? access.reads.join(", ") : "—"}</DetailField>
          {access.otherPermissions > 0 ? (
            <DetailField label="Outras permissões">{`${access.otherPermissions} fora dos módulos acima (painel, relatórios, telas)`}</DetailField>
          ) : null}
        </>
      ) : null}
      {access.unknownRoles.length ? (
        <span className="pat-ab-detail-note" data-acesso="incompleto">
          {`${hasKnown ? "Resumo incompleto" : "Acesso indisponível"}: a definição de ${access.unknownRoles.map(userRoleLabel).join(", ")} não foi carregada.`}
        </span>
      ) : null}
      {!hasKnown && !access.unknownRoles.length && !access.platformRoles.length ? <span className="pat-ab-detail-note">Sem perfil de acesso.</span> : null}
    </>
  );
}

/** B-LEG-M11-08b — "Procurar em Usuários do ERP" (acervo do sistema velho) abre a tela já buscando pelo `?q=` da URL. */
export function initialUsersSearch(search: string): string {
  return new URLSearchParams(search).get("q")?.trim() ?? "";
}

const requiredTowDriverRequests = Object.values(USER_AS_TOW_DRIVER_REQUESTS).filter((request) => request.required);

export function UsersPage() {
  const { activeContext } = useTenantContext();
  const { session } = useAuth();
  return <UsersContent key={`${session?.user.id ?? ""}:${activeContext?.tenantId ?? ""}:${activeContext?.branchId ?? ""}`} appearance="B" />;
}

function UsersContent({ appearance }: { readonly appearance: Appearance }) {
  const compactTable = useCompactOperationalTable();
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can, permissions } = usePermissions();
  const { items: loadedItems, pagination, loading, error, forbidden, stale, readyForContext, lastUpdatedAt, refresh, viewer } = useUsers(STABLE_FILTERS);
  // B-USERS-CONCESSAO-PAINEL — a resposta do servidor à concessão atualiza a linha na hora; a próxima carga substitui a
  // correção local (o servidor é a verdade).
  const [savedUsers, setSavedUsers] = useState<Readonly<Record<string, User>>>({});
  useEffect(() => setSavedUsers({}), [loadedItems]);
  const items = useMemo(() => loadedItems.map((user) => savedUsers[user.id] ?? user), [loadedItems, savedUsers]);
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });

  const canManage = can("users.manage");
  const isTenantAdmin = session?.user.backendRoles?.includes("tenant_admin") === true;
  const canReadScreenAccess = session?.user.backendRoles?.some((role) => ["tenant_admin", "legacy_unit_manager", "legacy_unit_authority_manager"].includes(role)) === true;
  // B-USERS-CONCESSAO-PAINEL — dar ou tirar SÓ a "Visão da organização". Quem tem esta permissão e não cuida de usuários (o
  // gestor) vê só este controle, nunca o formulário. A tela esconde; quem decide é o servidor.
  const canGrantView = can("users:grant_organization_view");
  // B-LEG-M09-06d — liberar o lançamento fora do prazo é permissão própria; a tela esconde, o servidor decide.
  // A rota exige também o módulo Pátios: sem a confirmação do servidor de que está ligado, a ação não aparece.
  const mayGrantLateEntry = can("late_entry:grant");
  const moduleMenu = useNavigationMenu({ enabled: mayGrantLateEntry });
  const canGrantLateEntry = mayGrantLateEntry && moduleMenu.enabledModules.includes("patios");
  const canSeeAudit = can("audit.read") || can("audit:read");
  const canSeeSessions = can("sessions:read");
  const canSeeRoles = can("roles.manage");
  const accessQuery = useAccessHistory({ enabled: canSeeAudit });
  const sessionsQuery = useSessions({ enabled: canSeeSessions });
  const rolesQuery = useRoleDefinitions(canSeeRoles);

  const [searchParams, setSearchParams] = useSearchParams();
  const search = initialUsersSearch(searchParams.toString());
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [roleFilter, setRoleFilter] = useState("all");
  const [withoutSecondFactor, setWithoutSecondFactor] = useState(false);
  const [alvo, setAlvo] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(20);

  const [editing, setEditing] = useState<User | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [scopeModal, setScopeModal] = useState(false);
  const [userToRead, setUserToRead] = useState<User | null>(null);
  const [pendingToggle, setPendingToggle] = useState<User | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // Cada abertura da senha provisória e do acesso a outro login ganha um número: é a chave da janela (nunca o e-mail nem a senha).
  const windowOpenings = useRef(0);
  // B-APP-ORG-2S (S3) — a provisória da criação vive SÓ aqui, até o diálogo fechar (plano 1.8.3 §2.3).
  const [revealed, setRevealed] = useState<{ readonly opening: number; readonly userName: string; readonly temporaryPassword: string } | null>(null);
  // B-SENHA-CONVITE (F4) — o resultado do convite da criação e, se a pessoa pedir, o reenvio. Vale só na organização
  // em que o usuário foi criado.
  const [invited, setInvited] = useState<{ readonly tenantId?: string; readonly user: User; readonly status: Exclude<InvitationStatus, "disabled">; readonly resending: boolean } | null>(null);
  const invitation = invited && invited.tenantId === activeContext?.tenantId ? invited : null;
  // B-APP-ORG-2S (S3) — "Dar acesso a este login neste pátio", aberto pela recusa `email_in_group` da criação.
  const [grantDraft, setGrantDraft] = useState<{ readonly opening: number; readonly email: string; readonly name: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // O aviso da liberação também aparece na linha da pessoa: no topo ele fica fora da vista de quem está no meio da lista.
  const [lateEntryNotice, setLateEntryNotice] = useState<{ readonly id: string; readonly tenantId: string; readonly text: string } | null>(null);
  const [viewTargetId, setViewTargetId] = useState<string | null>(null);
  // F5 — "Reenviar convite" direto do detalhe; vale só na organização em que foi aberto.
  const [resendTarget, setResendTarget] = useState<{ readonly tenantId?: string; readonly user: User } | null>(null);
  const [extrasTarget, setExtrasTarget] = useState<{ id: string; tenantId: string } | null>(null);
  const extrasUser = isTenantAdmin && extrasTarget && extrasTarget.tenantId === activeContext?.tenantId
    ? items.find((user) => user.id === extrasTarget.id && user.manageable === true)
    : undefined;
  const [screenTarget, setScreenTarget] = useState<{ id: string; tenantId: string } | null>(null);
  const screenUser = canReadScreenAccess && screenTarget && screenTarget.tenantId === activeContext?.tenantId
    ? items.find((user) => user.id === screenTarget.id)
    : undefined;
  const [workOrderTargetId, setWorkOrderTargetId] = useState<{ id: string; tenantId: string } | null>(null);
  const workOrderTarget = workOrderTargetId && workOrderTargetId.tenantId === activeContext?.tenantId ? items.find((user) => user.id === workOrderTargetId.id) ?? null : null;
  const [lateEntryTargetId, setLateEntryTargetId] = useState<{ id: string; tenantId: string } | null>(null);
  const lateEntryTarget = lateEntryTargetId && lateEntryTargetId.tenantId === activeContext?.tenantId ? items.find((user) => user.id === lateEntryTargetId.id) ?? null : null;
  const viewTarget = viewTargetId ? items.find((user) => user.id === viewTargetId) ?? null : null;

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

  // B-LEG-M09-06d — "Usar como guincheiro": a rota exige criar guincheiro e só grava para quem vê a empresa inteira
  // (mesma régua da tela Guincheiros). A resposta de outra organização nunca vale; quem decide é o servidor.
  const navigate = useNavigate();
  const backendRoles = session?.user.backendRoles;
  const canCheckTowDriverAccess = Boolean(activeContext) && requiredTowDriverRequests.every((request) =>
    hasTowDriverRequestPermissions(request, permissions, backendRoles),
  );
  const towDriverScope = useTowDriverRead(context, canCheckTowDriverAccess, readWholeCompanyAccess);
  const towDriverPatios = useTowDriverRead(context, canCheckTowDriverAccess, readTowDriverPatiosModule);
  const [deniedTowDriverContext, setDeniedTowDriverContext] = useState<typeof context | null>(null);
  const [towTargetId, setTowTargetId] = useState<{ id: string; context: typeof context } | null>(null);
  const denyTowDriverCatalogs = useCallback(() => {
    setDeniedTowDriverContext(context);
    setTowTargetId(null);
  }, [context]);
  const towDriverDenied = deniedTowDriverContext === context || [towDriverScope, towDriverPatios].some(
    (read) => read.status === "denied" || (read.status === "ready" && !read.data),
  );
  const canUseAsTowDriver = !towDriverDenied && towDriverScope.status === "ready" && towDriverPatios.status === "ready";
  const towDriverUnavailable = !towDriverDenied && [towDriverScope, towDriverPatios].some((read) => read.status === "unavailable");
  const mayRequestTowDriverEquipment = hasTowDriverRequestPermissions(
    USER_AS_TOW_DRIVER_REQUESTS["GET /provider-vehicles"], permissions, backendRoles,
  );
  const towTarget = towTargetId?.context === context ? items.find((user) => user.id === towTargetId.id) ?? null : null;

  // B-CADASTROS F11 — pendências de dados pessoais: o prazo aparece na linha; completar, só quando o servidor autoriza.
  const personal = useUserPersonalData(context, `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}|${session?.user?.id ?? ""}`);
  const [completing, setCompleting] = useState<{ readonly tenantId?: string; readonly user: User } | null>(null);
  const completingPending = completing && completing.tenantId === activeContext?.tenantId ? personal.pending.get(completing.user.id) : undefined;

  function openCreate() {
    setNotice(null);
    setEditing(null);
    setScopeModal(false);
    setModalOpen(true);
  }

  function openEdit(user: User, scopeOnly = false) {
    setActionError(null);
    if (!scopeOnly) {
      setUserToRead(user);
      return;
    }
    setEditing(user);
    setScopeModal(true);
    setModalOpen(true);
  }

  useEffect(() => {
    if (!userToRead || !canManage || forbidden) return;
    const controller = new AbortController();
    void getUserDetails(context, userToRead.id, { signal: controller.signal }).then((user) => {
      if (controller.signal.aborted) return;
      setUserToRead(null);
      if (user) {
        setEditing({ ...user, manageable: userToRead.manageable, canAdjustScope: userToRead.canAdjustScope });
        setScopeModal(false);
        setModalOpen(true);
      } else {
        setActionError("Não foi possível abrir o cadastro para edição.");
      }
    }, () => {
      if (controller.signal.aborted) return;
      setUserToRead(null);
      setActionError("Não foi possível abrir o cadastro para edição.");
    });
    return () => controller.abort();
  }, [canManage, context, forbidden, userToRead]);

  function mayAdjustScope(user: User) {
    return canManage && user.canAdjustScope === true;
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

  // Uma fonte só conta depois de carregada da API: carregando, sem permissão, demonstração ou falha → `null`.
  const accessData = accessQuery.data;
  const sessionsData = sessionsQuery.data;
  const sources = useMemo(
    () => ({
      accesses: canSeeAudit && !accessQuery.loading && accessData.source === "api" ? accessData.accesses : null,
      sessions: canSeeSessions && !sessionsQuery.loading && sessionsData.source === "api" ? sessionsData.sessions : null,
    }),
    [accessData, accessQuery.loading, canSeeAudit, canSeeSessions, sessionsData, sessionsQuery.loading],
  );
  const accessNote = !canSeeAudit
    ? "seu perfil não vê o histórico de acessos"
    : accessQuery.loading
      ? "carregando os acessos…"
      : "histórico de acessos indisponível";
  const sessionsNote = !canSeeSessions ? "seu perfil não vê as sessões" : sessionsQuery.loading ? "carregando as sessões…" : "sessões indisponíveis";

  const now = useMemo(() => new Date(), [items, sources]);
  const rows = useMemo(() => joinUserAccess(items, sources, now), [items, sources, now]);
  const model = useMemo(() => buildUsersAccessModel(rows, sources, now), [rows, sources, now]);
  const rolesData = rolesQuery.data;
  const matrix = useMemo(() => (canSeeRoles && rolesData.source === "api" ? buildRoleModuleMatrix(rolesData.roles) : null), [canSeeRoles, rolesData]);
  const matrixState: MatrixState = !canSeeRoles || rolesData.source === "forbidden" ? "forbidden" : rolesQuery.loading ? "loading" : rolesData.source === "api" || rolesData.source === "mock" ? "ok" : "error";

  // Opções REAIS do seletor de perfil: só perfis presentes na lista carregada (nunca inventadas).
  const roleOptions = useMemo(() => {
    const keys = new Set<string>();
    for (const user of items) for (const role of profileRoles(user.roles)) keys.add(role);
    return [...keys]
      .sort((a, b) => {
        const ia = PROFILE_ORDER.indexOf(a);
        const ib = PROFILE_ORDER.indexOf(b);
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || userRoleLabel(a).localeCompare(userRoleLabel(b), "pt-BR");
      })
      .map((value) => ({ value, label: userRoleLabel(value) }));
  }, [items]);

  const activeFilter = useMemo(() => resolveUserFilter(alvo, now, matrix ?? undefined), [alvo, now, matrix]);
  const hasSecondFactorStatus = canManage && items.some(({ secondFactorConfigured }) => secondFactorConfigured !== undefined);
  const filterWithoutSecondFactor = hasSecondFactorStatus && withoutSecondFactor;
  const scopedRows = useMemo(() => rows
    .filter((row) => !activeFilter || activeFilter.test(row))
    .filter((row) => roleFilter === "all" || row.user.roles.includes(roleFilter))
    .filter((row) => matchesSecondFactorFilter(row.user, filterWithoutSecondFactor))
    .sort((a, b) => a.user.name.localeCompare(b.user.name, "pt-BR")), [activeFilter, filterWithoutSecondFactor, roleFilter, rows]);
  const filtered = useMemo(() => scopedRows.filter((row) => matchesUserSearch(row, search)), [scopedRows, search]);

  const paletteSource = useCallback((query: string) =>
    scopedRows.filter((row) => matchesUserSearch(row, query)).map(({ user }, index) => ({
      id: user.id,
      label: user.name,
      open: () => {
        setSearchParams((params) => { const next = new URLSearchParams(params); next.set("q", query); return next; });
        setPage(Math.floor(index / pageSize));
        setExpandedId(user.id);
      },
    })), [scopedRows, pageSize, setSearchParams]);
  const canSearchUsers = can("users.read") || can("users:read");
  usePaletteSource(activeContext && canSearchUsers && readyForContext && !forbidden && !error ? paletteSource : null);

  const toggleAlvo = (key: string | null) => {
    setAlvo((current) => (key === null || current === key ? null : key));
    setPage(0);
  };

  const chips: ActiveFilterChip[] = [];
  if (activeFilter) chips.push({ id: "alvo", label: activeFilter.label, onClear: () => toggleAlvo(null) });
  if (roleFilter !== "all") chips.push({ id: "perfil", label: `Perfil: ${userRoleLabel(roleFilter)}`, onClear: () => { setRoleFilter("all"); setPage(0); } });
  if (filterWithoutSecondFactor) chips.push({ id: "segundo-fator", label: "Sem segundo fator", onClear: () => { setWithoutSecondFactor(false); setPage(0); } });
  if (search.trim()) chips.push({ id: "busca", label: `Busca: “${search.trim()}”`, onClear: () => { setSearchParams((params) => { const next = new URLSearchParams(params); next.delete("q"); return next; }); setPage(0); } });
  const hasFilters = chips.length > 0;

  // Paginação client-side (TablePager padronizado) nas aparências A e B; a C agrupa pelo último acesso.
  const total = filtered.length;
  const maxPage = Math.max(0, Math.ceil(total / pageSize) - 1);
  const effectivePage = Math.min(page, maxPage);
  const start = effectivePage * pageSize;
  const end = Math.min(start + pageSize, total);
  const pageRows = appearance === "C" ? filtered : filtered.slice(start, end);

  // Janela parcial (o hook carrega os primeiros N do servidor) — declarada no pager e no hint do KPI.
  const windowPartial = pagination.total > items.length;
  const kpiSkeleton = loading && items.length === 0;
  const tenantHint = windowPartial ? `primeiros ${items.length} de ${pagination.total} carregados` : `na organização ${activeContext?.tenantName ?? "ativa"}`;
  const panelProps = { model, alvo, onAlvo: toggleAlvo, accessNote, sessionsNote };

  const columns: string[] =
    appearance === "A"
      ? ["USUÁRIO", "PERFIL DE ACESSO", "SITUAÇÃO", "ÚLTIMO ACESSO"]
      : appearance === "B"
        ? compactTable ? ["USUÁRIO", "PERFIL DE ACESSO", "SITUAÇÃO"] : ["USUÁRIO", "PERFIL DE ACESSO", "SITUAÇÃO", "ÚLTIMO ACESSO", "SESSÕES"]
        : ["USUÁRIO", "PERFIL DE ACESSO", "ÚLTIMO ACESSO", "SINAL DE ATENÇÃO", "SITUAÇÃO"];
  const colSpan = columns.length + 1;

  function userCell(row: UserAccessRow) {
    const pending = personal.pending.get(row.user.id);
    const remaining = pending ? remainingLabel(pending, now) : null;
    return (
      <span className="users-row-name">
        <InitialsAvatar name={row.user.name} size={26} />
        <span className="pat-cell-main" style={appearance === "A" ? { fontWeight: "normal" } : undefined}>{row.user.name}</span>
        {pending && remaining ? (
          <span className="users-signal" style={{ background: "var(--ps-aviso-fundo)", color: "var(--ps-aviso)" }} title={`Dados pessoais: faltam ${missingLabel(pending)}`}>
            {remaining}
          </span>
        ) : null}
        {row.user.email ? <span className="pat-cell-sub">{row.user.email}</span> : null}
      </span>
    );
  }

  function situationCell(row: UserAccessRow) {
    const situation = userSituation(row.user);
    const tone = STATUS_TONE[situation] ?? STATUS_TONE.inactive;
    return <StatusPill label={getUserStatusLabel(situation)} bg={tone.bg} fg={tone.fg} dot={tone.dot} sm />;
  }

  function cells(row: UserAccessRow) {
    const name = userCell(row);
    const profile = <ProfileCell row={row} />;
    const situation = situationCell(row);
    const last = <LastAccessCell row={row} now={now} />;
    const signal = attentionSignals(row, now)[0];
    if (appearance === "A") return [name, profile, situation, last];
    if (appearance === "B") {
      const count = row.sessions?.length ?? null;
      return [
        name,
        profile,
        <div className="users-row-situation">
          {situation}
          {signal ? <span className="users-signal" style={{ background: signal.bg, color: signal.fg }} title={signal.label}>{signal.label}</span> : null}
        </div>,
        last,
        <span className="users-ses-n" style={{ color: count === null ? "var(--tela-fio-forte)" : count ? (row.user.status === "inactive" ? "var(--tela-perigo)" : "var(--text-strong)") : "var(--tela-texto-4)" }} title={count === null ? sessionsNote : undefined}>
            {count === null ? "—" : count}
        </span>,
      ].slice(0, compactTable ? 3 : 5);
    }
    return [
      name,
      profile,
      last,
      signal ? (
          <span className="users-signal" style={{ background: signal.bg, color: signal.fg }} title={signal.label}>
            {signal.label}
          </span>
        ) : (
          <span style={{ color: "var(--tela-texto-4)" }}>—</span>
      ),
      situation,
    ];
  }

  const denseColumns: readonly DenseColumn<UserAccessRow>[] = [
    { key: "usuario", header: "Usuário", width: "36%", render: userCell },
    { key: "perfil", header: "Perfil de acesso", width: "25%", render: (row) => <ProfileCell row={row} /> },
    { key: "situacao", header: "Situação", width: "15%", render: situationCell },
    { key: "ultimo", header: "Último acesso", render: (row) => <LastAccessCell row={row} now={now} compact /> },
  ];

  function detail(row: UserAccessRow) {
    const { user } = row;
    const showPermits = appearance !== "A" && matrixState !== "forbidden";
    const departmentText = (user.teams ?? []).filter((team) => isAdministrativeTeam(team)).map((team) => team.name).join(", ") || "Sem departamento";
    const teamText = (user.teams ?? []).filter((team) => !isAdministrativeTeam(team)).map((team) => team.name).join(", ") || "Sem equipe";
    const signals = attentionSignals(row, now);
    const situation = userSituation(user);
    const tone = STATUS_TONE[situation] ?? STATUS_TONE.inactive;
    return (
      <div className="pat-ab-detail-content">
        {appearance === "C" ? (
          <div className="users-signals" aria-label="Sinais de atenção">
            {signals.length ? (
              signals.map((signal) => (
                <span key={signal.label} className="users-signal" style={{ background: signal.bg, color: signal.fg }}>
                  <AlertTriangle size={12} aria-hidden="true" />
                  {signal.label}
                </span>
              ))
            ) : (
              <span className="users-signal" style={{ background: "var(--tela-ok-fundo-2)", color: "var(--tela-ok)" }}>
                <CheckCircle2 size={12} aria-hidden="true" />
                Sem sinal de atenção
              </span>
            )}
          </div>
        ) : null}
        <div className="pat-ab-detail-grid">
          <div className="pat-ab-detail-col">
            <span className="pat-ab-detail-label">Identificação</span>
            <DetailField label="Nome">{user.name}</DetailField>
            <DetailField label="E-mail">{user.email || "Não informado"}</DetailField>
            <DetailField label="Departamento">{departmentText}</DetailField>
            <DetailField label="Equipes">{teamText}</DetailField>
            <DetailField label="Criado em">{row.createdAt ? `${formatSpDateTime(row.createdAt).slice(0, 10)} · ${relativeDays(row.createdAt, now)}` : "—"}</DetailField>
          </div>
          <div className="pat-ab-detail-col">
            <span className="pat-ab-detail-label">Acesso</span>
            <DetailField label="Perfis">{profileRoles(user.roles).map(userRoleLabel).join(", ") || "Sem perfil"}</DetailField>
            {hasOrganizationView(user.roles) ? <DetailField label="Visão da organização">Ligada, só leitura</DetailField> : null}
            {personal.status === "error" ? (
              <DetailField label="Dados pessoais">Não foi possível conferir as pendências.</DetailField>
            ) : personal.pending.get(user.id) ? (
              <DetailField label="Dados pessoais">
                Faltam: {missingLabel(personal.pending.get(user.id)!)}. {deadlineSentence(personal.pending.get(user.id)!, now)}
              </DetailField>
            ) : null}
            <DetailField label="Situação">
              <StatusPill label={getUserStatusLabel(situation)} bg={tone.bg} fg={tone.fg} dot={tone.dot} sm />
            </DetailField>
            <DetailField label="Último acesso">
              {row.lastAccessAt
                ? `${formatLastAccess(row.lastAccessAt, now).full} · ${formatLastAccess(row.lastAccessAt, now).sub}`
                : row.recency === "nunca"
                  ? `Nunca acessou · cadastrado ${row.createdAt ? relativeDays(row.createdAt, now) : ""}`.trim()
                  : accessNote.charAt(0).toUpperCase() + accessNote.slice(1)}
            </DetailField>
            {user.status === "inactive" && row.sessions && row.sessions.length > 0 ? (
              <DetailField label="Atenção">
                <b style={{ color: "var(--tela-perigo)" }}>inativo com sessão ainda aberta</b>
              </DetailField>
            ) : null}
          </div>
          <div className="pat-ab-detail-col">
            {showPermits ? (
              <>
                <span className="pat-ab-detail-label">O que este acesso permite</span>
                <PermitsColumn user={user} matrix={matrix} definitions={rolesData.roles} state={matrixState} />
              </>
            ) : (
              <>
                <span className="pat-ab-detail-label">Sessões abertas</span>
                <SessionsList row={row} now={now} />
              </>
            )}
          </div>
        </div>
        {showPermits ? (
          <div className="pat-ab-detail-grid">
            <div className="pat-ab-detail-col">
              <span className="pat-ab-detail-label">Sessões abertas</span>
              <SessionsList row={row} now={now} />
            </div>
          </div>
        ) : null}
        <div className={appearance === "A" ? "pat-ab-detail-actions" : "pat-ab-detail-actions users-detail-actions"}>
          {canReadScreenAccess && activeContext?.tenantId ? (
            <button type="button" className="pat-btn" onClick={() => setScreenTarget({ id: user.id, tenantId: activeContext.tenantId })}>Acessos por tela</button>
          ) : null}
          {isTenantAdmin && activeContext?.tenantId && user.manageable === true ? (
            <button type="button" className="pat-btn" onClick={() => setExtrasTarget({ id: user.id, tenantId: activeContext.tenantId })}>
              Permissões extras
            </button>
          ) : null}
          {isTenantAdmin && activeContext && user.manageable !== false && rolesData.source === "api" ? (
            <button type="button" className="pat-btn" onClick={() => setWorkOrderTargetId({ id: user.id, tenantId: activeContext.tenantId })}>Inserir chamado</button>
          ) : null}
          {canManage && personal.pending.get(user.id)?.editavelSemLogin === true ? (
            <button type="button" className="pat-btn" onClick={() => setCompleting({ tenantId: activeContext?.tenantId, user })}>
              Completar dados
            </button>
          ) : null}
          {canManage && user.manageable !== false ? (
            <button type="button" className="pat-btn" disabled={userToRead?.id === user.id} onClick={() => openEdit(user)}>
              <Pencil size={14} aria-hidden="true" />
              Editar usuário
            </button>
          ) : null}
          {mayAdjustScope(user) ? (
            <button type="button" className="pat-btn" onClick={() => openEdit(user, true)}>
              Onde a pessoa trabalha
            </button>
          ) : null}
          {canManage && user.manageable === true && (situation === "invited" || situation === "expired") ? (
            <button type="button" className="pat-btn" onClick={() => setResendTarget({ tenantId: activeContext?.tenantId, user })}>
              <Mail size={14} aria-hidden="true" />
              Reenviar convite
            </button>
          ) : null}
          {canManage && user.manageable !== false ? (
            <button type="button" className="pat-btn" disabled={busyId === user.id} onClick={() => setPendingToggle(user)}>
              {user.status === "active" ? <Ban size={14} aria-hidden="true" /> : <RotateCcw size={14} aria-hidden="true" />}
              {user.status === "active" ? "Desativar acesso" : "Reativar acesso"}
            </button>
          ) : null}
          {canGrantLateEntry && activeContext && user.manageable !== false && session?.user.id.toLowerCase() !== user.id.toLowerCase() ? (
            <button type="button" className="pat-btn" onClick={() => { setNotice(null); setLateEntryTargetId({ id: user.id, tenantId: activeContext.tenantId }); }}>Liberar lançamento</button>
          ) : null}
          {canUseAsTowDriver && activeContext ? (
            <>
              <button type="button" className="pat-btn" disabled={user.status !== "active"} onClick={() => setTowTargetId({ id: user.id, context })}>
                <Truck size={14} aria-hidden="true" />
                Usar como guincheiro
              </button>
              {user.status !== "active" ? <span className="pat-ab-detail-note">Só um usuário ativo pode ser guincheiro.</span> : null}
            </>
          ) : null}
          {towDriverUnavailable ? (
            <>
              <span className="pat-ab-detail-note" role="status">Usar como guincheiro indisponível.</span>
              <Button type="button" variant="ghost" onClick={() => {
                if (towDriverScope.status === "unavailable") towDriverScope.retry();
                if (towDriverPatios.status === "unavailable") towDriverPatios.retry();
              }}>Tentar de novo</Button>
            </>
          ) : null}
          {canGrantView ? (
            <button type="button" className="pat-btn" aria-label={`Visão da organização de ${user.name}`} onClick={() => setViewTargetId(user.id)}>
              <Eye size={14} aria-hidden="true" />
              Visão da organização
            </button>
          ) : null}
          {canSeeAudit ? (
            <Link className="pat-btn" to={`/audit?actorId=${user.id}`}>
              <ScrollText size={14} aria-hidden="true" />
              Ver auditoria deste usuário
            </Link>
          ) : null}
          {!canManage && !canGrantView && !canSeeAudit && !canGrantLateEntry && !canUseAsTowDriver && !towDriverUnavailable ? <span className="pat-ab-detail-note">Seu perfil só consulta os usuários.</span> : null}
        </div>
        {lateEntryNotice && lateEntryNotice.text === notice && lateEntryNotice.id === user.id && lateEntryNotice.tenantId === activeContext?.tenantId ? (
          <div className="pat-banner pat-banner--info">
            <CheckCircle2 size={14} aria-hidden="true" />
            <span>{notice}</span>
          </div>
        ) : null}
      </div>
    );
  }

  function rowWithDetail(row: UserAccessRow) {
    const expanded = expandedId === row.user.id;
    const toggle = () => setExpandedId(expanded ? null : row.user.id);
    return (
      <Fragment key={row.user.id}>
        <tr
          className="pat-ab-row"
          tabIndex={0}
          aria-expanded={expanded}
          aria-label={`${row.user.name} · ${profileRoles(row.user.roles).map(userRoleLabel).join(", ") || "sem perfil"}${hasOrganizationView(row.user.roles) ? " · com a Visão da organização" : ""} · ${getUserStatusLabel(userSituation(row.user))}`}
          onClick={toggle}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              toggle();
            } else if (event.key === "Escape" && expanded) {
              setExpandedId(null);
            }
          }}
        >
          {cells(row).map((cell, index) => <td key={columns[index]}>{cell}</td>)}
          <td>
            <span className="pat-chevron-icon users-chevron">
              {expanded ? <ChevronUp size={15} aria-hidden="true" /> : <ChevronDown size={15} aria-hidden="true" />}
            </span>
          </td>
        </tr>
        {expanded ? <tr className="pat-ab-detail-row"><td colSpan={colSpan} className="pat-ab-detail-cell">{detail(row)}</td></tr> : null}
      </Fragment>
    );
  }

  let body: ReactNode;
  if (loading && items.length === 0) {
    body = [0, 1, 2, 3].map((index) => (
      <tr key={index} className="pat-ab-row" aria-hidden="true">
        <td colSpan={colSpan}>
          <div className="pat-skel" style={{ height: 12 }} />
        </td>
      </tr>
    ));
  } else if (!error && total === 0) {
    body = (
      <tr>
        <td colSpan={colSpan}>
          <StatePanel embedded tone="empty" title="Nenhum usuário encontrado" detail={hasFilters ? "Ajuste a busca ou os filtros para encontrar usuários." : "Cadastre o primeiro usuário para dar acesso à organização."} />
        </td>
      </tr>
    );
  } else if (appearance === "C") {
    body = ([...RECENCY_ORDER, "desconhecido"] as Recency[]).map((key) => {
      const group = pageRows.filter((row) => row.recency === key);
      if (group.length === 0) return null;
      const meta = GROUPS_C[key];
      return (
        <Fragment key={key}>
          <tr className="users-group-row">
            <td colSpan={colSpan} style={{ color: meta.fg }}>
              {meta.label}
              <span className="users-group-row__n" style={{ background: meta.bg, color: meta.fg }}>
                {group.length}
              </span>
              <small>{meta.note}</small>
            </td>
          </tr>
          {group.map(rowWithDetail)}
        </Fragment>
      );
    });
  } else {
    body = pageRows.map(rowWithDetail);
  }

  const header = HEADER[appearance];
  const countLabel = `${total !== rows.length ? `${total} de ${rows.length}` : rows.length} ${rows.length === 1 ? "usuário" : "usuários"}`;

  return (
    <div className={`users-appearance users-appearance--${appearance.toLowerCase()}`} data-aparencia={appearance} style={{ color: "var(--text-strong)" }}>
      <PageHeader
        kicker={header.kicker}
        title="Usuários"
        subtitle={header.subtitle}
        actions={
          <>
            {!forbidden ? (
              <button type="button" className="pat-btn" aria-expanded={filtersOpen} aria-controls="users-filters" onClick={() => setFiltersOpen((open) => !open)}>
                <SlidersHorizontal size={15} aria-hidden="true" /> Filtrar
              </button>
            ) : null}
            {canManage && !forbidden && (viewer?.assignableRoles.length ?? 0) > 0 ? (
              <button type="button" className="pat-btn pat-btn--primary" onClick={openCreate}>
                <Plus size={15} aria-hidden="true" />
                Novo usuário
              </button>
            ) : null}
          </>
        }
      />
      <SingleDesignNotice screenKey="usuarios" />

      {/* VOLTA A2 — §7: há dado na tela e a atualização em segundo plano falhou → a lista fica e a faixa diz a hora da
          última carga boa (componente da tela-modelo de OS). "Tentar novamente" refaz em segundo plano: se falhar de
          novo, a lista continua. 401/403 → "Acesso não permitido", sem dado. */}
      {stale ? <StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={() => void refresh(true)} /> : null}

      {!stale && forbidden ? (
        <StatePanel tone="forbidden" title="Acesso não permitido" detail={error} />
      ) : null}

      {!stale && !forbidden && error ? (
        <StatePanel tone="error" title="Não foi possível carregar os usuários." detail="Verifique a conexão e tente novamente." actions={<StatePanelAction label="Tentar novamente" onClick={() => void refresh()} />} />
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

      {appearance === "A" ? (
        kpiSkeleton ? (
          <UsersKpiSkeleton count={5} />
        ) : (
          <>
            <UsersKpisA {...panelProps} tenantHint={tenantHint} />
            <UsersCompositionA {...panelProps} />
          </>
        )
      ) : null}

      {appearance === "B" ? (
        kpiSkeleton ? (
          <UsersKpiSkeleton count={5} />
        ) : (
          <>
            <UsersKpisB {...panelProps} />
            <UsersAnalyticsB {...panelProps} />
            {model.total > 0 && matrixState !== "forbidden"
              ? <UsersMatrixC model={model} matrix={matrix ?? new Map()} state={matrixState} alvo={alvo} onAlvo={toggleAlvo} />
              : null}
          </>
        )
      ) : null}

      {appearance === "C" && !kpiSkeleton ? (
        <>
          <UsersHealthC {...panelProps} />
          {model.total > 0 ? <UsersMatrixC model={model} matrix={matrix ?? new Map()} state={matrixState} alvo={alvo} onAlvo={toggleAlvo} /> : null}
        </>
      ) : null}

      {filtersOpen && !forbidden ? (
        <div className="pat-filter-card" id="users-filters">
          <label className="ui-field">
            <span>Perfil de acesso</span>
            <select className="pat-select" value={roleFilter} onChange={(event) => { setRoleFilter(event.target.value); setPage(0); }}>
              <option value="all">Todos os perfis</option>
              {roleOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          {hasSecondFactorStatus ? (
            <label className="ui-field">
              <span>Segundo fator</span>
              <select className="pat-select" value={withoutSecondFactor ? "sem" : "todos"}
                onChange={(event) => { setWithoutSecondFactor(event.target.value === "sem"); setPage(0); }}>
                <option value="todos">Todos</option>
                <option value="sem">Sem segundo fator</option>
              </select>
            </label>
          ) : null}
        </div>
      ) : null}

      {/* Lista padronizada: linha de 1 altura sem botão; o clique abre um único detalhe logo abaixo. */}
      <div className={appearance === "A" ? "pat-table" : "pat-table users-table"}>
        <div className="pat-table__topbar">
          <span className="users-table__title">{appearance === "C" ? "Usuários pelo último acesso" : "Usuários da organização"}</span>
          <span className="pat-table__count">{countLabel}</span>
        </div>
        {!forbidden ? (
          <div className="pat-table__topbar">
            <div className="pat-os-tabs" role="group" aria-label="Situação dos usuários">
              {([{ key: null, label: "Todos" }, { key: "ativos", label: "Ativos" }, { key: "inativos", label: "Inativos" },
                { key: "admins", label: "Com acesso total" },
                ...(model.invites ? [{ key: "convites", label: "Convites" }] : [])]).map(({ key, label }) => (
                <button className={`pat-os-tab${alvo === key ? " pat-os-tab--active" : ""}`} key={label} type="button" aria-pressed={alvo === key}
                  onClick={() => toggleAlvo(key)}>{label}</button>
              ))}
            </div>
          </div>
        ) : null}
        <UsersFilterChips chips={chips} />
        {appearance === "A" && !loading && total > 0 ? (
          <DenseTable
            rows={pageRows}
            columns={denseColumns}
            keyForRow={(row) => row.user.id}
            sort={null}
            onSort={() => {}}
            onRowClick={(row) => setExpandedId((current) => current === row.user.id ? null : row.user.id)}
            expandedKey={expandedId}
            renderDetail={detail}
            cellTitle={(row, key) => key === "usuario" ? row.user.name : undefined}
          />
        ) : <table className={`pat-ab-table users-table--${appearance.toLowerCase()}`}>
          <thead>
            <tr>
              {columns.map((column) => (
                <th key={column}>{column}</th>
              ))}
              <th aria-label="Abrir detalhe" />
            </tr>
          </thead>
          <tbody>{body}</tbody>
        </table>}

        {appearance !== "C" && !loading && !error && total > 0 ? (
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

      {modalOpen && canManage && !forbidden && (!scopeModal || (editing && items.some((user) => user.id === editing.id && mayAdjustScope(user)))) ? (
        <UserFormModal
          key={`${editing?.id ?? "new"}:${scopeModal}`}
          canAdjustScope={editing ? mayAdjustScope(editing) : false}
          initialScopeOpen={scopeModal}
          user={editing}
          context={context}
          assignableRoles={viewer?.assignableRoles}
          wholeCompany={viewer?.wholeCompany}
          assignableScopeIds={viewer?.assignableScopeIds}
          onClose={closeModal}
          onSaved={(saved, temporaryPassword, invitationStatus) => {
            if (scopeModal) setNotice("Locais de trabalho atualizados.");
            closeModal();
            // B-SENHA-CONVITE (F4): a provisória só aparece com o envio desligado; nos demais resultados, o do convite.
            if (saved && invitationStatus && invitationStatus !== "disabled") setInvited({ tenantId: activeContext?.tenantId, user: saved, status: invitationStatus, resending: false });
            else if (saved && temporaryPassword) setRevealed({ opening: ++windowOpenings.current, userName: saved.name, temporaryPassword });
            void refresh();
          }}
          onRequestAccessGrant={(draft) => {
            closeModal();
            setGrantDraft({ ...draft, opening: ++windowOpenings.current });
          }}
        />
      ) : null}

      {grantDraft ? (
        <AccessGrantDialog
          key={grantDraft.opening}
          email={grantDraft.email}
          initialName={grantDraft.name}
          context={context}
          wholeCompany={viewer?.wholeCompany}
          onClose={() => setGrantDraft(null)}
          onGranted={(granted) => {
            setGrantDraft(null);
            setNotice(`${granted?.name ?? "O login"} agora tem acesso a este pátio, com a senha que já usa.`);
            void refresh();
          }}
        />
      ) : null}

      {invitation && !invitation.resending ? (
        <InvitationResultDialog
          outcome={interpretCreationInvitation(invitation.status, invitation.user.email)}
          onResend={() => setInvited({ ...invitation, resending: true })}
          onClose={() => setInvited(null)}
        />
      ) : null}
      {invitation?.resending ? <ResendInvitationFlow key={invitation.user.id} user={invitation.user} context={context} onClose={() => setInvited(null)} /> : null}

      {completing && completingPending?.editavelSemLogin ? (
        <CompletePersonalDataDialog
          key={`${completing.tenantId}:${completing.user.id}`}
          user={completing.user}
          pending={completingPending}
          context={context}
          onClose={() => setCompleting(null)}
          onSaved={() => {
            setCompleting(null);
            setNotice("Dados pessoais salvos.");
            void personal.reload();
          }}
        />
      ) : null}
      {resendTarget && resendTarget.tenantId === activeContext?.tenantId ? (
        <ResendInvitationFlow key={`${resendTarget.tenantId}:${resendTarget.user.id}`} user={resendTarget.user} context={context} onClose={() => setResendTarget(null)} onSent={() => void refresh(true)} />
      ) : null}

      {revealed ? <TemporaryPasswordDialog key={revealed.opening} userName={revealed.userName} temporaryPassword={revealed.temporaryPassword} onClose={() => setRevealed(null)} /> : null}

      {screenUser ? <UserScreenAccessDialog key={`${activeContext?.tenantId}:${screenUser.id}`} user={screenUser} context={context} canAdjust={screenUser.manageable === true} onClose={() => setScreenTarget(null)} /> : null}
      {extrasUser && activeContext ? (
        <PermissoesExtrasDialog key={`${activeContext.tenantId}:${extrasUser.id}`} user={extrasUser} context={context}
          onClose={() => setExtrasTarget(null)} />
      ) : null}
      {workOrderTarget && activeContext && isTenantAdmin && rolesData.source === "api" ? (
        <WorkOrderCreateGrantDialog key={`${activeContext.tenantId}:${workOrderTarget.id}`} user={workOrderTarget} context={context}
          baseAllowed={rolesData.roles.some((definition) => workOrderTarget.roles.includes(definition.role) && definition.permissions.includes("work_orders:create"))}
          onClose={() => setWorkOrderTargetId(null)} />
      ) : null}

      {lateEntryTarget && activeContext && canGrantLateEntry ? (
        <LateEntryGrantDialog key={`${activeContext.tenantId}:${lateEntryTarget.id}`} user={lateEntryTarget} context={context}
          onClose={() => setLateEntryTargetId(null)}
          onGranted={() => {
            const text = `Lançamento liberado para ${lateEntryTarget.name}. Vale somente hoje.`;
            setLateEntryTargetId(null);
            setNotice(text);
            setLateEntryNotice({ id: lateEntryTarget.id, tenantId: activeContext.tenantId, text });
          }} />
      ) : null}

      {towTarget && activeContext && canUseAsTowDriver ? (
        <UserAsTowDriverDialog key={`${activeContext.tenantId}:${towTarget.id}`} user={towTarget} context={context} mayRequestVehicles={mayRequestTowDriverEquipment} onCatalogDenied={denyTowDriverCatalogs}
          onClose={() => setTowTargetId(null)} onLinked={() => { setTowTargetId(null); if (can("tow_drivers:read")) navigate("/cadastros/guincheiros"); else setNotice("Guincheiro registrado com sucesso."); }} />
      ) : null}

      {viewTarget ? (
        <Modal title="Visão da organização" size="lg" open onClose={() => setViewTargetId(null)}>
          <div style={{ display: "flex", alignItems: "center", gap: 11, minWidth: 0, marginBottom: 12 }}>
            <InitialsAvatar name={viewTarget.name} size={34} />
            <span style={{ minWidth: 0 }}>
              <span className="pat-cell-main">{viewTarget.name}</span>
              {viewTarget.email ? <span className="pat-cell-sub">{viewTarget.email}</span> : null}
            </span>
          </div>
          <OrganizationViewControl
            key={viewTarget.id}
            user={viewTarget}
            context={context}
            isSelf={session?.user?.id === viewTarget.id}
            stale={stale}
            onSaved={(saved, granted) => {
              setSavedUsers((current) => ({ ...current, [saved.id]: saved }));
              setNotice(`Visão da organização ${granted ? "dada a" : "retirada de"} ${saved.name}. Vale a partir do próximo clique.`);
            }}
          />
          <footer style={{ display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" }}>
            <Button type="button" variant="ghost" onClick={() => setViewTargetId(null)}>
              Fechar
            </Button>
          </footer>
        </Modal>
      ) : null}

      {pendingToggle ? (
        <Modal title={pendingToggle.status === "active" ? "Desativar usuário" : "Ativar usuário"} open onClose={() => setPendingToggle(null)}>
          <p>
            {pendingToggle.status === "active"
              ? `Desativar o acesso de ${pendingToggle.name}? A pessoa deixa de entrar na organização até ser reativada.`
              : `Reativar o acesso de ${pendingToggle.name}?`}
          </p>
          <footer style={{ display: "flex", justifyContent: "flex-end", gap: "var(--space-8)", marginTop: "var(--space-16)" }}>
            <Button type="button" variant="ghost" onClick={() => setPendingToggle(null)} disabled={busyId === pendingToggle.id}>
              Cancelar
            </Button>
            <Button type="button" variant={pendingToggle.status === "active" ? "danger" : "primary"} disabled={busyId === pendingToggle.id} onClick={() => void confirmToggle()}>
              {busyId === pendingToggle.id ? "Salvando…" : pendingToggle.status === "active" ? "Desativar" : "Ativar"}
            </Button>
          </footer>
        </Modal>
      ) : null}
    </div>
  );
}

export default UsersPage;
