import type { Prisma } from "@prisma/client";

import { membershipBoundaries, todayBusinessDate, type MemberRow } from "../../economic-groups/membership.rules.js";
import { grantSharesGroupThrough, readGrantOrigin, readMembershipRows, readOriginMembershipRows } from "./grant-group-guard.js";
import { groupProbeClock } from "./group-peer-probe.js";

import { isPlatformRole, ORGANIZATION_VIEW_ROLE, RoleNotAssignableError, TENANT_ASSIGNABLE_ROLES, type TenantAssignableRole } from "../permissions/catalog.js";
import { accessManagementPowers, minActorRoleRank, minTenantRoleRank, resetTargetRank, targetOfficeRank } from "../permissions/role-hierarchy.js";
import { CoreSaasError } from "../types/core-saas.types.js";

// B-USERS-SEG-DESATIVADO (A6) — os dois conjuntos de chaves de papel são iguais, sem ordem e sem repetição.
export function hasSameRoleKeys(current: readonly string[], next: readonly string[]): boolean {
  const currentKeys = new Set(current);
  const nextKeys = new Set(next);

  if (currentKeys.size !== nextKeys.size) {
    return false;
  }

  for (const key of currentKeys) {
    if (!nextKeys.has(key)) {
      return false;
    }
  }

  return true;
}

export function assertRoleSnapshot(expected: readonly string[] | null | undefined, held: readonly string[]): void {
  if (expected === null) {
    throw new CoreSaasError(428, "PRECONDITION_REQUIRED", "user_roles_snapshot_required", "Read the roles before replacing them.");
  }
  if (expected !== undefined && !hasSameRoleKeys(expected, held)) {
    throw new CoreSaasError(409, "CONFLICT", "user_roles_stale", "The roles changed after they were read.");
  }
}

// -----------------------------------------------------------------------------------------------
// B-USERS-ACESSO-SEG (S3, Achado 2 do plano original, passo 1) — a TRAVA DO ADMINISTRADOR, numa
// decisão só, usada pelos dois caminhos de `updateUser` (memória e Prisma). O que ela recusa:
//   · o ator desativar a si mesmo                       → 409 cannot_deactivate_self;
//   · o ator tirar de si o papel de administrador        → 409 cannot_demote_self;
//   · a mudança deixar a organização sem administrador ATIVO, por desativação ou por rebaixamento
//                                                        → 409 last_tenant_admin.
// Administrador inativo não conta. Quem CONTA os outros administradores é o chamador: na memória,
// a leitura é síncrona; no Prisma, a contagem roda depois da trava da organização, num statement
// próprio (ver `prisma-core-saas.store.ts`).
// -----------------------------------------------------------------------------------------------

export const TENANT_ADMIN_ROLE = "tenant_admin" as const;

export type TenantAdminState = {
  readonly status: string;
  readonly isTenantAdmin: boolean;
};

export function assertSelfChangeAllowed(input: {
  readonly isSelf: boolean;
  readonly requestedStatus?: string;
  readonly current: TenantAdminState;
  readonly next: TenantAdminState;
}): void {
  if (!input.isSelf) {
    return;
  }

  if (input.requestedStatus === "inactive") {
    throw new CoreSaasError(409, "CONFLICT", "cannot_deactivate_self", "You cannot deactivate your own user.");
  }

  if (input.current.isTenantAdmin && !input.next.isTenantAdmin) {
    throw new CoreSaasError(
      409,
      "CONFLICT",
      "cannot_demote_self",
      "You cannot remove your own administrator role.",
    );
  }
}

// A mudança tira um administrador ATIVO de cena (ele deixa de ser administrador, ou deixa de estar
// ativo)? Só então a contagem dos outros administradores ativos decide.
export function removesActiveTenantAdmin(current: TenantAdminState, next: TenantAdminState): boolean {
  const activeAdminNow = current.status === "active" && current.isTenantAdmin;
  const activeAdminAfter = next.status === "active" && next.isTenantAdmin;

  return activeAdminNow && !activeAdminAfter;
}

export function lastTenantAdminError(): CoreSaasError {
  return new CoreSaasError(
    409,
    "CONFLICT",
    "last_tenant_admin",
    "The organization must keep at least one active administrator.",
  );
}

