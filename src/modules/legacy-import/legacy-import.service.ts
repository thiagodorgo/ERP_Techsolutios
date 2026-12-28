import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import type { LegacyImportBatchRunner, RunLegacyImportInput } from "./import-batch.runner.js";

export class LegacyImportService {
  constructor(private readonly runner: LegacyImportBatchRunner) {}

  run(actor: AuthenticatedActor, input: Omit<RunLegacyImportInput, "tenantId"> & { readonly tenantId: string }) {
    if (input.m08People && actor.tenantId !== input.tenantId) throw new Error("legacy_m08_actor_tenant_mismatch");
    assertLegacyImportAuthorized(actor, input.tenantId);
    return this.runner.run(input, actor);
  }
}

export function assertLegacyImportAuthorized(actor: AuthenticatedActor, tenantId: string): void {
  const isPlatformRunner =
    actor.roles.some((role) => role === "platform_admin" || role === "super_admin") &&
    actor.permissions.includes("platform:legacy-import:run");
  const isOrganizationRunner =
    actor.roles.some((role) => role === "tenant_admin") && actor.permissions.includes("legacy_import:run");
  if (!isPlatformRunner && (!isOrganizationRunner || actor.tenantId !== tenantId)) {
    throw new LegacyImportAuthorizationError();
  }
}

export class LegacyImportAuthorizationError extends Error {
  readonly statusCode = 403;
  readonly code = "platform_permission_required";
  constructor() {
    super("Acesso não permitido.");
    this.name = "LegacyImportAuthorizationError";
  }
}
