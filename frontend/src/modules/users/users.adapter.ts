import { resolveFrontendRoles } from "../auth/auth.adapter";
import { normalizeDigits } from "../../lib/mascaras-br";
import { ORGANIZATION_VIEW_MODULE_KEY, ORGANIZATION_VIEW_READ_KEYS, type OrganizationViewModule } from "./organization-view.reach";
import type {
  CreatedUserResult,
  InvitationStatus,
  PasswordResetResult,
  SecondFactorResetResult,
  User,
  UserField,
  UserFieldError,
  UserOption,
  UsersData,
  UsersPagination,
  UsersStatusFilter,
  UserSituation,
  UserStatus,
} from "./users.types";

const NAME_MAX = 160;
const EMAIL_MAX = 254;

// ── Situação: token técnico -> rótulo PT-BR + tom do Chip ─────────────────────
// Enum real do backend é active|inactive; "invited" fica mapeado por robustez (nunca fabricado).
// inactive usa o tom neutro (muted) — o design system não expõe um tom "muted" dedicado.
// PR-C TELAS PADRONIZADAS: rótulo do invited alinhado ao design ("Convite pendente").
const USER_STATUS_META: Record<UserSituation, { label: string; tone: "default" | "success" | "warning" }> = {
  active: { label: "Ativo", tone: "success" },
  inactive: { label: "Inativo", tone: "default" },
  invited: { label: "Convite pendente", tone: "warning" },
  expired: { label: "Convite vencido", tone: "warning" },
};

/** Inativo continua Inativo; "Convite vencido" vence "Convite pendente", que vence "Ativo". */
export function userSituation(user: Pick<User, "status" | "invitationPending" | "invitationExpired">): UserSituation {
  if (user.status !== "active") return user.status;
  if (user.invitationExpired === true) return "expired";
  return user.invitationPending === true ? "invited" : "active";
}

export function getUserStatusLabel(status: UserSituation): string {
  return USER_STATUS_META[status]?.label ?? "—";
}

export function getUserStatusTone(status: UserSituation) {
  return USER_STATUS_META[status]?.tone ?? ("default" as const);
}

// ── Papéis: reutiliza o mapa canônico chave->rótulo PT-BR (auth.adapter, fonte única) ─
// Nunca inventa rótulo: papel sem mapeamento cai na própria chave (não some da tela).
// PR-C TELAS PADRONIZADAS — sobreposição de EXIBIÇÃO (§3 + §11.3, PT-BR acentuado):
//  · inventory → "Estoque" (o mapa do auth.adapter não cobre e caía na chave técnica);
//  · field_technician → "Técnico de Campo" (rótulo canônico do §3; o token de sessão
//    "Operador Logistico" segue intocado no auth.adapter — é contrato de navegação);
//  · operator/technician → "Operador Logístico" (acento correto só na exibição).
// B-LEG-M11-06 (V6) — support → "Suporte": é o suporte interno (docs/03-atores-papeis.md:22); o "Supervisor" do
// auth.adapter é token de sessão e segue intocado lá.
// B-LEG-M11-06 (VOLTA A1) — os perfis fixos do sistema antigo (catálogo do servidor, `legacy-access.catalog.ts`, nomes
// aprovados no M11) chegam a usuários reais e à definição de GET /roles; sem rótulo, a tela mostraria a chave técnica
// (§3). Os nomes são os do catálogo do servidor, sem invenção.
const LEGACY_PROFILE_LABELS: Record<string, string> = {
  legacy_consultation: "Consulta",
  legacy_management_consultation: "Consulta gerencial",
  legacy_yard_operator: "Operador de pátio",
  legacy_release_operator: "Liberação",
  legacy_yard_supervisor: "Supervisor de pátio",
  legacy_unit_manager: "Gestor de unidade",
  legacy_unit_authority_manager: "Gestor de unidade — autoridade",
  legacy_finance: "Financeiro",
  legacy_complement_void_impound: "Anular lançamento",
  legacy_complement_revert_release: "Estornar liberação",
  legacy_complement_issue_fiscal_document: "Emitir nota do veículo",
  legacy_complement_manage_fiscal_documents: "Documentos fiscais — ver e cancelar",
  legacy_complement_read_fiscal_documents: "Ver documentos fiscais",
  legacy_complement_manage_financial_titles: "Contas a pagar/receber — lançar títulos",
  legacy_complement_manage_users: "Gestão de usuários",
  legacy_complement_notify_presentations: "Notificar e veículos a apresentar",
  legacy_complement_transport_authorizations: "Veículos autorizados a transportar",
  legacy_complement_management_reports: "Relatórios gerenciais",
};

const ROLE_DISPLAY_OVERRIDES: Record<string, string> = {
  organization_view: "Visão da organização",
  inventory: "Estoque",
  support: "Suporte",
  field_technician: "Técnico de Campo",
  operator: "Operador Logístico",
  technician: "Operador Logístico",
  ...LEGACY_PROFILE_LABELS,
};