export function lastOrgWideAdminError(): CoreSaasError {
  return new CoreSaasError(
    409,
    "CONFLICT",
    "last_org_wide_admin",
    "Esta pessoa é a única que administra a empresa inteira. Dê esse acesso a outra pessoa antes.",
  );
}

// B-DEVADMUNICO-2412 (item 1-2) — quem ainda pode entrar como administrador da empresa inteira. Administrador da
// organização SEM alcance gravado vale como empresa inteira (o fallback); com pátio/filial/equipe/autoridade
// gravados, não. ORGANIZATION explícita também conta. A contagem roda DENTRO da transação que já trava a linha
// da organização, para duas reduções ao mesmo tempo ficarem em fila e o segundo reler o que o primeiro gravou.
export async function countOtherActiveOrgWideAdmins(
  tx: Prisma.TransactionClient,
  tenantId: string,
  excludeUserId: string,
): Promise<number> {
  const now = new Date();
  const [rows] = await tx.$queryRaw<Array<{ count: number }>>`
    SELECT count(DISTINCT u.id)::int AS count
    FROM users u
    JOIN user_role_assignments ura ON ura.tenant_id = u.tenant_id AND ura.user_id = u.id
    JOIN roles r ON r.id = ura.role_id AND r.key = ${TENANT_ADMIN_ROLE}
    WHERE u.tenant_id = ${tenantId}::uuid
      AND u.status = 'active'
      AND u.id <> ${excludeUserId}::uuid
      AND EXISTS (
        SELECT 1 FROM local_auth_credentials c
        WHERE c.tenant_id = u.tenant_id AND c.user_id = u.id
          AND c.must_change_password = false
          AND (c.locked_until IS NULL OR c.locked_until <= ${now}::timestamptz)
      )
      AND NOT EXISTS (
        SELECT 1 FROM mfa_enrollments m
        WHERE m.tenant_id = u.tenant_id AND m.user_id = u.id
          AND m.status = 'active' AND m.locked_until > ${now}::timestamptz
      )
      AND (
        NOT EXISTS (SELECT 1 FROM user_access_scopes s WHERE s.tenant_id = u.tenant_id AND s.user_id = u.id)
        OR EXISTS (SELECT 1 FROM user_access_scopes s WHERE s.tenant_id = u.tenant_id AND s.user_id = u.id AND s.scope_type = 'ORGANIZATION')
      )
  `;
  return rows?.count ?? 0;
}

// B-DEVADMUNICO-2412 (P-VOTOS-2512-39) — derrubar pelo grupo a última pessoa que ainda administra a organização
// (qualquer alcance) deixaria a empresa sem administrador ATIVO: a MESMA regra do updateUser (`last_tenant_admin`).
// Responde `true` só quando o alvo é administrador ativo AGORA e nenhum outro administrador ativo sobra. A presença
// do alvo e a contagem dos outros saem num único SELECT. A revogação de marca já travou a organização e consulta
// as contas na ordem em que desfaz as concessões.
export async function isLastActiveTenantAdmin(
  tx: Prisma.TransactionClient,
  tenantId: string,
  userId: string,
): Promise<boolean> {
  const [row] = await tx.$queryRaw<Array<{ target_is_admin: boolean; others: number }>>`
    SELECT
      EXISTS (
        SELECT 1
        FROM users u
        JOIN user_role_assignments ura ON ura.tenant_id = u.tenant_id AND ura.user_id = u.id
        JOIN roles r ON r.id = ura.role_id AND r.key = ${TENANT_ADMIN_ROLE}
        WHERE u.tenant_id = ${tenantId}::uuid
          AND u.id = ${userId}::uuid
          AND u.status = 'active'
      ) AS target_is_admin,
      (
        SELECT count(DISTINCT u.id)::int
        FROM users u
        JOIN user_role_assignments ura ON ura.tenant_id = u.tenant_id AND ura.user_id = u.id
        JOIN roles r ON r.id = ura.role_id AND r.key = ${TENANT_ADMIN_ROLE}
        WHERE u.tenant_id = ${tenantId}::uuid
          AND u.status = 'active'
          AND u.id <> ${userId}::uuid
      ) AS others
  `;
  return row?.target_is_admin === true && row?.others === 0;
}

