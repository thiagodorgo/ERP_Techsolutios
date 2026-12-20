import type { Prisma } from "@prisma/client";

import {
  isLegacyArchiveSourceTable,
  payloadSchemaVersion,
} from "../legacy-archive/legacy-archive.types.js";

const VERSION_GATED_TABLES = new Set([
  "atendimento",
  "atendimento_seguradora",
  "autoridades",
  "motoristas",
  "conta_corrente",
]);

export async function assertNoStaleLegacyArchiveVersion(
  tx: Prisma.TransactionClient,
  tenantId: string,
  sourceTable: string,
): Promise<void> {
  if (!VERSION_GATED_TABLES.has(sourceTable)) return;
  if (!isLegacyArchiveSourceTable(sourceTable)) {
    throw new Error(`legacy_archive_payload_schema_unknown:${sourceTable}`);
  }
  const stale = await tx.historicalRecord.findFirst({
    where: {
      tenant_id: tenantId,
      source_table: sourceTable,
      payload_schema_version: { not: payloadSchemaVersion(sourceTable) },
    },
    select: { id: true },
  });
  if (stale) throw new Error(`legacy_archive_payload_version_stale:${sourceTable}`);
}
