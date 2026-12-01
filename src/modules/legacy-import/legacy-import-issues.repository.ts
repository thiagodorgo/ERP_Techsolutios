import type { LegacyImportIssue } from "@prisma/client";

import type { LegacyImportIssueCode, LegacyImportIssueState } from "./legacy-import-issues.types.js";

export type LegacyImportIssueListFilters = {
  readonly batchId?: string;
  readonly issueCode?: LegacyImportIssueCode;
  readonly state?: LegacyImportIssueState;
};

export type ResolveLegacyImportIssueInput = {
  readonly state: Extract<LegacyImportIssueState, "resolved" | "accepted" | "promoted">;
  readonly resolutionNote: string;
  readonly actorUserId: string;
};

export interface LegacyImportIssueRepository {
  list(tenantId: string, filters: LegacyImportIssueListFilters): Promise<readonly LegacyImportIssue[]>;
  countOpenBlockingIssues(tenantId: string, batchId: string): Promise<number>;
  resolveIssue(
    tenantId: string,
    issueId: string,
    input: ResolveLegacyImportIssueInput,
  ): Promise<LegacyImportIssue>;
}

export class LegacyImportIssueRepositoryError extends Error {
  constructor(readonly reason: "issue_not_found" | "issue_already_decided") {
    super(reason);
    this.name = "LegacyImportIssueRepositoryError";
  }
}
