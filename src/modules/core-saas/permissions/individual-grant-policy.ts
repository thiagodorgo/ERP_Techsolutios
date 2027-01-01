import { recordRequestAuditBestEffort } from "../audit/audit-request-context.js";
import type { RequestHandler } from "express";
import { SCREEN_ACCESS_CATALOG, composeEffectiveScreenPermissions, type ScreenAccessEntry } from "../../navigation/screen-access.registry.js";
import { NAVIGATION_REGISTRY } from "../../navigation/navigation.registry.js";
import { CoreSaasError, type AuthenticatedActor, type UpsertUserPermissionGrantInput, type UserPermissionGrant } from "../types/core-saas.types.js";
import { PERMISSION_CATALOG, isValidPermission, type Permission } from "./catalog.js";

export type ScreenGrantPolicy = {
  readonly mode: "view" | "use";
  readonly allow: Permission[];
  readonly deny: Permission[];
  readonly moduleKey?: string;
};

const grantingRoles = new Set(["tenant_admin", "legacy_unit_manager", "legacy_unit_authority_manager"]);
const allModules = [...new Set(SCREEN_ACCESS_CATALOG.flatMap(({ modules }) => modules))];
const navigation = new Map(NAVIGATION_REGISTRY.flatMap((item) => [item, ...(item.children ?? [])]).map((item) => [item.id, item]));
const additionalActions: Readonly<Record<string, readonly string[]>> = {
  "inventory.items": ["inventory_items:read", "stock_movements:read", "cycle_counts:read"],
  "tenant.usersWeb": ["users.read"], "tenant.userSessions": ["sessions:read"],
  "registry.customers": ["customers:read"], "registry.branches": ["branches:read"],
  "registry.suppliers": ["suppliers:read"], "registry.teams": ["teams:read"],
  "registry.operatorProfiles": ["operator_profiles:read"], "registry.priceTables": ["price_tables:read"],
  "registry.tags": ["tags:read"], "registry.vehicleTypes": ["vehicle_types:read"],
  "registry.cities": ["geographic:read"], "registry.holidays": ["holidays:read"], "registry.pois": ["pois:read"],
  "operations.approvals": ["work_orders:read"], "finance.commissions": ["commissions:read"],
  "finance.payouts": ["payouts:read"], "patios.cash": ["charging:settle", "screen:impound_settlement"],
  "reports.processMovements": ["reports:read", "reports:yard_in_out"],
  "reports.removals": ["reports:read", "reports:yard_removals"],
  "reports.stock": ["reports:read", "reports:money:read"],
  "reports.billing": ["reports:read", "reports:money:read"],
  "reports.financialTitles": ["reports:read", "reports:money:read"],
  "reports.monthlyAuthority": ["reports:read", "reports:money:read"],
  "reports.noticeEdict": ["impound:notice_edict"], "registry.authorityUnits": ["authority_units:read"],
};

function refusal(reason: string, message: string): never {
  throw new CoreSaasError(403, "FORBIDDEN", reason, message);
}

export const requireIndividualGrantRole: RequestHandler = async (request, response, next) => {
  if (!request.tenantContext?.roles.some((role) => grantingRoles.has(role))) {
    await recordRequestAuditBestEffort(request, {
      action: "permission.denied", resourceType: "http_route", resourceId: `${request.method} ${request.path}`,
      outcome: "denied", severity: "warning",
      metadata: { reason: "individual_grant_role_required", requiredPermissions: [],
        roles: request.tenantContext?.roles ?? [], permissions: request.tenantContext?.permissions ?? [] },
    });
    response.status(403).json({ error: { code: "FORBIDDEN", reason: "individual_grant_role_required",
      message: "Só o administrador ou o gestor de unidade pode alterar acessos individuais." } });
    return;
  }
  next();
};

export function assertIndividualGrantActor(actor: AuthenticatedActor, userId: string, groupManager: boolean): void {
  if (groupManager) return;
  if (!actor.roles.some((role) => grantingRoles.has(role)) || !actor.permissions.includes("users.manage")) {
    refusal("individual_grant_role_required", "Só o administrador ou o gestor de unidade com gestão de usuários pode alterar acessos individuais.");
  }
  if (actor.userId.toLowerCase() === userId.toLowerCase()) {
    refusal("individual_grant_self_forbidden", "Só o gestor do grupo pode alterar o próprio acesso. Peça a aprovação dele.");
  }
}

function heldPermissions(actor: AuthenticatedActor): Set<string> {
  return new Set(composeEffectiveScreenPermissions(actor.permissions, allModules,
    (actor as AuthenticatedActor & { deniedPermissions?: readonly string[] }).deniedPermissions ?? []));
}

