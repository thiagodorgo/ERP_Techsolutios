import type { AccessView, SessionView } from "../sessions/sessions.types";
import { profileRoles, userRoleLabel, userSituation, USER_ROLE_OPTIONS } from "./users.adapter";
import type { RoleDefinition, User } from "./users.types";

/**
 * B-LEG-M11-06 — números, filtros e matriz das três aparências de Usuários
 * (referência aprovada `docs/claude-code-handoff/screen-refs/usuarios-3opcoes.reference.html`).
 *
 * Só conta o que o servidor devolveu: `/users` (cadastro), `/sessions/access-history` (último login por
 * usuário; o servidor rotula com o e-mail, ou o nome, e a junção é por ele), `/sessions` (sessões abertas)
 * e `/roles` (definição de cada perfil). Sem a permissão de uma dessas rotas, o número que depende dela é
 * `null` ("—" na tela), nunca zero nem estimado. O que a referência marca "falta no backend" (entradas
 * por dia e por hora, tentativas recusadas, duas etapas, convites) não existe aqui.
 */

const DAY_MS = 86_400_000;
const SP_TZ = "America/Sao_Paulo";

const SP_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: SP_TZ, year: "numeric", month: "2-digit", day: "2-digit" });
const SP_HM = new Intl.DateTimeFormat("pt-BR", { timeZone: SP_TZ, hour: "2-digit", minute: "2-digit", hour12: false });
const SP_DM = new Intl.DateTimeFormat("pt-BR", { timeZone: SP_TZ, day: "2-digit", month: "2-digit" });
const SP_DATE = new Intl.DateTimeFormat("pt-BR", { timeZone: SP_TZ, day: "2-digit", month: "2-digit", year: "numeric" });
const MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

/** Papéis com acesso total (mesma régua da tela de hoje). */
export const ADMIN_ROLES: ReadonlySet<string> = new Set(["tenant_admin", "super_admin", "platform_admin"]);

/** Ordem e tons dos perfis (UsersPage de hoje + referência aprovada). */
export const PROFILE_ORDER: readonly string[] = USER_ROLE_OPTIONS.map((option) => option.value);
export const PROFILE_TONE: Readonly<Record<string, { bg: string; fg: string; color: string }>> = {
  tenant_admin: { bg: "var(--tela-roxo-fundo-2)", fg: "var(--tela-roxo)", color: "var(--tela-roxo)" },
  manager: { bg: "var(--tela-info-fundo)", fg: "var(--tela-info)", color: "var(--tela-info)" },
  operator: { bg: "var(--tela-ceu-fundo)", fg: "var(--tela-ceu)", color: "var(--tela-ceu)" },
  field_dispatcher: { bg: "var(--tela-ok-fundo)", fg: "var(--tela-ok)", color: "var(--tela-ceu-vivo)" },
  field_technician: { bg: "var(--tela-ok-fundo)", fg: "var(--tela-ok)", color: "var(--tela-ok)" },
  finance: { bg: "var(--tela-ok-fundo)", fg: "var(--tela-ok)", color: "var(--tela-ok-vivo)" },
  inventory: { bg: "var(--tela-aviso-fundo)", fg: "var(--tela-aviso)", color: "var(--tela-aviso)" },
  auditor: { bg: "var(--tela-neutro-fundo)", fg: "var(--tela-texto-2)", color: "var(--tela-texto-2)" },
  support: { bg: "var(--tela-info-fundo)", fg: "var(--tela-info)", color: "var(--tela-texto-4)" },
};
const DEFAULT_TONE = { bg: "var(--tela-neutro-fundo)", fg: "var(--tela-texto-2)", color: "var(--tela-texto-3)" };
export function profileTone(role: string) {
  return PROFILE_TONE[role.trim().toLowerCase()] ?? DEFAULT_TONE;
}

