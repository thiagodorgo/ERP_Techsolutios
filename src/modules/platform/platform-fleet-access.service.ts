import type { PrismaClient } from "@prisma/client";

import { env } from "../../config/env.js";
import { withTenantRls } from "../../database/rls.js";
import { UUID_PATTERN } from "../auth/services/session-liveness.service.js";
import { PLATFORM_ONLY_SCREEN_KEYS } from "../core-saas/permissions/fleet-grant-authority.js";
import { PersistentAuthorizationService } from "../core-saas/services/persistent-authorization.service.js";
import { RlsUserAccessScopeRepository } from "../core-saas/repositories/user-access-scope.repository.js";
import { CoreSaasError } from "../core-saas/types/core-saas.types.js";
import { SCREEN_ACCESS_CATALOG } from "../navigation/screen-access.registry.js";
import type { parsePlatformFleetAccessDto } from "./platform-fleet-access.validator.js";

type FleetAccessInput = ReturnType<typeof parsePlatformFleetAccessDto>;

type FleetAccessPerson = {
  userId: string;
  name: string;
  roles: readonly string[];
  grantedScreens: readonly string[];
  revocableScreens: readonly string[];
  deniedScreens: readonly string[];
  inaccessibleScreens: readonly string[];
};

export type PlatformFleetAccessServiceResolver = () => Promise<Pick<PlatformFleetAccessService, "list" | "grant" | "revoke">>;

const fleetScreens = SCREEN_ACCESS_CATALOG.filter((screen) => PLATFORM_ONLY_SCREEN_KEYS.includes(screen.permission));

export class PlatformFleetAccessService {
  constructor(private readonly client: PrismaClient) {}