export function assertIndividualPermissionHeld(actor: AuthenticatedActor, permission: string, groupManager: boolean): void {
  if (permission.startsWith("platform:") || permission.startsWith("screen:platform.")) {
    refusal("individual_grant_platform_forbidden", "Acesso da plataforma não pode ser concedido dentro da organização.");
  }
  if (!groupManager && !heldPermissions(actor).has(permission)) {
    refusal("individual_grant_permission_missing", "Você não possui este acesso. Peça ao gestor do grupo.");
  }
}

const family = (key: string) => key.split(/[:.]/)[0]!;
export const isReadAction = (key: string): boolean => /(?:^|[:.])(?:read(?:_[a-z_]+)?|view|list)(?:$|:)/.test(key);

function screenActions(screen: ScreenAccessEntry): string[] {
  const item = navigation.get(screen.id);
  return [...new Set([...screen.actionPermissions, ...(item?.requiredPermissions ?? []),
    ...(item?.requiredAllPermissions ?? []), ...(additionalActions[screen.id] ?? [])])];
}

function selectedScreens(input: UpsertUserPermissionGrantInput): ScreenAccessEntry[] {
  const screen = SCREEN_ACCESS_CATALOG.find((entry) => entry.permission === input.permission || entry.gatePermissions.includes(input.permission));
  if (!screen || screen.id.startsWith("platform.")) return [];
  if (!input.moduleKey) return [screen];
  if (!screen.modules.includes(input.moduleKey)) throw new CoreSaasError(400, "BAD_REQUEST", "invalid_grant_module", "O módulo não corresponde à tela escolhida.");
  return SCREEN_ACCESS_CATALOG.filter((entry) => !entry.id.startsWith("platform.") && entry.modules.includes(input.moduleKey!)
    && navigation.get(entry.id)?.status !== "planned");
}

function moneyPermission(permission: string): boolean {
  return /^(?:financial_|finance[.:]|inventory_items:|stock_movements:|cycle_counts:|inventory[.:]|service_quotes:|charging:|cheques:|payouts:|billing:|invoices:|payments:|commissions:|expense_|fiscal_|fuel_logs:|maintenance_orders:|fines:|insurance_policies:|damages:|professional_statements:|purchase_orders:|purchase_quotes:|price_tables:|tariffs:|cost_centers:|reports:(?:money:|billing|receipts|services_by_vehicle)|legacy_archive:read_financial|work_order_financials:)/.test(permission)
    || /^screen:(?:finance\.|fleet\.(?:fuel|maintenance|fines|insurance|damages|statement|purchase-orders)|impound_(?:settlement|charges|online_payment)|owner_portal_payment|financial_receipt_detail)/.test(permission);
}

export function grantRequiresExpiration(input: UpsertUserPermissionGrantInput): boolean {
  return moneyPermission(input.permission) || selectedScreens(input).some((screen) => screen.modules.includes("finance") || screenActions(screen).some(moneyPermission));
}