// ── Recência do último acesso ────────────────────────────────────────────────
export type Recency = "hoje" | "7d" | "30d" | "dormente" | "nunca" | "inativo" | "desconhecido";
export const RECENCY_ORDER: readonly Recency[] = ["hoje", "7d", "30d", "dormente", "nunca", "inativo"];
export const RECENCY_META: Readonly<Record<Recency, { label: string; color: string }>> = {
  hoje: { label: "Hoje", color: "var(--tela-ok-vivo)" },
  "7d": { label: "1 a 7 dias", color: "var(--tela-info)" },
  "30d": { label: "8 a 30 dias", color: "var(--tela-aviso-vivo)" },
  dormente: { label: "Mais de 30 dias", color: "var(--tela-perigo-marca)" },
  nunca: { label: "Nunca acessou", color: "var(--tela-roxo)" },
  inativo: { label: "Inativos", color: "var(--tela-texto-4)" },
  desconhecido: { label: "Último acesso indisponível", color: "var(--tela-fio-forte)" },
};

function spDayIndex(date: Date): number {
  const [y, m, d] = SP_DAY.format(date).split("-").map(Number);
  return Date.UTC(y, m - 1, d) / DAY_MS;
}

/** Dias de calendário (fuso de São Paulo) entre `date` e `now`; nunca negativo. */
export function calendarDaysAgo(date: Date, now: Date): number {
  return Math.max(0, spDayIndex(now) - spDayIndex(date));
}

function toDate(iso: string | undefined | null): Date | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function relativeDays(date: Date, now: Date): string {
  const days = calendarDaysAgo(date, now);
  if (days === 0) return "hoje";
  if (days === 1) return "há 1 dia";
  if (days < 30) return `há ${days} dias`;
  const months = Math.floor(days / 30);
  if (months < 12) return months === 1 ? "há 1 mês" : `há ${months} meses`;
  const years = Math.floor(days / 365);
  return years <= 1 ? "há 1 ano" : `há ${years} anos`;
}

