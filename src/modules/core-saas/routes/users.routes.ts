import { Router } from "express";

import { requirePermission, requireRole, requireTenantContext } from "../middleware/rbac.middleware.js";
import type { ICoreSaasService } from "../services/core-saas-service.interface.js";
import { CoreSaasError, type UpdateUserInput, type UserStatus } from "../types/core-saas.types.js";
import {
  handleAsyncRoute,
  readRouteParam,
  readString,
  readStringArray,
} from "./http.js";

export function createUsersRouter(service: ICoreSaasService): Router {
  const router = Router();

  router.get(
    "/",
    requirePermission("users.read"),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const users = await service.listUsersForTenant(actor.tenantId);
      const canReadLegacyArchive = actor.permissions.includes("legacy_archive:read_people");
      const legacyAccounts = canReadLegacyArchive
        ? await service.listLegacyUserSummariesForTenant(actor.tenantId)
        : undefined;
      const publicLegacyAccounts = legacyAccounts?.map((account) => ({
        reference: account.reference,
        userId: account.userId,
        name: account.name,
        email: account.email,
        status: account.status,
        reason: account.reason,
        lastActivityAt: account.lastActivityAt,
        nextAction: account.nextAction,
      }));

      response.status(200).json({
        data: users,
        ...(publicLegacyAccounts ? { legacyAccounts: publicLegacyAccounts } : {}),
      });
    }),
  );

  router.post(
    "/",
    requirePermission("users.manage"),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const body = request.body as Record<string, unknown>;
      const user = await service.createUser(
        {
          tenantId: actor.tenantId,
          name: readString(body.name),
          email: readString(body.email),
          roles: readStringArray(body.roles),
          branchIds: readStringArray(body.branchIds),
          status: body.status === "inactive" ? "inactive" : undefined,
        },
        actor,
      );

      response.status(201).json({
        data: user,
      });
    }),
  );

  router.post(
    "/access-grants",
    requirePermission("users.manage"),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const body = request.body as Record<string, unknown>;
      const result = await service.grantUserAccess(
        {
          tenantId: actor.tenantId,
          name: readString(body.name),
          email: readString(body.email),
        },
        actor,
      );

      response.status(201).json({ data: { user: result.user } });
    }),
  );

  router.patch(
    "/:userId",
    requirePermission("users.manage"),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const body = request.body as Record<string, unknown>;

      const input: UpdateUserInput = {
        userId: readRouteParam(request.params.userId),
        // Tenant comes from the authenticated claim; any tenant in the body is ignored.
        tenantId: actor.tenantId,
        ...(typeof body.name === "string" ? { name: readString(body.name) } : {}),
        ...("roles" in body ? { roles: readStringArray(body.roles) } : {}),
        ...("status" in body ? { status: body.status as UserStatus } : {}),
      };

      const user = await service.updateUser(input, actor);

      response.status(200).json({
        data: user,
      });
    }),
  );

  router.get(
    "/:userId/permission-grants",
    requireRole("tenant_admin"),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      response.status(200).json({
        data: await service.listUserPermissionGrants(
          readRouteParam(request.params.userId),
          actor.tenantId,
        ),
      });
    }),
  );

  router.post(
    "/:userId/permission-grants",
    requireRole("tenant_admin"),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const body = request.body as Record<string, unknown>;
      const startsAt = typeof body.startsAt === "string" ? new Date(body.startsAt) : undefined;
      const expiresAt = typeof body.expiresAt === "string" ? new Date(body.expiresAt) : null;
      const effect = readString(body.effect);
      if (effect !== "allow" && effect !== "deny") {
        throw new CoreSaasError(
          400,
          "BAD_REQUEST",
          "invalid_grant_effect",
          "Permission grant effect must be allow or deny.",
        );
      }
      const grant = await service.upsertUserPermissionGrant(
        {
          tenantId: actor.tenantId,
          userId: readRouteParam(request.params.userId),
          permission: readString(body.permission),
          effect,
          startsAt,
          expiresAt,
          reason: readString(body.reason),
        },
        actor,
      );
      response.status(200).json({ data: grant });
    }),
  );

  router.delete(
    "/:userId/permission-grants/:grantId",
    requireRole("tenant_admin"),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      // Resolve o usuário no mesmo tenant antes de revogar: id de outro tenant nunca vira oráculo.
      await service.getUserForTenant(readRouteParam(request.params.userId), actor.tenantId);
      await service.revokeUserPermissionGrant(
        readRouteParam(request.params.grantId),
        actor.tenantId,
        actor,
      );
      response.status(204).send();
    }),
  );

  router.get(
    "/:userId",
    requirePermission("users.read"),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const user = await service.getUserForTenant(
        readRouteParam(request.params.userId),
        actor.tenantId,
      );

      response.status(200).json({
        data: user,
      });
    }),
  );

  return router;
}
