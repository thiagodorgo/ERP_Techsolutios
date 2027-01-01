import { withTenantRls } from "../../../database/rls.js";
import { isLiveGroupManager, type UserWriteActor } from "../services/group-manager-guard.js";
import { assertIndividualGrantActor, assertIndividualPermissionHeld, buildIndividualGrantPolicy, grantRequiresExpiration, readScreenGrantPolicy, restoredGrantPermissions } from "../permissions/individual-grant-policy.js";
import { isValidPermission } from "../permissions/catalog.js";
import { env } from "../../../config/env.js";
import { canReachWholeOrganization } from "../access-scope/user-target-reach.js";
import {
  composeEffectiveScreenPermissions, getAllowedScreenIds, getUserScreenPresentation, SCREEN_ACCESS_CATALOG, SCREEN_ACCESS_CATALOG_VERSION,
} from "../../navigation/screen-access.registry.js";
import { getMenuForCurrentUser } from "../../navigation/navigation.service.js";
import type { NavigationItem } from "../../navigation/navigation.types.js";
import { mapTenantModuleFlags, normalizeModuleKeys } from "../../platform/platform-modules.service.js";
import { createPersistentAuthorizationResolver } from "../middleware/persistent-rbac-context.middleware.js";
import { resolvePermissionsForRoles } from "../permissions/catalog.js";
import type { ICoreSaasService } from "../services/core-saas-service.interface.js";
import type { PersistentAuthorizationResult } from "../services/persistent-authorization.service.js";
import type { User, UserPermissionGrant } from "../types/core-saas.types.js";

const moduleLabels = new Map(mapTenantModuleFlags([]).map(({ key, label }) => [key, label]));

function enabledGrants(grants: readonly UserPermissionGrant[], now: Date) {
  return grants.filter((grant) => !grant.revokedAt && grant.startsAt <= now && (!grant.expiresAt || grant.expiresAt > now));
}

function indexScreenGrants(grants: readonly UserPermissionGrant[]) {
  const index = new Map<string, UserPermissionGrant>();
  for (const grant of grants) {
    const policy = readScreenGrantPolicy(grant.accessPolicy);
    const keys = [grant.permission, ...(grant.effect === "allow" ? policy?.allow ?? [] : policy?.deny ?? [])];
    for (const key of keys) if (key.startsWith("screen:") && (grant.effect === "deny" || !index.has(key))) index.set(key, grant);
  }
  return index;
}

async function resolveTarget(
  target: User, grants: readonly UserPermissionGrant[],
): Promise<[PersistentAuthorizationResult, PersistentAuthorizationResult]> {
  if (env.CORE_SAAS_PERSISTENCE === "prisma") {
    const { prisma } = await import("../../../database/prisma.js");
    const client = (globalThis as { prisma?: typeof prisma }).prisma ?? prisma;
    const subject = { tenantId: target.tenantId, userId: target.id };
    const standard = createPersistentAuthorizationResolver(client, { ignoreIndividualGrants: true, includeTargetState: true });
    const effective = createPersistentAuthorizationResolver(client, { includeTargetState: true });
    return Promise.all([standard(subject), effective(subject)]);
  }

  const active = target.status === "active";
  const permissions = active ? resolvePermissionsForRoles(target.roles) : [];
  const roles = active ? target.roles : [];
  const deniedPermissions = grants.flatMap((grant) => [...(grant.effect === "deny" ? [grant.permission] : []), ...(grant.accessPolicy?.deny ?? [])]);
  const granted = grants.filter(({ effect }) => effect === "allow").flatMap((grant) => [grant.permission, ...(grant.accessPolicy?.allow ?? [])]);
  const denied = new Set(deniedPermissions);
  const source = "persistent_rbac" as const;
  return [
    { roles, permissions, source },
    { roles, permissions: active ? [...permissions, ...granted].filter((key) => !denied.has(key)) : [], deniedPermissions, source },
  ];
}

function menuIds(items: readonly NavigationItem[]): string[] {
  return items.flatMap(({ id, children }) => [id, ...menuIds(children ?? [])]);
}

function screenSnapshot(target: User, authorization: PersistentAuthorizationResult, modules: readonly string[], organizationWide: boolean) {
  const permissions = composeEffectiveScreenPermissions(authorization.permissions, modules, authorization.deniedPermissions ?? []);
  return {
    permissions: new Set(permissions),
    openGates: new Set(getAllowedScreenIds(permissions)),
    menu: new Set(menuIds(getMenuForCurrentUser({
      userId: target.id, tenantId: target.tenantId, roles: authorization.roles, permissions, enabledModules: modules,
      organizationWide,
    }))),
  };
}