type GrantOrigin = { readonly tenantId: string | null; readonly grantedOn: string };

export type GroupExitAccount = {
  readonly userId: string;
  readonly organizationWideAdmin: boolean;
  readonly grant: GrantOrigin | null;
};

export async function readActiveGroupExitAccounts(tx: Prisma.TransactionClient, tenantId: string): Promise<GroupExitAccount[]> {
  const now = new Date();
  const users = await tx.user.findMany({
    where: {
      tenant_id: tenantId,
      status: "active",
      OR: [
        { role_assignments: { some: { tenant_id: tenantId, role: { key: TENANT_ADMIN_ROLE } } } },
        { auth_identity_links: { some: { tenant_id: tenantId, attached_via: "concessao" } } },
      ],
    },
    select: {
      id: true,
      role_assignments: {
        where: { tenant_id: tenantId, role: { key: TENANT_ADMIN_ROLE } },
        select: { role_id: true },
      },
      local_auth_credentials: {
        where: { tenant_id: tenantId },
        select: { must_change_password: true, locked_until: true },
      },
      mfa_enrollments: {
        where: { tenant_id: tenantId, status: "active" },
        select: { locked_until: true },
      },
      access_scopes: { where: { tenant_id: tenantId }, select: { scope_type: true } },
      auth_identity_links: {
        where: { tenant_id: tenantId, attached_via: "concessao" }, select: { attached_via: true },
      },
    },
  });
  const accounts: GroupExitAccount[] = [];
  for (const user of users) {
    const organizationWide = user.access_scopes.length === 0 || user.access_scopes.some((scope) => scope.scope_type === "ORGANIZATION");
    // O convite é histórico. Só a credencial escolhida pelo usuário, livre de bloqueio, dá cobertura.
    const credential = user.local_auth_credentials[0];
    const canSignIn = credential?.must_change_password === false &&
      (credential.locked_until === null || credential.locked_until <= now) &&
      !user.mfa_enrollments.some(({ locked_until }) => locked_until !== null && locked_until > now);
    const grant = user.auth_identity_links.length > 0 ? await readGrantOrigin(tx, tenantId, user.id) : null;
    accounts.push({
      userId: user.id,
      organizationWideAdmin: user.role_assignments.length > 0 && organizationWide && canSignIn,
      grant: user.auth_identity_links.length === 0 ? null : {
        tenantId: grant?.origin_tenant_id ?? null,
        grantedOn: grant ? todayBusinessDate(grant.created_at) : "",
      },
    });
  }
  return accounts;
}

export function grantRemainsOn(account: GroupExitAccount, tenantId: string, day: string, rows: ReadonlyMap<string, readonly MemberRow[]>): boolean {
  if (account.grant === null) return true;
  const originId = account.grant.tenantId;
  return originId !== null && grantSharesGroupThrough(
    tenantId, originId, account.grant.grantedOn, day, rows.get(tenantId) ?? [], rows.get(originId) ?? [],
  );
}

/** Com o tenant travado, compara cada perda futura usando os administradores do estado pretendido. */
export async function assertScheduledExitAdminCoverage(
  tx: Prisma.TransactionClient,
  tenantId: string,
  removedUserIds: readonly string[],
): Promise<void> {
  const admins = (await readActiveGroupExitAccounts(tx, tenantId)).filter((user) => user.organizationWideAdmin);
  const removed = new Set(removedUserIds);
  const remaining = admins.filter((user) => !removed.has(user.userId));
  if (remaining.length === admins.length || remaining.length === 0 || remaining.some(({ grant }) => grant === null)) return;

  const today = todayBusinessDate(groupProbeClock.now());
  const ownRows = await readMembershipRows(tx, tenantId);
  const rows = new Map<string, MemberRow[]>([[tenantId, ownRows]]);
  for (const { grant } of admins) {
    if (grant?.tenantId && !rows.has(grant.tenantId)) {
      rows.set(grant.tenantId, await readOriginMembershipRows(tx, tenantId, grant.tenantId, ownRows));
    }
  }
  const futureLossDays = [...new Set(admins.flatMap((account) => {
    const grant = account.grant;
    if (!grant?.tenantId) return [];
    const from = grant.grantedOn < today ? grant.grantedOn : today;
    if (!grantRemainsOn(account, tenantId, from, rows)) return [];
    const loss = membershipBoundaries([...ownRows, ...(rows.get(grant.tenantId) ?? [])], from)
      .find((day) => !grantRemainsOn(account, tenantId, day, rows));
    // A perda já vale na meia-noite SP, mesmo que a conta ainda aguarde o primeiro uso para registrar a baixa.
    return loss ? [loss < today ? today : loss] : [];
  }))].sort();

  for (const day of futureLossDays) {
    if (remaining.some((account) => grantRemainsOn(account, tenantId, day, rows))) continue;
    if (!admins.some((account) => grantRemainsOn(account, tenantId, day, rows))) continue;
    const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { name: true } });
    throw new CoreSaasError(
      409,
      "CONFLICT",
      "last_admin_for_scheduled_group_exit",
      `A organização ${tenant.name} precisa manter um administrador da empresa inteira após a saída agendada.`,
    );
  }
}