/** Captura as ações de hoje. Permissão nova no catálogo nunca amplia um allow antigo. */
export function buildIndividualGrantPolicy(input: UpsertUserPermissionGrantInput, actor: AuthenticatedActor, groupManager: boolean): ScreenGrantPolicy | null {
  const mode = input.accessMode ?? "view";
  if (mode !== "view" && mode !== "use") throw new CoreSaasError(400, "BAD_REQUEST", "invalid_access_mode", "Escolha Ver ou Usar.");
  const screens = selectedScreens(input);
  if (!screens.length) {
    if (input.moduleKey || input.accessMode) throw new CoreSaasError(400, "BAD_REQUEST", "invalid_grant_screen", "Escolha uma tela válida da organização.");
    if (input.effect === "allow") assertIndividualPermissionHeld(actor, input.permission, groupManager);
    return null;
  }
  const allow = new Set<Permission>();
  const deny = new Set<Permission>();
  const held = heldPermissions(actor);
  for (const screen of screens) {
    const seeds = screenActions(screen);
    const families = new Set(seeds.filter((key) => !key.startsWith("screen:")).map(family));
    const actions = PERMISSION_CATALOG.filter((key) => !key.startsWith("screen:") && families.has(family(key)));
    const read = actions.filter(isReadAction);
    const write = actions.filter((key) => !isReadAction(key));
    if (input.effect === "deny") {
      for (const key of [screen.permission, ...screen.gatePermissions, ...actions]) if (isValidPermission(key)) deny.add(key);
      continue;
    }
    // Uma tela de execução/criação sem leitura não abre em Ver.
    if (mode === "view" && seeds.length > 0 && !seeds.some((key) => !key.startsWith("screen:") && isReadAction(key))) {
      if (input.moduleKey) continue;
      throw new CoreSaasError(400, "BAD_REQUEST", "screen_view_unavailable", "Esta tela só está disponível em Usar.");
    }
    for (const key of [screen.permission, ...screen.gatePermissions]) {
      assertIndividualPermissionHeld(actor, key, groupManager);
      if (isValidPermission(key)) allow.add(key);
    }
    const owned = (mode === "view" ? read : actions).filter((key) => groupManager || held.has(key));
    if (actions.length > 0 && owned.length === 0) refusal("individual_grant_permission_missing", "Você não possui este acesso. Peça ao gestor do grupo.");
    if (mode === "use" && write.length > 0 && !write.some((key) => groupManager || held.has(key))) {
      refusal("individual_grant_use_forbidden", "Você só possui consulta nesta tela. Libere Ver ou peça ao gestor do grupo.");
    }
    for (const key of [...owned, ...seeds.filter((key) => key.startsWith("screen:"))]) {
      assertIndividualPermissionHeld(actor, key, groupManager);
      if (isValidPermission(key)) allow.add(key);
    }
    if (mode === "view") for (const key of write) deny.add(key);
  }
  if (input.effect === "allow" && allow.size === 0) throw new CoreSaasError(400, "BAD_REQUEST", "screen_view_unavailable", "Não há telas disponíveis para esse acesso.");
  return { mode, allow: [...allow], deny: [...deny], ...(input.moduleKey ? { moduleKey: input.moduleKey } : {}) };
}

/** Dados antigos sem política conservam o comportamento anterior até nova autorização. */
export function readScreenGrantPolicy(value: unknown): ScreenGrantPolicy | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const policy = value as Record<string, unknown>;
  if ((policy.mode !== "view" && policy.mode !== "use") || !Array.isArray(policy.allow) || !Array.isArray(policy.deny)
    || !policy.allow.every((key) => typeof key === "string" && isValidPermission(key))
    || !policy.deny.every((key) => typeof key === "string" && isValidPermission(key))) return null;
  return { mode: policy.mode, allow: policy.allow as Permission[], deny: policy.deny as Permission[],
    ...(typeof policy.moduleKey === "string" ? { moduleKey: policy.moduleKey } : {}) };
}

/** Remover uma restrição também pode devolver ações do perfil ou de outro allow. */
export function restoredGrantPermissions(grant: UserPermissionGrant, profilePermissions: readonly Permission[] | null,
  grants: readonly UserPermissionGrant[], now = new Date()): Permission[] {
  const active = (item: UserPermissionGrant) => !item.revokedAt && item.startsAt <= now && (!item.expiresAt || item.expiresAt > now);
  if (!active(grant)) return [];
  const policy = readScreenGrantPolicy(grant.accessPolicy);
  const mask = [...new Set([...(grant.effect === "deny" ? [grant.permission] : []), ...(policy?.deny ?? [])])];
  // Sem um perfil ativo legível, não presumir que nenhuma ação voltaria.
  if (profilePermissions === null) return mask;
  const allowed: Permission[] = [...profilePermissions];
  const denied: Permission[] = [];
  for (const other of grants) {
    if (other.id === grant.id || !active(other)) continue;
    const otherPolicy = readScreenGrantPolicy(other.accessPolicy);
    if (other.effect === "allow") allowed.push(other.permission, ...(otherPolicy?.allow ?? []));
    if (other.effect === "deny") denied.push(other.permission);
    denied.push(...(otherPolicy?.deny ?? []));
  }
  const potential = new Set(composeEffectiveScreenPermissions(allowed, allModules, denied));
  return mask.filter((key) => potential.has(key));
}

/** Uma edição também pode remover a restrição agora, encurtá-la ou criar uma lacuna. */
export function grantUpdateRestoredPermissions(previous: UserPermissionGrant, next: UserPermissionGrant,
  profilePermissions: readonly Permission[] | null, grants: readonly UserPermissionGrant[], now = new Date()): Permission[] {
  const restored = restoredGrantPermissions(previous, profilePermissions, grants, now);
  const expiresEarlier = next.expiresAt !== null && (previous.expiresAt === null || next.expiresAt < previous.expiresAt);
  if (next.startsAt > now || expiresEarlier) return restored;
  const policy = readScreenGrantPolicy(next.accessPolicy);
  const nextMask = new Set([...(next.effect === "deny" ? [next.permission] : []), ...(policy?.deny ?? [])]);
  return restored.filter((key) => !nextMask.has(key));
}
