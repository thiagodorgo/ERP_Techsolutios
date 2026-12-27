import type { LegacyReconciliationResult } from "@prisma/client";

import type { LegacyReconciliationReport } from "./reconciliation.types.js";

export interface LegacyReconciliationRepository {
  geographicComparisons?(tenantId: string, batchId: string, projection?: import("./importers/geographic.js").LegacyGeographyProjection): Promise<NonNullable<import("./reconciliation.types.js").LegacyReconciliationSnapshot["geography"]>>;
  save(tenantId: string, actorUserId: string | null, report: LegacyReconciliationReport): Promise<void>;
  list(tenantId: string, batchId: string): Promise<readonly LegacyReconciliationResult[]>;
}
