import type { Request } from "express";

import { RlsYardBranchReader } from "../core-saas/access-scope/branch-resource-scope.js";
import { RlsUserAccessScopeRepository } from "../core-saas/repositories/user-access-scope.repository.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { PrismaLegacyImportIssueRepository } from "./legacy-import-issues-prisma.repository.js";
import type { LegacyImportRunDependencies } from "./legacy-import-run.runtime.js";
import { LegacyImportIssuesService } from "./legacy-import-issues.service.js";
import {
  isLegacyImportUserCompletion,
  parseLegacyImportUserCompletion,
  parseLegacyImportIssueFilters,
  parseLegacyImportIssueResolution,
  parseLegacyImportYardCompletion,
} from "./legacy-import-issues.validators.js";

export type LegacyImportIssuesServiceResolver = () => Promise<LegacyImportIssuesService>;

export class LegacyImportIssuesController {
  constructor(private readonly resolveService: LegacyImportIssuesServiceResolver = createDefaultLegacyImportIssuesService) {}

  async list(request: Request) {
    const [service, actor] = await this.resolve(request);
    const filters = parseLegacyImportIssueFilters(request.query as Record<string, unknown>);
    return service.listWithSummary(actor, filters);
  }

  async resolveIssue(request: Request) {
    const [service, actor] = await this.resolve(request);
    return {
      data: await service.resolve(
        actor,
        readRouteParam(request.params.issueId),
        parseLegacyImportIssueResolution(request.body),
      ),
    };
  }

  async completeYard(request: Request) {
    const [service, actor] = await this.resolve(request);
    if (isLegacyImportUserCompletion(request.body)) {
      return { data: await service.completeUser(actor, readRouteParam(request.params.issueId), parseLegacyImportUserCompletion(request.body)) };
    }
    return {
      data: await service.completeYard(
        actor,
        readRouteParam(request.params.issueId),
        parseLegacyImportYardCompletion(request.body),
      ),
    };
  }

  private resolve(request: Request) {
    return Promise.all([this.resolveService(), Promise.resolve(requireTenantContext(request))]);
  }
}

export async function createDefaultLegacyImportIssuesService(run?: LegacyImportRunDependencies): Promise<LegacyImportIssuesService> {
  const { prisma } = await import("../../database/prisma.js");
  return new LegacyImportIssuesService(
    new PrismaLegacyImportIssueRepository(prisma, run?.approvedSource, run?.readCutoverDate),
    new RlsUserAccessScopeRepository(prisma), // segrecorte:F13 wire
    new RlsYardBranchReader(prisma),
  );
}