export function actorAssignsTenantAdmin(actorRoles: readonly string[]): boolean {
  return actorRoles.includes(TENANT_ADMIN_ROLE) || actorRoles.some((role) => isPlatformRole(role));
}

export function assertTenantAdminAssignmentAllowed(input: {
  readonly actorRoles: readonly string[] | undefined;
  readonly currentRoles: readonly string[];
  readonly nextRoles: readonly string[] | undefined;
}): void {
  if (input.actorRoles === undefined) return;
  if (input.nextRoles === undefined || !input.nextRoles.includes(TENANT_ADMIN_ROLE)) return;
  if (input.currentRoles.includes(TENANT_ADMIN_ROLE)) return;
  if (actorAssignsTenantAdmin(input.actorRoles)) return;
  throw new RoleNotAssignableError(TENANT_ADMIN_ROLE);
}

// Mesmo status e mesmo `reason` da recusa da B1; só a frase muda: português simples, sem a chave do perfil, e diz
// a quem pedir.
class RoleAboveActorError extends RoleNotAssignableError {
  constructor(role: string) {
    super(role);
    this.message = "Você só pode dar perfis abaixo do seu. Peça ao administrador da organização.";
  }
}

// Quem não tem posição para dar perfil nenhum: mesma forma, outra frase.
class ActorCannotGrantRolesError extends RoleNotAssignableError {
  constructor(role: string) {
    super(role);
    this.message = "Só o administrador ou o gestor de unidade pode dar perfis. Peça a um deles.";
  }
}

// B-USERS-CONCESSAO-PAINEL — a "Visão da organização" não se dá pela lista de perfis (criar ou editar pessoa), nem por
// administrador: só pela rota estreita, que confere a permissão própria, o alcance de quem dá e a posição da pessoa.
class OrganizationViewNotAProfileError extends RoleNotAssignableError {
  constructor() {
    super(ORGANIZATION_VIEW_ROLE);
    this.message = "A Visão da organização não é um perfil. Use o controle próprio dela na ficha da pessoa.";
  }
}

// Enumeração FECHADA de quem dá perfil além do administrador e da plataforma. Perfil novo nasce sem poder.
const ROLE_GRANTING_ROLES = new Set<string>(["legacy_unit_manager", "legacy_unit_authority_manager"]);

