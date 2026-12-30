import type { Prisma, PrismaClient } from "@prisma/client";

import { assertCreationRequirements, creationRequirementMissing } from "../../creation-requirements/creation-requirements.js";
import { createYardInTransaction } from "../../yard/yard-prisma.repository.js";
import { YardError } from "../../yard/yard.types.js";
import { normalizeLegacySourceKey } from "../dictionaries/dictionary.js";
import { legacyM05TaxReader } from "../legacy-import-m05-tax-reader.js";
import { PrismaLegacyImportRepository, type GuardLegacyImportBatchCreation } from "../legacy-import-prisma.repository.js";
import type { ProjectLegacyYardsInput } from "../legacy-import.types.js";
import { projectYardCreation, type LegacyYardCreationDecision } from "./yard-creation.js";
import { persistYardHold } from "./yard-hold.js";
import { applyLegacyM02Media } from "./m02-media.import.js";

export type LegacyYardPersistenceInput = {
  readonly tenantId: string;
  readonly sourceSystem: string;
  readonly importBatchId: string;
  readonly actorUserId: string | null | undefined;
  readonly confirmSharedAccount?: boolean;
  readonly decision: Extract<LegacyYardCreationDecision, { kind: "create" }>;
};

export type LegacyYardPersistenceResult =
  | { readonly kind: "persisted"; readonly yardId: string; readonly created: boolean }
  | { readonly kind: "hold"; readonly reason: "shared_account_confirmation_required" };

function legacyYardTarget(tenantId: string, sourceSystem: string, sourceKey: string) {
  return { tenant_id: tenantId, source_system: sourceSystem, source_table: "patios", source_key: sourceKey, target_model: "Yard" };
}

async function lockAndReadLegacyYardTarget(
  tx: Prisma.TransactionClient,
  tenantId: string,
  sourceSystem: string,
  sourceKey: string,
): Promise<string | null> {
  // A linha arquivada é única por origem. A trava vem antes da leitura do mapa
  // porque sua chave única admite mais de um destino para a mesma origem.
  const archived = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM historical_records
    WHERE tenant_id = ${tenantId}::uuid AND source_system = ${sourceSystem}
      AND source_table = 'patios' AND source_key = ${sourceKey}
    FOR UPDATE
  `;
  if (archived.length === 0) throw new Error("legacy_yard_archive_missing");

  const maps = await tx.legacyRecordMap.findMany({
    where: legacyYardTarget(tenantId, sourceSystem, sourceKey),
    select: { target_id: true },
    take: 2,
  });
  if (maps.length > 1) throw new Error("legacy_yard_map_ambiguous");
  return maps[0]?.target_id ?? null;
}

/**
 * Usa a transação da organização aberta pelo runner (READ COMMITTED). O chamador
 * deve deixar os erros de persistência abortarem a transação inteira.
 */
export async function persistLegacyYardCreation(
  tx: Prisma.TransactionClient,
  input: LegacyYardPersistenceInput,
): Promise<LegacyYardPersistenceResult> {
  const { actorUserId, decision, importBatchId, sourceSystem, tenantId } = input;
  if (!actorUserId?.trim()) throw new Error("legacy_yard_actor_required");

  const { sourceKey, payload } = decision;
  const existingYardId = await lockAndReadLegacyYardTarget(tx, tenantId, sourceSystem, sourceKey);
  if (existingYardId) return { kind: "persisted", yardId: existingYardId, created: false };

  assertCreationRequirements("yard", {
    branch_id: payload.branchId,
    yard_group_id: payload.yardGroupId,
    financial_account_id: payload.financialAccountId,
    city_ibge_code: payload.cityIbgeCode,
    zip_code: payload.zipCode,
    timezone: payload.timezone,
  });
  if (!payload.name.trim()) throw creationRequirementMissing("yard", "name");
  if (!payload.address.trim()) throw creationRequirementMissing("yard", "address");

  const branches = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM branches
    WHERE tenant_id = ${tenantId}::uuid AND id = ${payload.branchId}::uuid
      AND kind = 'FILIAL' AND status = 'active'
    FOR SHARE
  `;
  if (branches.length === 0) throw creationRequirementMissing("yard", "branch_id");

  let yardId: string;
  try {
    const yard = await createYardInTransaction(tx, {
      ...payload,
      tenantId,
      createdBy: actorUserId,
      updatedBy: actorUserId,
      accountLink: { actorUserId, confirmShared: input.confirmSharedAccount === true },
    });
    yardId = yard.id;
  } catch (error) {
    if (error instanceof YardError && error.reason === "shared_account_confirmation_required") {
      return { kind: "hold", reason: error.reason };
    }
    throw error;
  }

  await tx.legacyRecordMap.create({
    data: {
      ...legacyYardTarget(tenantId, sourceSystem, sourceKey),
      target_id: yardId,
      source_key_normalized: normalizeLegacySourceKey(sourceKey),
      relation_type: "1:1",
      import_batch_id: importBatchId,
      created_by: actorUserId,
      updated_by: actorUserId,
    },
  });
  return { kind: "persisted", yardId, created: true };
}

/** Compõe a carga de virada com o projetor de pátios e a transação do repositório. */
export function createPrismaLegacyImportRepositoryWithYards(
  client: PrismaClient,
  guardBatchCreation?: GuardLegacyImportBatchCreation,
  guardLoad?: import("../legacy-import-prisma.repository.js").GuardLegacyLoad,
): PrismaLegacyImportRepository {
  return new PrismaLegacyImportRepository(
    client, undefined, legacyM05TaxReader, undefined, undefined, persistLegacyYards, undefined, guardBatchCreation, applyLegacyM02Media, guardLoad,
  );
}

async function persistLegacyYards(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: ProjectLegacyYardsInput,
): Promise<ReadonlyMap<string, string | null>> {
  const { sourceSystem, importBatchId, actorUserId } = input;
  const destinations = new Map<string, string | null>();
  for (const decision of projectYardCreation(input)) {
    const { sourceTable, sourceKey } = decision;
    // Uma espera pode ter sido completada desde a passagem anterior do lote.
    if (decision.kind === "hold_missing_criteria") {
      const existingYardId = await lockAndReadLegacyYardTarget(tx, tenantId, sourceSystem, sourceKey);
      if (!existingYardId) await persistYardHold(tx, tenantId, input, decision, { reuseArchivedOrigin: true });
      destinations.set(sourceKey, existingYardId);
      continue;
    }

    const persisted = await persistLegacyYardCreation(tx, { tenantId, sourceSystem, importBatchId, actorUserId, decision });
    if (persisted.kind === "persisted") {
      destinations.set(sourceKey, persisted.yardId);
    } else {
      await persistYardHold(tx, tenantId, input, { sourceTable, sourceKey, reason: persisted.reason }, { reuseArchivedOrigin: true });
      destinations.set(sourceKey, null);
    }
  }
  return destinations;
}
