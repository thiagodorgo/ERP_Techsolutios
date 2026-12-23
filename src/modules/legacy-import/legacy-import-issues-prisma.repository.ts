import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type {
  LegacyImportIssueListFilters,
  LegacyImportIssueRepository,
  ResolveLegacyImportIssueInput,
} from "./legacy-import-issues.repository.js";
import {
  assertLegacyImportIssueDecision,
  assertLegacyImportIssuePayoutGate,
  LegacyImportIssueRepositoryError,
} from "./legacy-import-issues.repository.js";
import { hasValidActivePayoutProfileInTransaction } from "./legacy-import-payout-gate.js";
import type { LegacyImportIssueCode } from "./legacy-import-issues.types.js";

export class PrismaLegacyImportIssueRepository implements LegacyImportIssueRepository {
  constructor(private readonly client: PrismaClient) {}

  list(tenantId: string, filters: LegacyImportIssueListFilters) {
    return withTenantRls(this.client, tenantId, (tx) => tx.legacyImportIssue.findMany({
      where: {
        tenant_id: tenantId,
        ...(filters.batchId ? { import_batch_id: filters.batchId } : {}),
        ...(filters.issueCode ? { issue_code: filters.issueCode } : {}),
        ...(filters.state ? { state: filters.state } : {}),
      },
      orderBy: [{ created_at: "asc" }, { id: "asc" }],
    }));
  }

  countOpenBlockingIssues(tenantId: string, batchId: string): Promise<number> {
    return withTenantRls(this.client, tenantId, (tx) => tx.legacyImportIssue.count({
      where: { tenant_id: tenantId, import_batch_id: batchId, severity: "blocking", state: "open" },
    }));
  }

  resolveIssue(tenantId: string, issueId: string, input: ResolveLegacyImportIssueInput) {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const current = await tx.legacyImportIssue.findFirst({ where: { tenant_id: tenantId, id: issueId } });
      if (!current) throw new LegacyImportIssueRepositoryError("issue_not_found");
      if (current.state !== "open") throw new LegacyImportIssueRepositoryError("issue_already_decided");
      assertLegacyImportIssueDecision(current.issue_code as LegacyImportIssueCode, input.state);
      // EM-1130: portão financeiro no MESMO tx que decide; o perfil fica travado (FOR SHARE) até o commit.
      await assertLegacyImportIssuePayoutGate(current.issue_code as LegacyImportIssueCode, input.canReconcilePayouts,
        () => hasValidActivePayoutProfileInTransaction(tx, tenantId, current));
      const resolvedAt = new Date();
      const changed = await tx.legacyImportIssue.updateMany({
        where: { tenant_id: tenantId, id: issueId, state: "open" },
        data: {
          state: input.state,
          resolution_note: input.resolutionNote,
          resolved_by: input.actorUserId,
          resolved_at: resolvedAt,
          updated_by: input.actorUserId,
        },
      });
      if (changed.count !== 1) throw new LegacyImportIssueRepositoryError("issue_already_decided");
      await tx.auditLog.create({
        data: {
          tenant_id: tenantId,
          actor_user_id: input.actorUserId,
          action: "legacy_import.issue.decided",
          entity: "legacy_import_issue",
          entity_id: issueId,
          metadata: {
            issue_code: current.issue_code,
            previous_state: current.state,
            next_state: input.state,
          },
        },
      });
      return tx.legacyImportIssue.findFirstOrThrow({ where: { tenant_id: tenantId, id: issueId } });
    });
  }
}