  async list(tenantId: string): Promise<FleetAccessPerson[]> {
    if (!UUID_PATTERN.test(tenantId)) throw tenantNotFound();

    return withTenantRls(this.client, tenantId, async (tx) => {
      const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { id: true } });
      if (!tenant) throw tenantNotFound();

      const people = await tx.user.findMany({
        where: { tenant_id: tenantId, status: "active" },
        orderBy: [{ name: "asc" }, { id: "asc" }],
        select: {
          id: true,
          name: true,
          role_assignments: {
            where: {
              tenant_id: tenantId,
              role: { OR: [{ tenant_id: tenantId }, { tenant_id: null }] },
            },
            select: {
              role: {
                select: {
                  id: true,
                  key: true,
                  role_permissions: { select: { permission: { select: { key: true } } } },
                },
              },
            },
          },
          permission_grants: {
            where: { tenant_id: tenantId, revoked_at: null },
            select: {
              effect: true,
              starts_at: true,
              expires_at: true,
              revoked_at: true,
              permission: { select: { key: true } },
            },
          },
        },
      });

      const now = new Date();
      const reaches = await new RlsUserAccessScopeRepository(this.client)
        .readEffectiveReachForTenantUsers(people.map(person => person.id), tenantId, tx);
      return Promise.all(people.map(async (person) => {
        const rolePermissions = new Map(person.role_assignments.map(({ role }) => [role.id, role.role_permissions]));
        const authorization = await new PersistentAuthorizationService(
          { listByUserForTenant: async () => person.role_assignments },
          { listPermissionsByRoleId: async (roleId) => rolePermissions.get(roleId) ?? [] },
          { findStatusForTenant: async () => ({ status: "active" }) },
          { listByUserForTenant: async () => person.permission_grants },
          () => now,
          undefined,
          async actor => reaches.get(actor.userId) ?? { organizationWide: false },
        ).resolveForActor({ tenantId, userId: person.id });
        const permissions = new Set<string>(authorization.permissions);
        const denials = new Set<string>(authorization.deniedPermissions);
        const grantedScreens: string[] = [];
        const grants = new Set(person.permission_grants
          .filter((grant) => grant.effect === "allow")
          .map((grant) => grant.permission.key));
        const revocableScreens: string[] = [];
        const deniedScreens: string[] = [];
        const inaccessibleScreens: string[] = [];

        for (const screen of fleetScreens) {
          if (grants.has(screen.permission)) revocableScreens.push(screen.permission);
          if (denials.has(screen.permission)) deniedScreens.push(screen.permission);
          else if (!screen.actionPermissions.some((permission) => permissions.has(permission))) {
            inaccessibleScreens.push(screen.permission);
          } else if (permissions.has(screen.permission)) grantedScreens.push(screen.permission);
        }

        return {
          userId: person.id,
          name: person.name,
          roles: [...authorization.roles].sort(),
          grantedScreens,
          revocableScreens,
          deniedScreens,
          inaccessibleScreens,
        };
      }));
    });
  }

  grant(tenantId: string, userId: string, actorUserId: string, input: FleetAccessInput): Promise<void> {
    return this.change("grant", tenantId, userId, actorUserId, input);
  }

  revoke(tenantId: string, userId: string, actorUserId: string, input: FleetAccessInput): Promise<void> {
    return this.change("revoke", tenantId, userId, actorUserId, input);
  }

  private async change(
    operation: "grant" | "revoke",
    tenantId: string,
    userId: string,
    actorUserId: string,
    input: FleetAccessInput,
  ): Promise<void> {
    if (!UUID_PATTERN.test(tenantId) || !UUID_PATTERN.test(userId)) throw userNotFound();

    const { UserPermissionGrantRepository } = await import("../core-saas/repositories/user-permission-grant.repository.js");
    const screens = [...new Set(input.screens)];
    await withTenantRls(this.client, tenantId, async (tx) => {
      // Mesmo mutex das concessões da organização. A linha precisa existir na organização da rota.
      const target = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM users WHERE tenant_id = ${tenantId}::uuid AND id = ${userId}::uuid FOR NO KEY UPDATE
      `;
      if (target.length === 0) throw userNotFound();

      const permissions = await tx.permission.findMany({
        where: { key: { in: screens.filter((screen) => PLATFORM_ONLY_SCREEN_KEYS.includes(screen)) } },
        select: { id: true, key: true },
        orderBy: { key: "asc" },
      });
      if (permissions.length !== screens.length) {
        throw new CoreSaasError(422, "UNPROCESSABLE_ENTITY", "fleet_screen_unavailable", "A fleet screen is unavailable.");
      }

      const repository = new UserPermissionGrantRepository(tx);
      const previous = (await repository.listByUserForTenant(userId, tenantId))
        .filter((grant) => grant.effect === "allow" && screens.includes(grant.permission.key));
      const now = new Date();
      let changed = 0;
      if (operation === "grant") {
        for (const permission of permissions) {
          await repository.upsert({
            tenant_id: tenantId,
            user_id: userId,
            permission_id: permission.id,
            effect: "allow",
            starts_at: now,
            expires_at: null,
            reason: input.reason,
            actor_user_id: actorUserId,
            actor_source: "platform",
          });
        }
        changed = permissions.length;
      } else {
        changed = (await repository.revokePlatformAllows(
          tenantId, userId, permissions.map((permission) => permission.id), actorUserId, now,
        )).count;
      }

      if (changed === 0) return;
      const sessions = await tx.authSession.updateMany({
        where: { tenant_id: tenantId, user_id: userId, revoked_at: null },
        data: { revoked_at: now },
      });
      await tx.auditLog.create({
        data: {
          tenant_id: tenantId,
          actor_user_id: actorUserId,
          action: operation === "grant" ? "fleet_access.granted" : "fleet_access.revoked",
          entity: "user",
          entity_id: userId,
          metadata: {
            screens,
            reason: input.reason,
            changed,
            revoked_sessions: sessions.count,
            before: previous.map((grant) => ({
              screen: grant.permission.key,
              startsAt: grant.starts_at.toISOString(),
              expiresAt: grant.expires_at?.toISOString() ?? null,
              revokedAt: grant.revoked_at?.toISOString() ?? null,
              reason: grant.reason,
            })),
          },
        },
      });
    });
  }
}

export async function createDefaultPlatformFleetAccessService(): Promise<PlatformFleetAccessService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    throw new CoreSaasError(503, "SERVICE_UNAVAILABLE", "fleet_access_unavailable", "Fleet access requires persistent storage.");
  }
  const { prisma } = await import("../../database/prisma.js");
  return new PlatformFleetAccessService(prisma);
}

function tenantNotFound(): CoreSaasError {
  return new CoreSaasError(404, "NOT_FOUND", "platform_tenant_not_found", "Platform tenant not found.");
}

function userNotFound(): CoreSaasError {
  return new CoreSaasError(404, "NOT_FOUND", "user_not_found", "User not found.");
}
