import { assertCutoverLoad, type ReadApprovedCutoverLoad } from "./cutover-admission-prisma.js";
import type { Prisma, PrismaClient } from "@prisma/client";

import { acquireScopedTransactionLock } from "../../database/financial-period-lock.js";
import { withTenantRls } from "../../database/rls.js";
import { createPrismaLegacyImportRepositoryWithYards } from "./importers/yard-persistence.js";
import { LegacyImportInProgressError } from "./legacy-import-lease.js";
import type { LegacyImportRunTarget } from "./legacy-import-run.runtime.js";
import { LegacyImportError, type CreateLegacyImportBatchInput } from "./legacy-import.types.js";

export function createPrismaLegacyImportRunTarget(
  client: PrismaClient, readApproval?: ReadApprovedCutoverLoad,
): LegacyImportRunTarget {
  return {
    repository: createPrismaLegacyImportRepositoryWithYards(client, guardNewYardBatch,
      (tx, tenantId, batchId) => assertCutoverLoad(tx, tenantId, batchId, readApproval)),
    findExistingBatch: (input) => withTenantRls(client, input.tenantId, (tx) =>
      findYardBatch(tx, input.tenantId, input, input.sourceSystem)),
  };
}

export async function guardNewYardBatch(tx: Prisma.TransactionClient, tenantId: string, input: CreateLegacyImportBatchInput) {
  if (!input.yardSelection) throw new Error("legacy_import_yard_selection_required");
  // Fecha a janela entre a consulta inicial e a criação de lote + lease. A trava termina no commit da criação.
  await acquireScopedTransactionLock(tx, `legacy_import_run:${tenantId}`, "exclusive");
  if (await findYardBatch(tx, tenantId, input, input.yardSelection.sourceSystem)) {
    throw new LegacyImportInProgressError();
  }
}

async function findYardBatch(
  tx: Prisma.TransactionClient,
  tenantId: string,
  identity: CreateLegacyImportBatchInput,
  sourceSystem: string,
) {
  const matches = await tx.legacyImportBatch.findMany({
    where: {
      tenant_id: tenantId,
      source_snapshot: identity.sourceSnapshot,
      extractor_version: identity.extractorVersion,
      transformer_version: identity.transformerVersion,
      dictionary_version: identity.dictionaryVersion,
      scope: identity.scope,
      source_organization_map_version: identity.sourceOrganizationMapVersion,
      target_yard_legacy_id: identity.targetYardLegacyId,
      checkpoint: { path: ["yardSelection", "sourceSystem"], equals: sourceSystem },
      dry_run: false,
    },
    take: 2,
  });
  if (matches.length > 1) {
    throw new LegacyImportError("legacy_import_checkpoint_identity_mismatch", "ambiguous_batch_identity");
  }
  return matches[0] ?? null;
}