export function roleLabel(key: string): string {
  const normalized = key.trim().toLowerCase();
  return ROLE_DISPLAY_OVERRIDES[normalized] ?? resolveFrontendRoles([key])[0] ?? key;
}

// B-LEG-M11-06 (VOLTA visual V1) — a chave técnica nunca chega à tela de Usuários (§3): o perfil cuja definição não
// veio do servidor aparece com este rótulo humano e neutro. É a ÚNICA função de rótulo da tela — chip, legenda,
// ficha, matriz e explicação do acesso chamam só ela. Não inventa permissão nem afirma acesso.
const UNDEFINED_PROFILE_LABEL = "Perfil sem definição";

export function userRoleLabel(key: string): string {
  const label = roleLabel(key);
  return label === key || label.trim() === "" ? UNDEFINED_PROFILE_LABEL : label;
}

// B-USERS-ACESSO-POR-MODULO (V4) — papéis de módulo (module_*_view, module_*_edit) não aparecem
// como chip de perfil na lista de Usuários (§5.1 do plano: "sem chip, selo"). A contagem de
// acessos extras é derivada daqui.
const MODULE_ROLE_PREFIX = "module_";

export function isModuleRole(key: string): boolean {
  return key.startsWith(MODULE_ROLE_PREFIX);
}

export function profileRolesOnly(roles: readonly string[]): string[] {
  return roles.filter((r) => !isModuleRole(r));
}

export function countModuleAccessRoles(roles: readonly string[]): number {
  return roles.filter(isModuleRole).length;
}

// Papéis atribuíveis a usuários da organização (RBAC_MATRIX) com rótulos distintos.
// Papéis de plataforma (super_admin/platform_admin) não entram — não são atribuídos por tenant.
const ASSIGNABLE_ROLE_KEYS = [
  "tenant_admin",
  "manager",
  "operator",
  "finance",
  "auditor",
  "support",
  "field_dispatcher",
  "field_technician",
  "inventory",
] as const;

export const USER_ROLE_OPTIONS: readonly { value: string; label: string }[] = ASSIGNABLE_ROLE_KEYS.map((value) => ({
  value,
  label: userRoleLabel(value),
}));

export function preserveOrganizationViewRole(selectedRoles: readonly string[], originalRoles: readonly string[]): string[] {
  const roles = [...selectedRoles];
  if (originalRoles.includes("organization_view") && !roles.includes("organization_view")) roles.push("organization_view");
  return roles;
}

// ── Visão da organização (B-USERS-CONCESSAO-PAINEL, F5b; opção A da maquete aprovada) ──────────────────────────────
// O papel `organization_view` é uma CONCESSÃO, não um perfil: nunca vira chip de perfil nem opção do filtro; aparece como
// selo próprio e tem o controle próprio. Os textos são os do §5 do plano com a Emenda 1 (o técnico com a visão vê OS,
// vistorias e painel, mas não despachos) e a Q1 = (a) do dono (não precisa entrar de novo).
export const ORGANIZATION_VIEW_ROLE = "organization_view";

// O papel não tem chave nenhuma (medido no catálogo): ele alarga só o que o perfil já mostra. Todos os módulos
// da lista seguem o alcance gravado da pessoa por pátio (B-SEG-OS-PATIO). Por isso a
// descrição não lista módulos; a lista exata, por perfil, vem de `organizationViewEffect` (tabela medida em
// `organization-view.reach.ts`). Conferência visual de 20/11: a frase antiga prometia despachos a quem não os vê.
export const ORGANIZATION_VIEW_DESCRIPTION =
  "Mostra, dos pátios que a pessoa alcança, as ordens de serviço que hoje ela só vê quando está escalada. Sem pátio gravado, ela continua vendo só as ordens dela. Não dá permissão nova e não muda o que ela pode alterar.";

export function hasOrganizationView(roles: readonly string[]): boolean {
  return roles.includes(ORGANIZATION_VIEW_ROLE);
}

/** Os perfis de verdade (sem a concessão), para os chips e o filtro de perfil. */
export function profileRoles(roles: readonly string[]): string[] {
  return roles.filter((role) => role !== ORGANIZATION_VIEW_ROLE);
}

// Perfis que já leem as ordens de serviço da organização inteira (o mapa de leitura do servidor, `tenant_wide`).
const READS_WHOLE_ORGANIZATION = new Set(["super_admin", "platform_admin", "tenant_admin", "manager", "operator"]);
const FIELD_ROLES = new Set(["field_technician", "technician"]);

const MODULE_ORDER: readonly OrganizationViewModule[] = ["ordens", "aprovacoes", "vistorias", "despachos", "painel"];
const MODULE_LABEL: Readonly<Record<OrganizationViewModule, string>> = {
  ordens: "as ordens de serviço",
  aprovacoes: "as aprovações",
  vistorias: "as vistorias dessas ordens",
  despachos: "os despachos",
  painel: "o painel",
};