// B-GRAVE-HIERARQUIA-ACESSO B2 + EMENDA B2-SOMA — só o administrador, a plataforma e o gestor de unidade dão perfil
// (D-DONO-2212-SO-ADMIN-E-GESTOR-CRIAM-USUARIO); o gestor, só perfil de degrau MENOR que o dele e nunca perfil que
// também cuida de acessos (D-DONO-2212-CINCO-NA-RECOMENDACAO item 1). Os perfis da pessoa se somam
// (D-DONO-2212-PERFIS-SOMAM-SEM-BOTAO): a posição vem só dos perfis de gestor, e qualquer outro perfil dela não
// aumenta nem tira. `actor.permissions` não entra: concessão individual e complemento não abrem a porta. Vale para o
// ato de dar o perfil: papel que o alvo já tem não conta. Os resets de senha e de 2º fator
// têm régua própria para quem age (`resetActorRank`). Chamada sem ator é fluxo interno de
// plataforma (censo TB-09).
export function assertRoleAssignmentWithinHierarchy(input: {
  readonly actorRoles: readonly string[] | undefined;
  readonly currentRoles: readonly string[];
  readonly nextRoles: readonly string[] | undefined;
}): void {
  if (input.actorRoles === undefined || input.nextRoles === undefined) return;
  if (input.nextRoles.includes(ORGANIZATION_VIEW_ROLE) && !input.currentRoles.includes(ORGANIZATION_VIEW_ROLE)) {
    throw new OrganizationViewNotAProfileError(); // B-USERS-CONCESSAO:so-rota-estreita
  }
  if (actorAssignsTenantAdmin(input.actorRoles)) return;
  const added = input.nextRoles.filter((role) => !input.currentRoles.includes(role));
  if (added.length === 0) return;
  const granting = input.actorRoles.filter((role) => ROLE_GRANTING_ROLES.has(role));
  if (granting.length === 0) throw new ActorCannotGrantRolesError(added[0]!);
  const actorRank = minActorRoleRank(granting);
  const refused = added.find((role) => resetTargetRank([role], []) <= actorRank);
  if (refused !== undefined) throw new RoleAboveActorError(refused);
}

// B-USUARIOS-POR-PATIO F2 — os perfis que o ator PODE dar, pela mesma régua da guarda acima, para a tela só oferecer
// esses (viewer.assignableRoles). A "Visão da organização" sai da lista (é a rota estreita, nunca a lista de perfis).
export function assignableRolesFor(actorRoles: readonly string[]): readonly TenantAssignableRole[] {
  if (actorAssignsTenantAdmin(actorRoles)) {
    return TENANT_ASSIGNABLE_ROLES.filter((role) => role !== ORGANIZATION_VIEW_ROLE);
  }
  const granting = actorRoles.filter((role) => ROLE_GRANTING_ROLES.has(role));
  if (granting.length === 0) return [];
  const actorRank = minActorRoleRank(granting);
  return TENANT_ASSIGNABLE_ROLES.filter((role) => role !== ORGANIZATION_VIEW_ROLE && resetTargetRank([role], []) > actorRank);
}

export function targetNotManageableError(): CoreSaasError {
  return new CoreSaasError(
    403,
    "FORBIDDEN",
    "target_not_manageable",
    "Esta pessoa tem cargo igual ou maior que o seu, é de outra unidade ou cuida de acessos que você não pode mudar. Peça ao administrador da organização para fazer esta mudança.",
  );
}

// B-HIER-SUPERIOR (D-DONO-2212-RODADA-9 item 2) — quem não é administrador só desativa, reativa, renomeia ou tira
// perfil de quem está ABAIXO dele. A posição de quem age é a do melhor perfil (os perfis se somam); permissão avulsa
// não sobe a posição. A do alvo é a régua da redefinição de senha: quem cuida de acessos vale como administrador.
// EXCEÇÃO do gestor de unidade (D-DONO-2212-HIERARQUIA-PELO-CARGO): para quem cuida de acessos na unidade dele, vale o
// cargo. `reachesAccessManager` diz as condições; sem todas elas, a pessoa segue protegida.
// Administrador, plataforma e a própria pessoa ficam fora; reenviar tudo igual não é mudança. Qualquer mudança no conjunto
// de perfis conta, inclusive acrescentar (B-USUARIOS-POR-PATIO): ela encerra as sessões da pessoa. Mudar o alcance dela
// (`changesReach`) segue a mesma régua. Chamada sem ator é fluxo interno.
export function assertTargetBelowActor(input: {
  readonly actorRoles: readonly string[] | undefined;
  readonly isSelf: boolean;
  readonly currentRoles: readonly string[];
  readonly heldPermissionKeys: readonly string[];
  readonly changesName: boolean;
  readonly changesStatus: boolean;
  readonly nextRoles: readonly string[] | undefined;
  readonly changesReach?: boolean;
  // Só o caminho do banco preenche os dois, lidos sob a trava da organização. Ausentes, a exceção não existe.
  readonly actorHeldPermissionKeys?: readonly string[];
  readonly targetWithinActorReach?: boolean;
}): void {
  const { nextRoles } = input;
  if (input.actorRoles === undefined || input.isSelf) return;
  if (actorAssignsTenantAdmin(input.actorRoles)) return; // HIER-SUP:administrador
  const changesRoles = nextRoles !== undefined && (input.currentRoles.some((role) => !nextRoles.includes(role)) || nextRoles.some((role) => !input.currentRoles.includes(role))); // HIER-SUP:tira
  if (!input.changesName && !input.changesStatus && !changesRoles && input.changesReach !== true) return; // HIER-SUP:sem-mudanca
  const actorRank = minTenantRoleRank(input.actorRoles); // HIER-SUP:ator
  if (resetTargetRank(input.currentRoles, input.heldPermissionKeys) > actorRank) return; // HIER-SUP:compara
  if (reachesAccessManager(input, input.actorRoles, actorRank)) return;
  throw targetNotManageableError();
}

