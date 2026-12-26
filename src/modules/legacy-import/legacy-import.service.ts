import type { AuthenticatedActor } from "../core-saas/types/core-saas.types.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "./import-batch.runner.js";

export class LegacyImportService {
  constructor(private readonly runner: LegacyImportBatchRunner) {}

  run(actor: AuthenticatedActor, input: Omit<RunLegacyImportInput, "tenantId"> & { readonly tenantId: string }) {
    const isPlatformRunner =
      actor.roles.some((role) => role === "platform_admin" || role === "super_admin") &&
      actor.permissions.includes("platform:legacy-import:run");
    const isOrganizationRunner =
      actor.roles.some((role) => role === "tenant_admin") && actor.permissions.includes("legacy_import:run");
    if (!isPlatformRunner && (!isOrganizationRunner || actor.tenantId !== input.tenantId)) {
      throw new LegacyImportAuthorizationError();
    }
    return this.runner.run(input);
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