function joinPt(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} e ${items[items.length - 1]}`;
}

/**
 * O que a visão abre para estes perfis, pelo catálogo MEDIDO (`organization-view.reach.ts`): os módulos cuja chave de
 * leitura algum perfil já tem (`abre`) e os que nenhum tem (`fica`). Papel desconhecido não soma nada (diz menos, nunca mais).
 */
export function organizationViewReach(roles: readonly string[]): { readonly abre: OrganizationViewModule[]; readonly fica: OrganizationViewModule[] } {
  const keys = new Set(profileRoles(roles).flatMap((role) => ORGANIZATION_VIEW_READ_KEYS[role] ?? []));
  const abre = MODULE_ORDER.filter((module) => keys.has(ORGANIZATION_VIEW_MODULE_KEY[module]));
  return { abre, fica: MODULE_ORDER.filter((module) => !abre.includes(module)) };
}

/** O que a visão muda para esta pessoa, com a visão ligada (`granted`) ou desligada. Só texto; quem decide é o servidor. */
export function organizationViewEffect(roles: readonly string[], granted: boolean): string {
  const profiles = profileRoles(roles);
  const isField = profiles.some((role) => FIELD_ROLES.has(role));
  if (!isField || profiles.some((role) => READS_WHOLE_ORGANIZATION.has(role))) {
    return "Para este perfil nada muda: a visão só serve a quem vê apenas as ordens de serviço em que está escalado.";
  }
  if (profiles.includes("field_dispatcher")) {
    return granted
      ? "Vê também as vistorias das ordens de serviço dos pátios que alcança; continua alterando só as ordens de serviço em que está escalado."
      : "Já vê as ordens de serviço dos pátios que alcança, mas as vistorias só das suas. Com a visão, passa a ver também as vistorias dessas ordens, sem poder alterá-las.";
  }
  const { abre, fica } = organizationViewReach(profiles);
  const labels = (modules: readonly OrganizationViewModule[]) => joinPt(modules.map((module) => MODULE_LABEL[module]));
  const lista = `${labels(abre)} dos pátios que alcança`;
  const semEstes = fica.length > 0 ? ` ${capitalize(labels(fica))}, não: o perfil não os mostra.` : "";
  return granted
    ? `Vê ${lista}.${semEstes} Continua alterando só as ordens de serviço em que está escalado.`
    : `Hoje vê só as ordens de serviço em que está escalado. Com a visão, passa a ver ${lista}, sem poder alterá-las.${semEstes}`;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Q1 = (a) do dono (20/11): dar ou tirar a visão não encerra a sessão. */
export function organizationViewSessionNote(isSelf: boolean): string {
  return `Vale a partir do próximo clique; ${isSelf ? "você não precisa" : "a pessoa não precisa"} entrar de novo.`;
}

export type OrganizationViewFeedback = { readonly message: string; readonly retryable: boolean };

const ORGANIZATION_VIEW_ERRORS: Record<number, OrganizationViewFeedback> = {
  403: { message: "Você não pode dar nem tirar a visão da organização desta pessoa.", retryable: false },
  404: { message: "Usuário não encontrado.", retryable: false },
  422: { message: "A pessoa ficaria sem nenhum perfil.", retryable: false },
  503: { message: "Não foi possível salvar agora.", retryable: true },
};

/** Erro do PUT/DELETE da visão em frase PT-BR, sem código técnico; o que não se reconhece vira "tentar de novo". */
export function interpretOrganizationViewError(error: unknown): OrganizationViewFeedback {
  const status = readErrorStatus(error);
  if (status !== undefined && ORGANIZATION_VIEW_ERRORS[status]) return ORGANIZATION_VIEW_ERRORS[status];
  return { message: "Não foi possível salvar agora.", retryable: true };
}

// Junta os papéis do usuário em rótulos PT-BR (dedup preservando ordem), "—" quando vazio.
// B-ACESSO-MODULO:sem-chip — papéis de módulo (module_*) nunca aparecem como chip de perfil.
export function formatUserRoles(roles: readonly string[] | undefined): string {
  if (!roles || roles.length === 0) return "—";
  const labels = [...new Set(profileRolesOnly(roles).map((role) => userRoleLabel(role)))];
  return labels.length > 0 ? labels.join(" · ") : "—";
}

// ── Adaptação de resposta (envelope {data} + snake_case/camelCase → DTO) ───────
export function adaptUsersResponse(response: unknown, source: UsersData["source"] = "api", fallbackReason?: string): UsersData {
  const payload = readRecord(response);
  const dataRecord = readRecord(payload?.data);
  const itemsSource = Array.isArray(response)
    ? response
    : readArray(dataRecord?.items) ?? readArray(payload?.items) ?? readArray(payload?.data) ?? [];
  const items = itemsSource.map((item) => adaptUser(item)).filter((item): item is User => Boolean(item));
  const viewerRaw = readRecord(payload?.viewer) ?? readRecord(dataRecord?.viewer);
  const scopeIds = readRecord(viewerRaw?.assignableScopeIds);

  return {
    items,
    pagination: adaptPagination(payload, dataRecord, items.length),
    source,
    fallbackReason,
    ...(viewerRaw
      ? { viewer: {
        wholeCompany: viewerRaw.wholeCompany === true,
        assignableRoles: adaptStringList(viewerRaw.assignableRoles),
        ...(scopeIds ? { assignableScopeIds: {
          BRANCH: adaptStringList(scopeIds.BRANCH),
          YARD: adaptStringList(scopeIds.YARD),
          TEAM: adaptStringList(scopeIds.TEAM),
          AUTHORITY: adaptStringList(scopeIds.AUTHORITY),
        } } : {}),
      } }
      : {}),
  };
}

export function adaptUserResponse(response: unknown): User | null {
  const payload = readRecord(response);
  return adaptUser(readRecord(payload?.data) ?? response);
}

// B-USUARIOS-POR-PATIO F2 — GET /users/options: só id, nome, situação e se tem equipe. Nada mais atravessa a borda.
export function adaptUserOptionsResponse(response: unknown): UserOption[] {
  const payload = readRecord(response);
  const data = readArray(payload?.data) ?? [];
  const items: UserOption[] = [];
  for (const entry of data) {
    const record = readRecord(entry);
    if (!record) continue;
    const id = readString(record, ["id"]);
    const name = readString(record, ["name"]);
    if (!id || !name) continue;
    items.push({ id, name, active: record.active !== false, hasTeam: record.hasTeam === true });
  }
  return items;
}

function adaptUser(input: unknown): User | null {
  const item = readRecord(input);
  if (!item) return null;

  const id = readString(item, ["id"]);
  const name = readString(item, ["name"]);
  const email = readString(item, ["email"]);
  if (!id || !name) return null;

  return {
    id,
    name,
    email: email ?? "",
    roles: adaptRoleKeys(item.roles),
    branchIds: adaptStringList(item.branchIds ?? item.branch_ids),
    teams: adaptUserTeams(item.teams),
    status: coerceStatus(readString(item, ["status"])),
    createdAt: readString(item, ["createdAt", "created_at"]) ?? new Date().toISOString(),
    invitationPending: item.invitationPending === true,
    invitationExpired: item.invitationExpired === true,
    ...(typeof item.manageable === "boolean" ? { manageable: item.manageable } : {}),
    ...(typeof item.canAdjustScope === "boolean" ? { canAdjustScope: item.canAdjustScope } : {}),
    ...(typeof item.secondFactorConfigured === "boolean" ? { secondFactorConfigured: item.secondFactorConfigured } : {}),
  };
}

export function matchesSecondFactorFilter(user: User, withoutSecondFactor: boolean): boolean {
  return !withoutSecondFactor || user.secondFactorConfigured === false;
}

// Papéis podem vir como strings ("tenant_admin") ou objetos ({key|name|role|id}). Normaliza para chaves.
function adaptRoleKeys(value: unknown): string[] {
  const list = readArray(value) ?? [];
  const keys: string[] = [];
  for (const entry of list) {
    if (typeof entry === "string" && entry.trim()) {
      keys.push(entry.trim());
      continue;
    }
    const record = readRecord(entry);
    const key = record ? readString(record, ["key", "role", "name", "id"]) : undefined;
    if (key) keys.push(key);
  }
  return [...new Set(keys)];
}

function adaptUserTeams(value: unknown): { id: string; name: string; type: string }[] {
  const list = readArray(value) ?? [];
  return list
    .map((entry) => {
      const record = readRecord(entry);
      if (!record) return null;
      const id = readString(record, ["id"]);
      const name = readString(record, ["name"]);
      if (!id || !name) return null;
      return { id, name, type: readString(record, ["type"]) ?? "operational" };
    })
    .filter((team): team is { id: string; name: string; type: string } => Boolean(team));
}
function adaptStringList(value: unknown): string[] {
  const list = readArray(value) ?? [];
  return list.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0).map((entry) => entry.trim());
}

function coerceStatus(value: string | undefined): UserStatus {
  if (value === "active" || value === "inactive" || value === "invited") return value;
  return "active";
}

function adaptPagination(
  payload: Record<string, unknown> | undefined,
  dataRecord: Record<string, unknown> | undefined,
  fallbackTotal: number,
): UsersPagination {
  const pagination = readRecord(dataRecord?.pagination) ?? readRecord(payload?.pagination);
  return {
    limit: readNumber(pagination, ["limit"]) ?? 20,
    offset: readNumber(pagination, ["offset"]) ?? 0,
    total: readNumber(pagination, ["total"]) ?? fallbackTotal,
  };
}

// ── Filtro (client-side sobre a janela carregada) ─────────────────────────────
export function filterUsers(items: readonly User[], filters: { search: string; isActive: UsersStatusFilter }): User[] {
  const search = normalize(filters.search);

  return items.filter((user) => {
    if (filters.isActive === "active" && userSituation(user) !== "active") return false;
    if (filters.isActive === "inactive" && user.status === "active") return false;
    if (!search) return true;

    return [user.name, user.email, formatUserRoles(user.roles)]
      .filter(Boolean)
      .some((value) => normalize(String(value)).includes(search));
  });
}

// ── KPIs reais da janela (renderizam mesmo vazio — nunca números fixos) ───────
export type UserTotals = {
  readonly total: number;
  readonly ativos: number;
  readonly inativos: number;
  readonly convidados: number;
  readonly papeis: number;
};

export function computeUserTotals(items: readonly User[]): UserTotals {
  let ativos = 0;
  let inativos = 0;
  let convidados = 0;
  const roleSet = new Set<string>();

  for (const user of items) {
    const situation = userSituation(user);
    if (situation === "active") ativos += 1;
    else if (situation === "inactive") inativos += 1;
    else convidados += 1;
    for (const role of user.roles) roleSet.add(role);
  }

  return { total: items.length, ativos, inativos, convidados, papeis: roleSet.size };
}

// ── Validação de formulário ───────────────────────────────────────────────────
// B-USUARIOS-POR-PATIO F2 (D-DONO-2312-DADO-PESSOAL-48-HORAS) — o CPF é OBRIGATÓRIO só na criação (na edição a
// pessoa já tem CPF gravado e a tela não o mostra). O servidor valida os dígitos verificadores; aqui só o formato.
export function validateUser(input: { name?: string; email?: string; cpf?: string; roles?: readonly string[] }, options: { isEdit?: boolean } = {}): UserFieldError[] {
  const errors: UserFieldError[] = [];

  const name = (input.name ?? "").trim();
  if (!name) errors.push({ field: "name", message: "Nome é obrigatório." });
  else if (name.length > NAME_MAX) errors.push({ field: "name", message: `Nome deve ter no máximo ${NAME_MAX} caracteres.` });

  // E-mail é imutável na edição (PATCH não aceita e-mail) — só validado na criação.
  if (!options.isEdit) {
    const email = (input.email ?? "").trim();
    if (!email) errors.push({ field: "email", message: "E-mail é obrigatório." });
    else if (email.length > EMAIL_MAX || !isEmail(email)) errors.push({ field: "email", message: "E-mail inválido." });

    const cpf = normalizeDigits(input.cpf);
    if (!cpf) errors.push({ field: "cpf", message: "CPF é obrigatório." });
    else if (cpf.length !== 11) errors.push({ field: "cpf", message: "CPF inválido. Use os 11 dígitos." });
  }

  if (!input.roles || input.roles.length === 0) errors.push({ field: "roles", message: "Selecione ao menos um perfil de acesso." });

  return errors;
}

// ── B-APP-ORG-2S (S3): respostas da criação, da concessão e da redefinição ─────
// A provisória é lida SÓ destas respostas e nunca entra no `User` (a lista nunca a guarda).
export function adaptCreatedUserResponse(response: unknown): CreatedUserResult {
  const data = readRecord(readRecord(response)?.data);
  return {
    user: adaptUserResponse(response),
    temporaryPassword: readString(data, ["temporaryPassword"]) ?? null,
    invitationStatus: toInvitationStatus(readRecord(data?.invitation)?.status),
  };
}

// B-SENHA-CONVITE (F4) — ausente → null (nada de convite nesta resposta); texto que o portal não conhece → "failed",
// para nenhum resultado ficar calado.
export function toInvitationStatus(value: unknown): InvitationStatus | null {
  if (value === undefined || value === null) return null;
  if (value === "sent" || value === "disabled" || value === "rate_limited" || value === "not_sent_inactive") return value;
  return "failed";
}

/** O que o diálogo de resultado mostra depois de criar um usuário. Textos fixos; `resend` = oferece "Reenviar convite". */
export type InvitationOutcome = { readonly title: string; readonly message: string; readonly resend: boolean };

export function interpretCreationInvitation(status: Exclude<InvitationStatus, "disabled">, email: string): InvitationOutcome {
  switch (status) {
    case "sent":
      return { title: "Convite enviado", message: `Enviamos o link de acesso para ${email}. Ele vale por 24 horas.`, resend: false };
    case "rate_limited":
      return { title: "Usuário criado, convite não enviado", message: "O limite de convites por hora foi atingido. Reenvie mais tarde.", resend: true };
    case "not_sent_inactive":
      return { title: "Usuário criado inativo", message: 'Ele não recebeu convite. Depois de ativar, use "Reenviar convite" em Editar usuário.', resend: false };
    default:
      return { title: "Usuário criado, convite não enviado", message: "O e-mail não saiu. Reenvie agora ou em alguns minutos.", resend: true };
  }
}

/** Console da plataforma: o reenvio vai pela rota da organização indicada (`/platform/tenants/:tenantId/admin-user/:userId/invite`). */
export function interpretAdminInvitation(status: Exclude<InvitationStatus, "disabled">, email: string): InvitationOutcome {
  if (status === "sent") return { title: "Convite enviado", message: `Convite enviado para ${email}.`, resend: false };
  return {
    title: "Administrador criado, convite não enviado",
    message:
      status === "rate_limited"
        ? "Administrador criado, mas o limite de convites por hora foi atingido. Reenvie mais tarde."
        : "Administrador criado, mas o convite não foi enviado. Reenvie agora ou em alguns minutos.",
    resend: true,
  };
}

// B-SENHA-CONVITE (F4) — `POST /auth/users/:userId/invite`. Frases fixas, nenhuma ecoa o servidor.
const RESEND_REASON_MESSAGE: Record<string, string> = {
  invitation_not_pending: "Este usuário já criou a senha. Use Redefinir senha.",
  inactive_account: "Este usuário está inativo. Ative antes de reenviar.",
};

export function interpretResendInvitationError(error: unknown): string {
  const reason = readErrorReason(error);
  if (reason && RESEND_REASON_MESSAGE[reason]) return RESEND_REASON_MESSAGE[reason];
  const status = readErrorStatus(error);
  if (status === 429) return "Muitos convites agora. Tente de novo mais tarde.";
  if (status === 503) return "O envio de e-mail não está disponível agora.";
  if (status === 403 || status === 404) return "Você não pode convidar este usuário.";
  return "Não foi possível reenviar agora. Tente de novo.";
}

// Falha fechada: sem a provisória não há o que mostrar, e a tela diz que não foi possível (nunca um diálogo vazio).
export function adaptPasswordResetResponse(response: unknown): PasswordResetResult | null {
  const data = readRecord(readRecord(response)?.data);
  const temporaryPassword = readString(data, ["temporary_password"]);
  if (!temporaryPassword) return null;
  const affected = data?.affected_patios;
  const affectedPatios = typeof affected === "number" && Number.isInteger(affected) && affected >= 1 ? affected : 1;
  return { temporaryPassword, affectedPatios };
}

export const EMAIL_IN_GROUP_MESSAGE = "Este e-mail já tem acesso no grupo.";
export const GRANT_ACCESS_ACTION_LABEL = "Dar acesso a este login neste pátio";
export const TEMPORARY_PASSWORD_VALIDITY_NOTICE = "Vale por 24 horas e só serve para o técnico criar a própria senha.";
export const TEMPORARY_PASSWORD_GROUP_NOTICE = "Esta senha vale em todos os pátios do grupo em que o técnico tem acesso.";

/** O 409 da criação é o do e-mail que já tem acesso no grupo? (a tela oferece dar acesso só neste caso). */
export function isEmailInGroupError(error: unknown): boolean {
  return readErrorReason(error) === "email_in_group";
}

// Dar acesso (plano 1.8 §3.1). Frases fixas, nenhuma ecoa o servidor; nenhuma revela o outro pátio.
const GRANT_REASON_MESSAGE: Record<string, string> = {
  login_not_found_in_group: "Não há login com este e-mail no grupo.",
  login_ambiguous_in_group: "Há mais de um login com este e-mail no grupo. Fale com o gestor do grupo.",
  user_email_conflict: "Este e-mail já tem usuário neste pátio.",
  // B-USUARIOS-POR-PATIO F2 (D-DONO-2312-DADO-PESSOAL-48-HORAS).
  cpf_required: "CPF é obrigatório.",
  cpf_invalid: "CPF inválido. Confira os 11 dígitos.",
  cpf_already_used: "Este CPF já está cadastrado para outra pessoa da organização.",
  access_scope_required: "Marque onde a pessoa trabalha: empresa inteira, filial ou pátio.",
  scope_type_not_allowed: "Ao criar a pessoa, escolha empresa inteira, filial ou pátio. Outros locais podem ser escolhidos depois, na edição.",
  scope_not_available: "O pátio ou a filial marcada não está disponível. Atualize e marque outra.",
  scope_not_grantable: "Você só pode dar o pátio ou a filial que você mesmo alcança.",
};

export function interpretAccessGrantError(error: unknown): string {
  const reason = readErrorReason(error);
  if (reason && GRANT_REASON_MESSAGE[reason]) return GRANT_REASON_MESSAGE[reason];
  const status = readErrorStatus(error);
  if (status === 400) return "Confira o nome e tente novamente.";
  if (status === 403) return "Você não tem permissão para dar acesso a usuários neste pátio.";
  return "Não foi possível dar acesso agora. Nada foi criado. Tente novamente.";
}

// Redefinir senha (plano 1.8.3 §2.3; códigos da ref em `identity-link.service.ts` e `auth.routes.ts`).
const RESET_REASON_MESSAGE: Record<string, string> = {
  identity_linked_elsewhere: "Este técnico tem conta ligada a outra organização. Só ele pode trocar a senha.",
  user_inactive: "Este usuário está inativo neste pátio. Reative o acesso antes de redefinir a senha.",
  cannot_reset_self: "Para trocar a sua própria senha, use a troca de senha.",
  target_not_manageable: "A senha deste usuário não pode ser redefinida por este pátio.",
  user_not_found: "Usuário não encontrado. Atualize a lista e tente novamente.",
};

export function interpretPasswordResetError(error: unknown): string {
  const reason = readErrorReason(error);
  if (reason && RESET_REASON_MESSAGE[reason]) return RESET_REASON_MESSAGE[reason];
  const status = readErrorStatus(error);
  if (status === 404) return RESET_REASON_MESSAGE.user_not_found;
  if (status === 403) return "Você não tem permissão para redefinir senhas neste pátio.";
  return "Não foi possível redefinir a senha agora. Nada foi alterado. Tente novamente.";
}

// B-GRAVE-M11-2FA-RESET — a resposta do reset do 2º fator: só contagens. `user_id` ausente → null
// (falha fechada, como na senha). Nenhuma contagem negativa ou fracionária é aceita.
export function adaptSecondFactorResetResponse(response: unknown): SecondFactorResetResult | null {
  const data = readRecord(readRecord(response)?.data);
  const userId = readString(data, ["user_id"]);
  if (!userId) return null;
  const count = (key: string): number => {
    const value = readNumber(data, [key]);
    return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
  };
  return {
    userId,
    revokedEnrollments: count("revoked_enrollments"),
    revokedSessions: count("revoked_sessions"),
    affectedPatios: Math.max(1, count("affected_patios")),
  };
}

// Redefinir 2º fator (B-GRAVE-M11-2FA-RESET; códigos da ref em `identity-link.service.ts` e
// `auth.routes.ts` — a MESMA lista fechada de reasons do reset de senha). Frases fixas, nenhuma ecoa
// o servidor; nenhuma revela a outra organização.
export const SECOND_FACTOR_RESET_REASON_MESSAGE: Record<string, string> = {
  identity_linked_elsewhere: "O 2º fator de uma conta ligada a outra organização não pode ser redefinido aqui.",
  user_inactive: "Este usuário está inativo neste pátio. Reative o acesso antes de redefinir o 2º fator.",
  cannot_reset_self: "Para redefinir o seu próprio 2º fator, peça a outro administrador.",
  target_not_manageable: "O 2º fator deste usuário não pode ser redefinido por este pátio.",
  user_not_found: "Usuário não encontrado. Atualize a lista e tente novamente.",
};

export function interpretSecondFactorResetError(error: unknown): string {
  const reason = readErrorReason(error);
  if (reason && SECOND_FACTOR_RESET_REASON_MESSAGE[reason]) return SECOND_FACTOR_RESET_REASON_MESSAGE[reason];
  const status = readErrorStatus(error);
  if (status === 404) return SECOND_FACTOR_RESET_REASON_MESSAGE.user_not_found;
  if (status === 403) return "Você não tem permissão para redefinir o 2º fator neste pátio.";
  return "Não foi possível redefinir o 2º fator agora. Nada foi alterado. Tente novamente.";
}

// ── Interpretação dos erros de domínio ({error:{reason}}) ─────────────────────
// A ApiError não expõe o corpo cru; motivos explícitos (testes/integração) mapeiam campo+mensagem.
export type UserSubmitContext = "create" | "update";

export type UserSubmitFeedback = {
  readonly reason?: string;
  readonly field?: UserField;
  readonly message: string;
};

export const USER_REASON_FEEDBACK: Record<string, UserSubmitFeedback> = {
  invalid_role: {
    reason: "invalid_role",
    field: "roles",
    message: "Perfil de acesso inválido para esta organização. Revise os perfis selecionados.",
  },
  role_not_assignable: {
    reason: "role_not_assignable",
    field: "roles",
    message: "Você não pode dar este perfil. Peça ao administrador da organização.",
  },
  // B-HIER-SUPERIOR — a recusa por posição na edição e na desativação; a senha e o 2º fator têm frase própria.
  target_not_manageable: {
    reason: "target_not_manageable",
    message: "Esta pessoa tem cargo igual ou maior que o seu, é de outra unidade ou cuida de acessos que você não pode mudar. Peça ao administrador da organização para fazer esta mudança.",
  },
  user_role_required: {
    reason: "user_role_required",
    field: "roles",
    message: "Selecione ao menos um perfil de acesso.",
  },
  invalid_user_email: {
    reason: "invalid_user_email",
    field: "email",
    message: "E-mail inválido.",
  },
  user_name_required: {
    reason: "user_name_required",
    field: "name",
    message: "Nome é obrigatório.",
  },
  // B-USUARIOS-POR-PATIO F2 (D-DONO-2312-DADO-PESSOAL-48-HORAS) — CPF obrigatório no cadastro novo.
  cpf_required: {
    reason: "cpf_required",
    field: "cpf",
    message: "CPF é obrigatório.",
  },
  cpf_invalid: {
    reason: "cpf_invalid",
    field: "cpf",
    message: "CPF inválido. Confira os 11 dígitos.",
  },
  cpf_already_used: {
    reason: "cpf_already_used",
    field: "cpf",
    message: "Este CPF já está cadastrado para outra pessoa da organização.",
  },
  invalid_user_status: {
    reason: "invalid_user_status",
    field: "status",
    message: "Situação inválida. Use Ativo ou Inativo.",
  },
  user_not_found: {
    reason: "user_not_found",
    message: "Usuário não encontrado. Atualize a lista e tente novamente.",
  },
  // B-APP-ORG-2S (S3) — o e-mail já tem login em outro pátio do grupo (plano 1.7.1 §2.1, 1.8.1 §3). A frase é fixa:
  // não diz qual pátio, nome, perfil nem situação (1.7.2 §2.4). A tela oferece dar acesso ao login que já existe.
  // B-USUARIOS-POR-PATIO F2 — "onde a pessoa trabalha": o erro aparece ao lado do campo.
  access_scope_required: {
    reason: "access_scope_required",
    field: "scope",
    message: "Marque onde a pessoa trabalha: empresa inteira, filial ou pátio.",
  },
  last_org_wide_admin: {
    reason: "last_org_wide_admin",
    message: "Esta pessoa é a única que administra a empresa inteira. Dê esse acesso a outra pessoa antes de alterar seu cadastro.",
  },
  scope_type_not_allowed: {
    reason: "scope_type_not_allowed",
    field: "scope",
    message: "Ao criar a pessoa, escolha empresa inteira, filial ou pátio. Outros locais podem ser escolhidos depois, na edição.",
  },
  scope_not_available: {
    reason: "scope_not_available",
    field: "scope",
    message: "O pátio ou a filial marcada não está disponível. Atualize e marque outra.",
  },
  scope_not_grantable: {
    reason: "scope_not_grantable",
    field: "scope",
    message: "Você só pode dar o pátio ou a filial que você mesmo alcança.",
  },
  email_in_group: {
    reason: "email_in_group",
    field: "email",
    message: EMAIL_IN_GROUP_MESSAGE,
  },
  user_email_conflict: {
    reason: "user_email_conflict",
    field: "email",
    message: "Este e-mail já tem usuário neste pátio.",
  },
};

const FALLBACK_MESSAGE: Record<UserSubmitContext, string> = {
  create: "Não foi possível salvar o usuário. Tente novamente.",
  update: "Não foi possível atualizar o usuário. Tente novamente.",
};

function resolveUserReason(explicitReason: string | undefined, status: number | undefined): string | undefined {
  if (explicitReason) return explicitReason;
  // 404 é inequívoco (usuário inexistente); 400 é ambíguo (papel × nome × e-mail) sem o motivo do corpo.
  if (status === 404) return "user_not_found";
  return undefined;
}

export function interpretUserSubmitError(error: unknown, context: UserSubmitContext = "create"): UserSubmitFeedback {
  const reason = resolveUserReason(readErrorReason(error), readErrorStatus(error));
  if (reason && USER_REASON_FEEDBACK[reason]) return USER_REASON_FEEDBACK[reason];

  if (error instanceof Error && error.message) return { message: error.message };
  return { message: FALLBACK_MESSAGE[context] };
}

// ── Formatação de data ────────────────────────────────────────────────────────
export function formatUserDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";

  return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" }).format(date);
}

// ── Helpers de leitura tolerante ──────────────────────────────────────────────
function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function readErrorReason(error: unknown): string | undefined {
  if (error && typeof error === "object") {
    const direct = (error as { reason?: unknown }).reason;
    if (typeof direct === "string" && direct.trim()) return direct.trim();
    const nested = readRecord((error as { error?: unknown }).error);
    const nestedReason = nested?.reason;
    if (typeof nestedReason === "string" && nestedReason.trim()) return nestedReason.trim();
  }
  return undefined;
}

function readErrorStatus(error: unknown): number | undefined {
  if (error && typeof error === "object" && "status" in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number") return status;
  }
  return undefined;
}

function readArray(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

function readRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function readString(input: Record<string, unknown> | undefined, keys: readonly string[]): string | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function readNumber(input: Record<string, unknown> | undefined, keys: readonly string[]): number | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function normalize(value: string): string {
  return value.trim().toLowerCase();
}