export async function readUserScreenAccess(service: ICoreSaasService, target: User, viewer?: UserWriteActor, manageable = false) {
  const [tenant, grants] = await Promise.all([
    service.getTenantForActor(target.tenantId, target.tenantId),
    service.listUserPermissionGrants(target.id, target.tenantId),
  ]);
  const enabledModules = normalizeModuleKeys(tenant.modules);
  const modules = new Set(enabledModules);
  const currentGrants = enabledGrants(grants, new Date());
  const [standard, effective] = await resolveTarget(target, currentGrants);
  const state = effective.targetState ?? (target.status === "active" ? "active" : "inactive");
  const organizationWide = [standard, effective].some(({ permissions }) =>
    permissions.includes("legacy_import:read") || permissions.includes("authority_units:read"))
    && await canReachWholeOrganization(target.tenantId, target.id).catch(() => false);
  const profile = screenSnapshot(target, standard, enabledModules, organizationWide);
  const result = screenSnapshot(target, effective, enabledModules, organizationWide);
  const adjustments = indexScreenGrants(currentGrants);
  let groupManager = false;
  if (viewer && env.CORE_SAAS_PERSISTENCE === "prisma") {
    const { prisma } = await import("../../../database/prisma.js");
    const client = (globalThis as { prisma?: typeof prisma }).prisma ?? prisma;
    groupManager = await withTenantRls(client, viewer.tenantId, (tx) => isLiveGroupManager(tx, viewer));
  }
  const canChange = () => {
    if (!viewer || (!manageable && !groupManager)) return false;
    try { assertIndividualGrantActor(viewer, target.id, groupManager); return true; } catch { return false; }
  };
  const capability = (permission: string, accessMode: "view" | "use", moduleKey?: string) => {
    if (!canChange() || !viewer) return false;
    try {
      buildIndividualGrantPolicy({ tenantId: target.tenantId, userId: target.id, permission, effect: "allow", accessMode, moduleKey, reason: "Consulta de capacidade" }, viewer, groupManager);
      return true;
    } catch { return false; }
  };
  const modulesForGrant = [...new Set(SCREEN_ACCESS_CATALOG.filter(({ id }) => !id.startsWith("platform.")).flatMap(({ modules }) => modules))].map((key) => {
    const first = SCREEN_ACCESS_CATALOG.find((entry) => !entry.id.startsWith("platform.") && entry.modules.includes(key))!;
    return { key, label: moduleLabels.get(key) ?? key, canGrantView: capability(first.permission, "view", key),
      canGrantUse: capability(first.permission, "use", key), canBlock: canChange(),
      requiresExpiration: grantRequiresExpiration({ tenantId: target.tenantId, userId: target.id, permission: first.permission, effect: "allow", moduleKey: key, reason: "Consulta de capacidade" }) };
  });

  const screens = SCREEN_ACCESS_CATALOG.filter(({ id }) => !id.startsWith("platform.")).map((screen) => {
    const { label, listedInMenu } = getUserScreenPresentation(screen.id);
    const adjustable = isValidPermission(screen.permission);
    const adjustment = adjustable ? adjustments.get(screen.permission) ?? screen.gatePermissions.map((key) => adjustments.get(key)).find(Boolean) : undefined;
    const policy = readScreenGrantPolicy(adjustment?.accessPolicy);
    let canRestore = canChange();
    if (canRestore && viewer && adjustment) {
      try {
        if (adjustment.effect === "deny") assertIndividualPermissionHeld(viewer, adjustment.permission, groupManager);
        for (const key of restoredGrantPermissions(adjustment, state === "active" ? standard.permissions : null, currentGrants)) assertIndividualPermissionHeld(viewer, key, groupManager);
      } catch { canRestore = false; }
    }
    const enabled = (snapshot: typeof profile) => snapshot.openGates.has(screen.id) && (listedInMenu
      ? snapshot.menu.has(screen.id)
      : screen.modules.every((key) => modules.has(key)) &&
        (screen.actionPermissions.length === 0 || screen.actionPermissions.some((key) => snapshot.permissions.has(key))));
    const open = state === "active" && enabled(result);
    return {
      screenId: screen.id,
      label,
      moduleKeys: [...screen.modules],
      canGrantView: adjustable && capability(screen.permission, "view"),
      canGrantUse: adjustable && capability(screen.permission, "use"),
      canBlock: adjustable && canChange(),
      canRestore: adjustable && canRestore,
      requiresExpiration: grantRequiresExpiration({ tenantId: target.tenantId, userId: target.id, permission: screen.permission, effect: "allow", reason: "Consulta de capacidade" }),
      adjustmentMode: adjustment?.effect === "allow" ? policy?.mode ?? null : null,
      adjustmentModuleKey: policy?.moduleKey ?? null,
      moduleLabel: screen.modules.map((key) => moduleLabels.get(key)).filter(Boolean).join(" / ") || "Núcleo",
      adjustable,
      default: state === "active" && enabled(profile) ? "open" : "closed",
      adjustment: adjustment ? (adjustment.effect === "allow" ? "enabled" : "disabled") : "none",
      adjustmentId: adjustment?.id ?? null,
      adjustmentExpiresAt: adjustment?.expiresAt ?? null,
      result: open ? "open" : "closed",
      blockedByAction: state === "active" && result.openGates.has(screen.id) && !open,
    };
  });
  return { screens, modules: modulesForGrant, target: { state }, catalogVersion: SCREEN_ACCESS_CATALOG_VERSION };
}