export function relativeMinutes(date: Date, now: Date): string {
  const minutes = Math.max(0, Math.round((now.getTime() - date.getTime()) / 60_000));
  if (minutes < 1) return "agora";
  if (minutes < 60) return `há ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `há ${hours} h`;
  return relativeDays(date, now);
}

/** Data e hora no fuso de São Paulo: "28/08/2026 06:10". */
export function formatSpDateTime(date: Date): string {
  return `${SP_DATE.format(date)} ${SP_HM.format(date)}`;
}

/** "Hoje, 08:05" + "há 2 h"; ou "28/08 06:10" + "há 1 mês". */
export function formatLastAccess(date: Date, now: Date): { main: string; sub: string; full: string } {
  const today = calendarDaysAgo(date, now) === 0;
  return {
    main: today ? `Hoje, ${SP_HM.format(date)}` : `${SP_DM.format(date)} ${SP_HM.format(date)}`,
    sub: today ? relativeMinutes(date, now) : relativeDays(date, now),
    full: formatSpDateTime(date),
  };
}

// ── Junção cadastro × acessos × sessões ──────────────────────────────────────
export type UserAccessRow = {
  readonly user: User;
  /** Último login; `null` = sem registro (só tem sentido quando o histórico está disponível). */
  readonly lastAccessAt: Date | null;
  /** Sessões abertas; `null` = o perfil de quem vê não lê as sessões. */
  readonly sessions: readonly SessionView[] | null;
  readonly recency: Recency;
  readonly createdAt: Date | null;
  readonly isAdmin: boolean;
};

export type AccessSources = {
  /** `null` = o histórico de acessos não está disponível (sem permissão, demonstração ou falha). */
  readonly accesses: readonly AccessView[] | null;
  /** `null` = as sessões não estão disponíveis. */
  readonly sessions: readonly SessionView[] | null;
};

const normalizeKey = (value: string | undefined | null) => (value ?? "").trim().toLowerCase();

export function isAdminUser(user: User): boolean {
  return user.roles.some((role) => ADMIN_ROLES.has(role.trim().toLowerCase()));
}

function recencyOf(user: User, last: Date | null, accessKnown: boolean, now: Date): Recency {
  if (user.status === "inactive") return "inativo";
  if (!accessKnown) return "desconhecido";
  if (!last) return "nunca";
  const days = calendarDaysAgo(last, now);
  if (days === 0) return "hoje";
  if (days <= 7) return "7d";
  if (days <= 30) return "30d";
  return "dormente";
}

/**
 * O servidor rotula acessos e sessões com o e-mail do usuário (ou o nome, se não houver e-mail —
 * `session-admin.service.ts`): a junção é pelo e-mail e, sem ele, pelo nome.
 */
export function joinUserAccess(users: readonly User[], sources: AccessSources, now: Date): UserAccessRow[] {
  const lastByLabel = new Map<string, Date>();
  for (const access of sources.accesses ?? []) {
    const date = toDate(access.lastAccessAt);
    const key = normalizeKey(access.userLabel);
    if (!date || !key) continue;
    const prev = lastByLabel.get(key);
    if (!prev || date > prev) lastByLabel.set(key, date);
  }
  const sessionsByLabel = new Map<string, SessionView[]>();
  for (const session of sources.sessions ?? []) {
    if (session.status !== "active") continue;
    const key = normalizeKey(session.userLabel);
    if (!key) continue;
    sessionsByLabel.set(key, [...(sessionsByLabel.get(key) ?? []), session]);
  }
  const accessKnown = sources.accesses !== null;
  return users.map((user) => {
    const keys = [normalizeKey(user.email), normalizeKey(user.name)].filter(Boolean);
    const last = keys.map((key) => lastByLabel.get(key)).find((value): value is Date => Boolean(value)) ?? null;
    const sessions =
      sources.sessions === null ? null : keys.map((key) => sessionsByLabel.get(key)).find((value): value is SessionView[] => Boolean(value)) ?? [];
    return {
      user,
      lastAccessAt: last,
      sessions,
      recency: recencyOf(user, last, accessKnown, now),
      createdAt: toDate(user.createdAt),
      isAdmin: isAdminUser(user),
    };
  });
}

// ── Filtros: todo indicador, barra, coluna, cartão e célula filtra a mesma lista ─
export type UserFilter = { readonly key: string; readonly label: string; readonly test: (row: UserAccessRow) => boolean };

const hasOpenInvitation = (user: User) => {
  const situation = userSituation(user);
  return situation === "invited" || situation === "expired";
};
const daysSinceCreated = (row: UserAccessRow, now: Date) => (row.createdAt ? calendarDaysAgo(row.createdAt, now) : 0);
// A "Visão da organização" é concessão, não perfil: fora da conta de perfis e dos gráficos por perfil.
const distinctRoles = (user: User) => new Set(profileRoles(user.roles).map((role) => role.trim()).filter(Boolean));

function simpleFilter(key: string, now: Date): Omit<UserFilter, "key"> | null {
  switch (key) {
    case "ativos":
      return { label: "Situação: Ativos", test: (row) => userSituation(row.user) === "active" };
    case "convites":
      return { label: "Convites a resolver", test: (row) => hasOpenInvitation(row.user) };
    case "inativos":
      return { label: "Situação: Inativos", test: (row) => row.user.status === "inactive" };
    case "admins":
      return { label: "Com acesso total", test: (row) => row.isAdmin };
    case "nunca":
      return { label: "Último acesso: nunca acessaram", test: (row) => row.recency === "nunca" };
    case "hoje":
      return { label: "Último acesso: hoje", test: (row) => row.recency === "hoje" };
    case "semana":
      return { label: "Último acesso: nos últimos 7 dias", test: (row) => row.recency === "hoje" || row.recency === "7d" };
    case "dormentes":
      return { label: "Ativos sem acesso há mais de 30 dias", test: (row) => row.recency === "dormente" };
    case "comsessao":
      return { label: "Com sessão aberta", test: (row) => Boolean(row.sessions && row.sessions.length > 0) };
    case "inativo-sessao":
      return { label: "Inativos com sessão aberta", test: (row) => row.user.status === "inactive" && Boolean(row.sessions && row.sessions.length > 0) };
    case "admin-dormente":
      return {
        label: "Acesso total sem uso há mais de 30 dias",
        test: (row) =>
          row.isAdmin &&
          row.user.status === "active" &&
          row.recency !== "desconhecido" &&
          (!row.lastAccessAt || calendarDaysAgo(row.lastAccessAt, now) > 30),
      };
    case "sem-primeiro":
      return { label: "Cadastrados há 7 dias ou mais sem primeiro acesso", test: (row) => row.recency === "nunca" && daysSinceCreated(row, now) >= 7 };
    case "multi":
      return { label: "Com mais de um perfil", test: (row) => distinctRoles(row.user).size > 1 };
    case "novos":
      return { label: "Cadastrados nos últimos 30 dias", test: (row) => Boolean(row.createdAt) && daysSinceCreated(row, now) <= 30 };
    default:
      return null;
  }
}

function matchesFilter(key: string, row: UserAccessRow, now: Date): boolean {
  return simpleFilter(key, now)?.test(row) ?? false;
}

// ── Contagens das três aparências ─────────────────────────────────────────────
export type ProfileCount = { readonly key: string; readonly label: string; readonly count: number; readonly active: number; readonly invites: number; readonly color: string };
export type RecencyCount = { readonly key: Recency; readonly label: string; readonly count: number; readonly color: string };
export type MonthCount = { readonly key: string; readonly label: string; readonly count: number; readonly cumulative: number };

export type UsersAccessModel = {
  readonly accessKnown: boolean;
  readonly sessionsKnown: boolean;
  readonly total: number;
  readonly active: number;
  readonly inactive: number;
  /** Convite pendente ou vencido (sem senha criada); `invitesExpired` é a parte vencida. */
  readonly invites: number;
  readonly invitesExpired: number;
  readonly admins: number;
  readonly createdLast30Days: number;
  readonly multipleProfiles: number;
  /** Dependem do histórico de acessos: `null` quando ele não está disponível. */
  readonly today: number | null;
  readonly last7Days: number | null;
  readonly dormant: number | null;
  readonly never: number | null;
  readonly neverOver7Days: number | null;
  readonly adminDormant: number | null;
  /** Dependem das sessões: `null` quando elas não estão disponíveis. */
  readonly openSessions: number | null;
  readonly usersWithSession: number | null;
  readonly inactiveWithSession: number | null;
  readonly profiles: readonly ProfileCount[];
  readonly recency: readonly RecencyCount[];
  readonly months: readonly MonthCount[];
};

function monthKey(date: Date): string {
  return SP_DAY.format(date).slice(0, 7);
}

/** Os 12 meses que terminam no mês corrente (fuso de São Paulo). */
export function lastTwelveMonths(now: Date): { key: string; label: string }[] {
  const [y, m] = SP_DAY.format(now).split("-").map(Number);
  const out: { key: string; label: string }[] = [];
  for (let k = 11; k >= 0; k -= 1) {
    const index = y * 12 + (m - 1) - k;
    const year = Math.floor(index / 12);
    const month = index % 12;
    out.push({ key: `${year}-${String(month + 1).padStart(2, "0")}`, label: `${MONTHS[month]}/${String(year).slice(2)}` });
  }
  return out;
}

export function buildUsersAccessModel(rows: readonly UserAccessRow[], sources: AccessSources, now: Date): UsersAccessModel {
  const accessKnown = sources.accesses !== null;
  const sessionsKnown = sources.sessions !== null;
  let active = 0;
  let inactive = 0;
  let invites = 0;
  let invitesExpired = 0;
  let admins = 0;
  let createdLast30Days = 0;
  let multipleProfiles = 0;
  let today = 0;
  let last7Days = 0;
  let dormant = 0;
  let never = 0;
  let neverOver7Days = 0;
  let adminDormant = 0;
  let openSessions = 0;
  let usersWithSession = 0;
  let inactiveWithSession = 0;
  const profileMap = new Map<string, { count: number; active: number; invites: number }>();
  const recencyMap = new Map<Recency, number>();
  const monthMap = new Map<string, number>();
  const months = lastTwelveMonths(now);
  let beforeWindow = 0;

  for (const row of rows) {
    const { user } = row;
    const situation = userSituation(user);
    if (situation === "active") active += 1;
    else if (situation === "inactive") inactive += 1;
    if (hasOpenInvitation(user)) invites += 1;
    if (situation === "expired") invitesExpired += 1;
    if (row.isAdmin) admins += 1;
    if (matchesFilter("novos", row, now)) createdLast30Days += 1;
    const roles = distinctRoles(user);
    if (roles.size > 1) multipleProfiles += 1;
    for (const role of roles) {
      const entry = profileMap.get(role) ?? { count: 0, active: 0, invites: 0 };
      entry.count += 1;
      // Quem tem convite a resolver não é ativo nem inativo: tem o próprio trecho na barra por perfil.
      if (situation === "active") entry.active += 1;
      else if (hasOpenInvitation(user)) entry.invites += 1;
      profileMap.set(role, entry);
    }
    recencyMap.set(row.recency, (recencyMap.get(row.recency) ?? 0) + 1);
    if (row.recency === "hoje") today += 1;
    if (row.recency === "hoje" || row.recency === "7d") last7Days += 1;
    if (row.recency === "dormente") dormant += 1;
    if (row.recency === "nunca") never += 1;
    if (matchesFilter("sem-primeiro", row, now)) neverOver7Days += 1;
    if (matchesFilter("admin-dormente", row, now)) adminDormant += 1;
    if (row.sessions) {
      openSessions += row.sessions.length;
      if (row.sessions.length > 0) usersWithSession += 1;
      if (user.status === "inactive" && row.sessions.length > 0) inactiveWithSession += 1;
    }
    if (row.createdAt) {
      const key = monthKey(row.createdAt);
      if (key < months[0].key) beforeWindow += 1;
      else monthMap.set(key, (monthMap.get(key) ?? 0) + 1);
    }
  }

  let cumulative = beforeWindow;
  return {
    accessKnown,
    sessionsKnown,
    total: rows.length,
    active,
    inactive,
    invites,
    invitesExpired,
    admins,
    createdLast30Days,
    multipleProfiles,
    today: accessKnown ? today : null,
    last7Days: accessKnown ? last7Days : null,
    dormant: accessKnown ? dormant : null,
    never: accessKnown ? never : null,
    neverOver7Days: accessKnown ? neverOver7Days : null,
    adminDormant: accessKnown ? adminDormant : null,
    openSessions: sessionsKnown ? openSessions : null,
    usersWithSession: sessionsKnown ? usersWithSession : null,
    inactiveWithSession: sessionsKnown ? inactiveWithSession : null,
    profiles: [...profileMap.entries()]
      .map(([key, value]) => ({ key, label: userRoleLabel(key), count: value.count, active: value.active, invites: value.invites, color: profileTone(key).color }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "pt-BR")),
    recency: (accessKnown ? RECENCY_ORDER : (["inativo", "desconhecido"] as const)).map((key) => ({
      key,
      label: RECENCY_META[key].label,
      count: recencyMap.get(key) ?? 0,
      color: RECENCY_META[key].color,
    })),
    months: months.map((month) => {
      const count = monthMap.get(month.key) ?? 0;
      cumulative += count;
      return { key: month.key, label: month.label, count, cumulative };
    }),
  };
}

// ── Sinais de atenção (aparência C) ───────────────────────────────────────────
export type AttentionSignal = { readonly label: string; readonly bg: string; readonly fg: string };

export function attentionSignals(row: UserAccessRow, now: Date): AttentionSignal[] {
  const out: AttentionSignal[] = [];
  const { user } = row;
  if (user.status === "inactive" && row.sessions && row.sessions.length > 0) out.push({ label: "Inativo com sessão aberta", bg: "var(--tela-perigo-fundo-2)", fg: "var(--tela-perigo)" });
  if (user.status === "active" && row.recency !== "desconhecido") {
    const days = row.lastAccessAt ? calendarDaysAgo(row.lastAccessAt, now) : null;
    if (row.isAdmin && days !== null && days > 30) out.push({ label: `Acesso total sem uso há ${days} dias`, bg: "var(--tela-perigo-fundo-2)", fg: "var(--tela-perigo)" });
    else if (row.recency === "dormente" && days !== null) out.push({ label: `Sem acesso há ${days} dias`, bg: "var(--tela-aviso-fundo-2)", fg: "var(--tela-aviso)" });
    if (row.recency === "nunca") {
      const created = daysSinceCreated(row, now);
      out.push(
        created >= 7
          ? { label: `Sem primeiro acesso há ${created} dias`, bg: "var(--tela-aviso-fundo-2)", fg: "var(--tela-aviso)" }
          : { label: "Aguardando primeiro acesso", bg: "var(--tela-info-fundo)", fg: "var(--tela-info-forte)" },
      );
    }
  }
  const roles = distinctRoles(user);
  if (roles.size > 1) out.push({ label: `${roles.size} perfis`, bg: "var(--tela-info-fundo)", fg: "var(--tela-info-forte)" });
  return out;
}

// ── Matriz perfil × módulo (aparência C), a partir de GET /roles ──────────────
export type AccessLevel = "total" | "altera" | "consulta" | "nenhum";
export const ACCESS_LEVEL_LABEL: Readonly<Record<AccessLevel, string>> = { total: "Total", altera: "Altera", consulta: "Consulta", nenhum: "—" };
const LEVEL_WEIGHT: Readonly<Record<AccessLevel, number>> = { total: 3, altera: 2, consulta: 1, nenhum: 0 };

/** Módulos da matriz e os prefixos de permissão (catálogo do servidor) que cada um reúne. */
export const ACCESS_MODULES: readonly { readonly key: string; readonly label: string; readonly prefixes: readonly string[] }[] = [
  { key: "os", label: "Ordens de serviço", prefixes: ["os", "work_orders", "work_order_financials", "service_quotes", "checklist_runs"] },
  { key: "despacho", label: "Despacho", prefixes: ["field_dispatch", "field_location", "field_operator", "operator_profiles"] },
  {
    key: "frota",
    label: "Frota",
    prefixes: ["vehicles", "vehicle_types", "vehicle_identity", "fuel_logs", "maintenance_orders", "fines", "insurance_policies", "damages", "telemetry"],
  },
  {
    key: "cadastros",
    label: "Cadastros",
    prefixes: ["customers", "parties", "suppliers", "branches", "teams", "tags", "pois", "service_catalog", "price_tables", "geographic", "holidays", "jurisdiction", "document_types"],
  },
  {
    key: "financeiro",
    label: "Financeiro",
    prefixes: [
      "finance", "financial_accounts", "financial_categories", "financial_entries", "financial_institutions", "financial_period", "financial_titles",
      "cheques", "charging", "invoices", "payments", "billing", "cost_centers", "fiscal_documents", "commissions", "expense_report", "expense_policy",
      "expense_audit", "expense_receipt", "expense_sync", "professional_statements",
    ],
  },
  { key: "patios", label: "Pátios", prefixes: ["impound", "impound_payments", "yard", "release", "auction", "tariffs", "authority_credentials", "late_entry"] },
  { key: "estoque", label: "Estoque", prefixes: ["inventory", "inventory_items", "stock_movements", "cycle_counts", "purchase_orders"] },
  { key: "usuarios", label: "Usuários", prefixes: ["users", "roles"] },
  { key: "auditoria", label: "Auditoria", prefixes: ["audit"] },
  { key: "sessoes", label: "Sessões", prefixes: ["sessions"] },
  { key: "config", label: "Configurações", prefixes: ["tenant", "tenant_settings", "tenant_checklists", "notifications"] },
];

const permissionPrefix = (permission: string) => permission.trim().toLowerCase().split(/[.:]/)[0] ?? "";

/** Verbo de leitura: o último segmento começa com `read` (read, read_own…) ou é `history`. */
export function isReadPermission(permission: string): boolean {
  const verb = permission.trim().toLowerCase().split(/[.:]/).pop() ?? "";
  return verb.startsWith("read") || verb === "history";
}

export type RoleModuleMatrix = ReadonlyMap<string, Readonly<Record<string, AccessLevel>>>;

function moduleOf(permission: string): string | undefined {
  const prefix = permissionPrefix(permission);
  return ACCESS_MODULES.find((module) => module.prefixes.includes(prefix))?.key;
}

/**
 * Perfis de PLATAFORMA (a autoridade vem da plataforma, não da organização; o servidor nunca os deixa atribuir por
 * organização). Ficam FORA da matriz e do denominador do "Total" da organização; a ficha os explica à parte.
 */
export const PLATFORM_PROFILE_KEYS: ReadonlySet<string> = new Set(["super_admin", "platform_admin"]);

const normalizeRoleKey = (role: string) => role.trim().toLowerCase();

/**
 * Nível de cada perfil em cada módulo, só pelas permissões que GET /roles devolve:
 * Total = todas as permissões do módulo que algum perfil da organização tem, e ao menos uma altera;
 * Altera = ao menos uma permissão que não é de leitura; Consulta = só leitura; — = nenhuma.
 *
 * B-LEG-M11-06 (VOLTA A1): entram TODOS os perfis da organização que o servidor devolveu (os do formulário, mas também
 * `technician`, `viewer` e os perfis fixos do sistema antigo); `PROFILE_ORDER` só ordena a exibição, nunca elimina
 * perfil. Perfil de plataforma fica fora (ver `PLATFORM_PROFILE_KEYS`).
 */
export function buildRoleModuleMatrix(definitions: readonly RoleDefinition[]): RoleModuleMatrix {
  const orgRoles = definitions.filter((definition) => !PLATFORM_PROFILE_KEYS.has(normalizeRoleKey(definition.role)));
  const union = new Map<string, Set<string>>(ACCESS_MODULES.map((module) => [module.key, new Set<string>()]));
  for (const definition of orgRoles) {
    for (const permission of definition.permissions) {
      const key = moduleOf(permission);
      if (key) union.get(key)?.add(permission.trim().toLowerCase());
    }
  }
  const matrix = new Map<string, Record<string, AccessLevel>>();
  for (const definition of orgRoles) {
    const own = new Map<string, Set<string>>();
    for (const permission of definition.permissions) {
      const key = moduleOf(permission);
      if (!key) continue;
      own.set(key, (own.get(key) ?? new Set<string>()).add(permission.trim().toLowerCase()));
    }
    const levels: Record<string, AccessLevel> = {};
    for (const module of ACCESS_MODULES) {
      const mine = own.get(module.key);
      const all = union.get(module.key) ?? new Set<string>();
      if (!mine || mine.size === 0) {
        levels[module.key] = "nenhum";
        continue;
      }
      const writes = [...mine].some((permission) => !isReadPermission(permission));
      const hasAll = [...all].every((permission) => mine.has(permission));
      levels[module.key] = writes ? (hasAll ? "total" : "altera") : "consulta";
    }
    matrix.set(normalizeRoleKey(definition.role), levels);
  }
  return matrix;
}

/**
 * O maior nível do usuário no módulo, somando os perfis dele cuja definição o servidor devolveu.
 * B-LEG-M11-06 (VOLTA A1): perfil SEM definição não vira "nenhum". Se nenhum perfil conhecido dá acesso ao módulo e
 * algum perfil do usuário é desconhecido, o nível é `null` (indisponível), nunca "sem acesso".
 */
export function userModuleLevel(user: User, moduleKey: string, matrix: RoleModuleMatrix): AccessLevel | null {
  let best: AccessLevel = "nenhum";
  let unknown = false;
  for (const role of profileRoles(user.roles)) {
    const levels = matrix.get(normalizeRoleKey(role));
    if (!levels) {
      unknown = true;
      continue;
    }
    const level = levels[moduleKey] ?? "nenhum";
    if (LEVEL_WEIGHT[level] > LEVEL_WEIGHT[best]) best = level;
  }
  return best === "nenhum" && unknown ? null : best;
}

/** O que a ficha do usuário pode afirmar sobre o acesso dele, separando o conhecido do que não veio do servidor. */
export type UserAccessExplanation = {
  /** Módulos em que algum perfil conhecido altera (ou tem tudo). */
  readonly changes: readonly string[];
  /** Módulos em que os perfis conhecidos só consultam. */
  readonly reads: readonly string[];
  /** Perfis do usuário que são de plataforma (explicados à parte, fora da matriz da organização). */
  readonly platformRoles: readonly string[];
  /** Perfis do usuário da organização cuja definição não veio de GET /roles: o resumo fica incompleto. */
  readonly unknownRoles: readonly string[];
  /** Quantos perfis do usuário têm definição conhecida. */
  readonly knownRoles: number;
  /** Permissões dos perfis conhecidos que não caem em nenhum módulo da matriz (painel, relatórios, telas…). */
  readonly otherPermissions: number;
};

export function explainUserAccess(user: User, matrix: RoleModuleMatrix, definitions: readonly RoleDefinition[]): UserAccessExplanation {
  const roles = [...new Set(profileRoles(user.roles).map(normalizeRoleKey))];
  const platformRoles = roles.filter((role) => PLATFORM_PROFILE_KEYS.has(role));
  const orgRoles = roles.filter((role) => !PLATFORM_PROFILE_KEYS.has(role));
  const known = orgRoles.filter((role) => matrix.has(role));
  const unknownRoles = orgRoles.filter((role) => !matrix.has(role));
  const changes: string[] = [];
  const reads: string[] = [];
  for (const module of ACCESS_MODULES) {
    let best: AccessLevel = "nenhum";
    for (const role of known) {
      const level = matrix.get(role)?.[module.key] ?? "nenhum";
      if (LEVEL_WEIGHT[level] > LEVEL_WEIGHT[best]) best = level;
    }
    if (best === "total" || best === "altera") changes.push(module.label);
    else if (best === "consulta") reads.push(module.label);
  }
  const knownSet = new Set(known);
  const other = new Set<string>();
  for (const definition of definitions) {
    if (!knownSet.has(normalizeRoleKey(definition.role))) continue;
    for (const permission of definition.permissions) if (!moduleOf(permission)) other.add(permission.trim().toLowerCase());
  }
  return { changes, reads, platformRoles, unknownRoles, knownRoles: known.length, otherPermissions: other.size };
}

/**
 * Ordem de exibição dos perfis da matriz: primeiro a ordem do formulário (`PROFILE_ORDER`), depois os demais na ordem
 * em que o servidor os devolveu. Ordena, nunca elimina.
 */
export function orderedMatrixRoles(matrix: RoleModuleMatrix): string[] {
  const keys = profileRoles([...matrix.keys()]);
  const known = PROFILE_ORDER.filter((role) => matrix.has(role));
  return [...known, ...keys.filter((role) => !PROFILE_ORDER.includes(role))];
}

/**
 * Resolve a chave de filtro num filtro NOMEADO (o texto da faixa acima da lista). Chave desconhecida → `null`
 * (nenhum filtro). Chaves: as simples acima, `perfil:<perfil>`, `rec:<recência>`, `mes:<AAAA-MM>`,
 * `mx:<perfil>:<módulo>` e `mod:<módulo>` (estas duas pedem a matriz).
 */
export function resolveUserFilter(key: string | null, now: Date, matrix?: RoleModuleMatrix): UserFilter | null {
  if (!key) return null;
  const simple = simpleFilter(key, now);
  if (simple) return { key, ...simple };
  const [kind, a, b] = key.split(":");
  if (kind === "perfil" && a) return { key, label: `Perfil: ${userRoleLabel(a)}`, test: (row) => row.user.roles.includes(a) };
  if (kind === "rec" && a && a in RECENCY_META) {
    const recency = a as Recency;
    return { key, label: `Último acesso: ${RECENCY_META[recency].label.toLowerCase()}`, test: (row) => row.recency === recency };
  }
  if (kind === "mes" && a) {
    const month = lastTwelveMonths(now).find((candidate) => candidate.key === a);
    return { key, label: `Cadastrados em ${month?.label ?? a}`, test: (row) => row.createdAt !== null && monthKey(row.createdAt) === a };
  }
  if (kind === "mx" && a && b && matrix) {
    const module = ACCESS_MODULES.find((candidate) => candidate.key === b);
    const level = matrix.get(a)?.[b] ?? "nenhum";
    return { key, label: `${userRoleLabel(a)} · ${module?.label ?? b}: ${ACCESS_LEVEL_LABEL[level].toLowerCase()}`, test: (row) => row.user.roles.includes(a) };
  }
  if (kind === "mod" && a && matrix) {
    const module = ACCESS_MODULES.find((candidate) => candidate.key === a);
    return {
      key,
      label: `Quem altera ${module?.label ?? a}`,
      test: (row) => LEVEL_WEIGHT[userModuleLevel(row.user, a, matrix) ?? "nenhum"] >= LEVEL_WEIGHT.altera,
    };
  }
  return null;
}

/** Busca por nome, e-mail ou rótulo de perfil. */
export function matchesUserSearch(row: UserAccessRow, search: string): boolean {
  const query = search.trim().toLowerCase();
  if (!query) return true;
  const haystack = `${row.user.name} ${row.user.email} ${row.user.roles.map(userRoleLabel).join(" ")}`.toLowerCase();
  return haystack.includes(query);
}