// O que os PERFIS da pessoa dão, menos o que lhe foi negado. Concessão individual não entra: ela não amplia quem o
// gestor de unidade pode mudar.
export function permissionKeysByRole(
  people: ReadonlyArray<{
    readonly role_assignments: ReadonlyArray<{ readonly role: { readonly role_permissions: ReadonlyArray<{ readonly permission: { readonly key: string } }> } }>;
    readonly permission_grants: ReadonlyArray<{ readonly permission: { readonly key: string } }>;
  }>,
): string[] {
  return people.flatMap((person) => {
    const denied = new Set(person.permission_grants.map(({ permission }) => permission.key));
    return person.role_assignments
      .flatMap(({ role }) => role.role_permissions.map(({ permission }) => permission.key))
      .filter((key) => !denied.has(key));
  });
}

function isUnitManager(actorRoles: readonly string[] | undefined): boolean {
  return actorRoles?.some((role) => ROLE_GRANTING_ROLES.has(role)) ?? false;
}

// As quatro condições da exceção, todas obrigatórias: quem age é gestor de unidade; a pessoa está inteira no alcance
// dele; o cargo dela é menor; e ela não tem poder de gestão de acesso que ele não tenha.
function reachesAccessManager(
  input: Pick<
    Parameters<typeof assertTargetBelowActor>[0],
    "currentRoles" | "heldPermissionKeys" | "actorHeldPermissionKeys" | "targetWithinActorReach"
  >,
  actorRoles: readonly string[],
  actorRank: number,
): boolean {
  if (!isUnitManager(actorRoles)) return false; // HIER-CARGO:gestor
  if (input.targetWithinActorReach !== true) return false; // HIER-CARGO:alcance
  if (targetOfficeRank(input.currentRoles) <= actorRank) return false; // HIER-CARGO:cargo
  const actorPowers = accessManagementPowers([], input.actorHeldPermissionKeys ?? []);
  return [...accessManagementPowers(input.currentRoles, input.heldPermissionKeys)].every((power) => actorPowers.has(power)); // HIER-CARGO:poder
}

// B-USERS-CONCESSAO-PAINEL — dar ou tirar a "Visão da organização" segue a hierarquia (D-DONO-2212-RODADA-9 item 2): quem
// não é administrador só mexe em quem está ABAIXO dele, ou em si mesmo (D-DONO-1711-GESTOR-CONCEDE). A posição da pessoa é a
// da redefinição de senha: quem cuida de acessos vale como administrador. Chamada sem ator é fluxo interno.
export function assertOrganizationViewTargetBelowActor(input: {
  readonly actorRoles: readonly string[] | undefined;
  readonly isSelf: boolean;
  readonly targetRoles: readonly string[];
  readonly targetPermissionKeys: readonly string[];
}): void {
  if (input.actorRoles === undefined || input.isSelf) return;
  if (actorAssignsTenantAdmin(input.actorRoles)) return;
  if (resetTargetRank(input.targetRoles, input.targetPermissionKeys) > minTenantRoleRank(input.actorRoles)) return; // B-USERS-CONCESSAO:hierarquia
  throw new CoreSaasError(
    403,
    "FORBIDDEN",
    "target_not_manageable",
    "Esta pessoa tem posição igual ou maior que a sua. Peça ao administrador da organização.",
  );
}
