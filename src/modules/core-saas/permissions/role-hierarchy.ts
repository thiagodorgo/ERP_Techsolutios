import { canonicalizePermission, getRolePermissions, type Permission, type TenantAssignableRole } from "./catalog.js";
import { LEGACY_ACCESS_ROLE_KEYS } from "./legacy-access.catalog.js";

// B-GRAVE-HIERARQUIA-ACESSO B2 — a régua pura de hierarquia dos papéis da organização, num lugar só. Veio, sem
// mudança de corpo, de `auth/services/identity-link.service.ts` (reset do 2º fator e da senha); a atribuição de
// perfil (`services/tenant-admin-guard.ts`) usa a mesma. Este módulo só importa os dois catálogos.

// B-GRAVE-M11-2FA-RESET (E-850, §3.6 do plano; D-DONO-0712-2FA-HIERARQUIA-A, Q1 = A) — régua de
// hierarquia dos papéis DE TENANT: número MENOR = papel MAIS ALTO. `tenant_admin` e os papéis de
// plataforma estão FORA da comparação (§3.2 passo 4b).
// VOLTA A-952-01 (em-2fa-952-fb-954, §2 item 3): os `legacy_*` PRINCIPAIS deixam de ficar todos no
// degrau mais baixo e ocupam o degrau do perfil canônico equivalente (inclusão de permissões medida no
// catálogo); os 10 `legacy_complement_*` seguem em `UNRANKED_TENANT_ROLE_RANK`, porque complemento não
// é perfil — soma a um principal. A tabela é o degrau do NOME; o PODER do par vem de `resetTargetRank`.
// A cobertura é exaustiva POR TIPO: papel novo em `TenantAssignableRole` sem entrada aqui
// quebra o `npm run check` (`satisfies`) — a omissão nunca vira permissão.
const TENANT_ROLE_RANK = {
  tenant_admin: 0,
  manager: 1,
  operator: 2,
  finance: 3,
  field_dispatcher: 4,
  inventory: 5,
  field_technician: 6,
  technician: 7,
  auditor: 8,
  viewer: 9,
  support: 10,
  legacy_consultation: 9,
  legacy_management_consultation: 8,
  legacy_yard_operator: 5,
  legacy_release_operator: 4,
  legacy_yard_supervisor: 2,
  legacy_unit_manager: 1,
  legacy_unit_authority_manager: 1,
  legacy_finance: 3,
  legacy_complement_void_impound: 11,
  legacy_complement_revert_release: 11,
  legacy_complement_issue_fiscal_document: 11,
  legacy_complement_manage_fiscal_documents: 11,
  legacy_complement_read_fiscal_documents: 11,
  legacy_complement_manage_financial_titles: 11,
  legacy_complement_manage_users: 11,
  legacy_complement_notify_presentations: 11,
  legacy_complement_transport_authorizations: 11,
  legacy_complement_management_reports: 11,
  organization_view: 11, // concessão de leitura, soma a um perfil: não sobe nem desce a posição de ninguém
} as const satisfies Record<TenantAssignableRole, number>;

// Papel fora da régua — ou conjunto vazio — fica no degrau mais BAIXO: falha fechada para o ATOR, que
// assim não alcança ninguém. VOLTA A-952-01 (R1): "fora da régua" é a chave que NÃO é, letra por letra,
// uma chave de `TENANT_ROLE_RANK` — maiúscula, espaço, papel de plataforma ou papel inventado contam
// como DESCONHECIDOS e não são normalizados. No ATOR o desconhecido vale este degrau; no ALVO vale
// `ACCESS_MANAGER_RANK`. Os papéis do alvo chegam aqui já filtrados pelo passo 4 (`isPlatformRole`) e
// vêm da tabela `roles`, provisionada a partir deste mesmo catálogo.
const UNRANKED_TENANT_ROLE_RANK = 11;

// Chave canônica = a que é, letra por letra, uma chave da régua. `isTenantAssignableRole` normaliza
// (`trim` + minúsculas) e por isso deixava passar "Manager": `TENANT_ROLE_RANK["Manager"]` é
// `undefined`, `Math.min(11, undefined)` é `NaN` e toda comparação com `NaN` é falsa — no head, alvo
// com a chave fora da forma exata nunca era recusado pela régua (R1, medido por execução).
function isCanonicalTenantRoleKey(role: string): role is TenantAssignableRole {
  return Object.hasOwn(TENANT_ROLE_RANK, role);
}

function tenantRoleRankOf(role: string): number {
  return isCanonicalTenantRoleKey(role) ? TENANT_ROLE_RANK[role] : UNRANKED_TENANT_ROLE_RANK;
}

// O papel MAIS ALTO do conjunto = o MENOR número da régua (§3.6). Depois da VOLTA A-952-01 é usada em
// `resetTargetRank`, em `resetActorRank` e na guarda de editar pessoa (`tenant-admin-guard.ts`).
export function minTenantRoleRank(roles: readonly string[]): number {
  return roles.reduce((lowest, role) => Math.min(lowest, tenantRoleRankOf(role)), UNRANKED_TENANT_ROLE_RANK);
}

// VOLTA A-952-01 (§2 item 1 da emenda) — lista FECHADA das permissões que dão PODER DE GESTÃO DE
// ACESSO: o par que carrega uma delas fica no degrau do `tenant_admin`, porque ele muda quem tem
// acesso. Tratá-lo como degrau mais baixo era o buraco do A-952-01 (o Gestor de unidade carrega
// users.manage e roles.manage pelo perfil e ainda assim era lido como o último degrau, então qualquer
// ator menor lhe redefinia o 2º fator). Leitura do planejador, declarada (§A6): quem administra acesso
// vale como `tenant_admin`. O censo do T-32 segura permissão nova sem classificação.
export const ACCESS_MANAGEMENT_PERMISSIONS = [
  "users.manage",
  "roles.manage",
  "tenant.manage",
  "sessions:revoke",
  "authority_credentials:manage",
  "platform:users:create_admin",
] as const satisfies readonly Permission[];

