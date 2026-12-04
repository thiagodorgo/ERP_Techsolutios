import type { LegacyReconciliationResult } from "@prisma/client";

import type { LegacyReconciliationReport } from "./reconciliation.types.js";

export interface LegacyReconciliationRepository {
  save(tenantId: string, actorUserId: string | null, report: LegacyReconciliationReport): Promise<void>;
  list(tenantId: string, batchId: string): Promise<readonly LegacyReconciliationResult[]>;
}