const ACCESS_MANAGER_RANK = 0;

const accessManagementPermissionKeys = new Set<string>(ACCESS_MANAGEMENT_PERMISSIONS);

// Compara a chave CRUA e a CANÔNICA: a permissão persistida em `role_permissions` e em
// `user_permission_grants` pode vir fora da forma do catálogo, e a mesma chave com caixa ou espaço
// diferentes continua sendo reconhecida — não é por um espaço a mais que um administrador de acesso
// deixa de ser alcançado.
function isAccessManagementPermission(key: string): boolean {
  return accessManagementPermissionKeys.has(key) || accessManagementPermissionKeys.has(canonicalizePermission(key) ?? key);
}

// Poder pelo CATÁLOGO. Recebe só chave canônica — a linha 2 de `resetTargetRank` já recusou as demais
// — porque `getRolePermissions` indexa a chave crua (`catalog.ts`).
function catalogRoleManagesAccess(role: TenantAssignableRole): boolean {
  return getRolePermissions(role).some(isAccessManagementPermission);
}

// VOLTA A-952-01 (§4 item 3 da emenda, com a ORDEM do R1) — degrau do ALVO (o par da organização do
// ator e cada par da família). Mede o PODER, não só o NOME. As quatro linhas de decisão são ÂNCORAS de
// mutação (M18..M21): ordem e literais não mudam sem emenda.
export function resetTargetRank(roleKeys: readonly string[], heldPermissionKeys: readonly string[]): number {
  if (heldPermissionKeys.some(isAccessManagementPermission)) return ACCESS_MANAGER_RANK;
  if (roleKeys.some((role) => !isCanonicalTenantRoleKey(role))) return ACCESS_MANAGER_RANK;
  if (roleKeys.filter(isCanonicalTenantRoleKey).some(catalogRoleManagesAccess)) return ACCESS_MANAGER_RANK;
  return minTenantRoleRank(roleKeys);
}

// D-DONO-0912-HIERARQUIA-3-SIM (D1/D2) — o Gestor de unidade redefine o 2º fator de quem está ABAIXO
// dele: `legacy_unit_manager` e `legacy_unit_authority_manager` entram na régua com o degrau da tabela
// (1). Todo OUTRO papel legado — os outros 6 principais e os 10 complementos, inclusive o "Gestão de
// usuários" — segue sem alcance nenhum, e chave fora da forma exata também (R1). O poder do ATOR nunca
// sobe o degrau dele além do que a tabela diz: é exatamente o buraco que a Q1 fechou.
const LEGACY_ACTOR_ROLES_WITH_REACH = new Set<string>([
  "legacy_unit_manager",
  "legacy_unit_authority_manager",
]);

const legacyActorRoles = new Set<string>(LEGACY_ACCESS_ROLE_KEYS);

// Degrau do ATOR: o MENOR número entre os papéis do claim, ou o degrau mais baixo assim que aparece
// uma chave desconhecida ou um legado sem alcance. Falha fechada — nunca `NaN`.
export function minActorRoleRank(roles: readonly string[]): number {
  let lowest = UNRANKED_TENANT_ROLE_RANK;

  for (const role of roles) {
    if (!isCanonicalTenantRoleKey(role)) return UNRANKED_TENANT_ROLE_RANK;
    if (legacyActorRoles.has(role) && !LEGACY_ACTOR_ROLES_WITH_REACH.has(role)) return UNRANKED_TENANT_ROLE_RANK;
    lowest = Math.min(lowest, TENANT_ROLE_RANK[role]);
  }

  return lowest;
}

// B-HIER-SUPERIOR (D-DONO-2212-RODADA-15 item 2) — degrau de quem REDEFINE senha ou 2º fator. O gestor de unidade com
// outro perfil somado mantém a posição de gestor: os perfis se somam, e o segundo não tira nem aumenta. Quem não é
// gestor de unidade segue em `minActorRoleRank`, com as mesmas recusas de sempre.
export function resetActorRank(roles: readonly string[]): number {
  if (roles.some((role) => LEGACY_ACTOR_ROLES_WITH_REACH.has(role))) return minTenantRoleRank(roles); // HIER-SUP:gestor-somado
  return minActorRoleRank(roles);
}

// D-DONO-2212-HIERARQUIA-PELO-CARGO (B-HIER-SUPERIOR) — o CARGO do alvo: só o degrau do NOME na tabela, sem o poder das
// permissões. Chave fora do catálogo ou fora da forma exata vale como `tenant_admin`: falha fechada para o ALVO.
export function targetOfficeRank(roleKeys: readonly string[]): number {
  if (roleKeys.some((role) => !isCanonicalTenantRoleKey(role))) return ACCESS_MANAGER_RANK; // HIER-CARGO:catalogo
  return minTenantRoleRank(roleKeys);
}

// As permissões de gestão de acesso que os perfis (pelo catálogo) e as chaves do banco dão, na forma canônica.
export function accessManagementPowers(roleKeys: readonly string[], heldPermissionKeys: readonly string[]): ReadonlySet<string> {
  const fromCatalog = roleKeys.filter(isCanonicalTenantRoleKey).flatMap((role) => getRolePermissions(role));
  return new Set([...fromCatalog, ...heldPermissionKeys].filter(isAccessManagementPermission).map((key) => canonicalizePermission(key) ?? key));
}
