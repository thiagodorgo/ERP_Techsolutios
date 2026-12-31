import { Prisma, type PrismaClient } from "@prisma/client";

import { assertCreationRequirements, creationRequirementMissing } from "../../creation-requirements/creation-requirements.js";
import { createYardInTransaction, inspectYardCreationInTransaction } from "../../yard/yard-prisma.repository.js";
import { YardError } from "../../yard/yard.types.js";
import { normalizeLegacySourceKey } from "../dictionaries/dictionary.js";
import { legacyM05TaxReader } from "../legacy-import-m05-tax-reader.js";
import { PrismaLegacyImportRepository, type GuardLegacyImportBatchCreation } from "../legacy-import-prisma.repository.js";
import type { LegacyImportRepository, ProjectLegacyYardsInput } from "../legacy-import.types.js";
import { projectYardCreation, projectYardCreationPreview, type LegacyYardCreationDecision } from "./yard-creation.js";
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

  return readLegacyYardTarget(tx, tenantId, sourceSystem, sourceKey);
}

async function readLegacyYardTarget(tx: Prisma.TransactionClient, tenantId: string, sourceSystem: string, sourceKey: string) {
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
  const { actorUserId, decision: { sourceKey }, importBatchId, sourceSystem, tenantId } = input;
  const plan = await decideLegacyYardRow(tx, input, true);
  if (plan.kind === "existing") return { kind: "persisted", yardId: plan.yardId, created: false };
  if (plan.kind === "hold") throw creationRequirementMissing("yard", plan.field);

  let yardId: string;
  try {
    const yard = await createYardInTransaction(tx, plan.input);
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

async function decideLegacyYardRow(
  tx: Prisma.TransactionClient,
  input: Omit<LegacyYardPersistenceInput, "importBatchId" | "decision"> & { decision: LegacyYardCreationDecision },
  lock: boolean,
) {
  const { tenantId, actorUserId, sourceSystem, decision } = input;
  if (decision.kind === "create" && !actorUserId?.trim()) throw new Error("legacy_yard_actor_required");
  const yardId = await (lock ? lockAndReadLegacyYardTarget : readLegacyYardTarget)(tx, tenantId, sourceSystem, decision.sourceKey);
  if (yardId) return { kind: "existing", yardId } as const;
  if (decision.kind === "hold_missing_criteria") return { kind: "hold", field: decision.field } as const;
  const { payload } = decision;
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
    ${lock ? Prisma.sql`FOR SHARE` : Prisma.empty}
  `;
  if (branches.length === 0) throw creationRequirementMissing("yard", "branch_id");

  return {
    kind: "create",
    input: {
      ...payload, tenantId, createdBy: actorUserId!, updatedBy: actorUserId!,
      accountLink: { actorUserId: actorUserId!, confirmShared: input.confirmSharedAccount === true },
    },
  } as const;
}

/** Compõe a carga de virada com o projetor de pátios e a transação do repositório. */
export function createPrismaLegacyImportRepositoryWithYards(
  client: PrismaClient,
  guardBatchCreation?: GuardLegacyImportBatchCreation,
  guardLoad?: import("../legacy-import-prisma.repository.js").GuardLegacyLoad,
  proveM04Source?: import("./m04.import.js").M04ProveSource,
): PrismaLegacyImportRepository {
  return new PrismaLegacyImportRepository(
    client, undefined, legacyM05TaxReader, undefined, undefined, persistLegacyYards, proveM04Source, guardBatchCreation, applyLegacyM02Media, guardLoad, previewLegacyYards,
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
      const plan = await decideLegacyYardRow(tx, { ...input, tenantId, actorUserId, decision }, true);
      if (plan.kind === "hold") await persistYardHold(tx, tenantId, input, decision, { reuseArchivedOrigin: true });
      destinations.set(sourceKey, plan.kind === "existing" ? plan.yardId : null);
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

async function previewLegacyYards(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: Parameters<NonNullable<LegacyImportRepository["previewYards"]>>[1],
) {
  const candidates = projectYardCreationPreview(input);
  const missing = new Map(candidates.holds.map((hold) => [hold.sourceKey, hold]));
  const holds: typeof candidates.holds[number][] = [];
  const destinations = new Map<string, string | null>();
  const linksByAccount = new Map<string, Array<{ id: string; branch_id: string; name: string }>>();
  for (const decision of projectYardCreation(input)) {
    const plan = await decideLegacyYardRow(tx, { ...input, decision, tenantId, actorUserId: input.actorUserId }, false);
    const { sourceKey, sourceTable } = decision;
    if (plan.kind === "existing") {
      destinations.set(sourceKey, plan.yardId);
    } else if (plan.kind === "hold") {
      destinations.set(sourceKey, null);
      holds.push(missing.get(sourceKey)!);
    } else {
      const { financialAccountId, branchId, name } = plan.input;
      const links = linksByAccount.get(financialAccountId) ?? [];
      try {
        await inspectYardCreationInTransaction(tx, plan.input, links);
        // Para a prévia de usuários, o identificador de um pátio novo precisa apenas ser distinto.
        const id = "projected-yard:" + sourceKey;
        destinations.set(sourceKey, id);
        links.push({ id, branch_id: branchId, name });
        linksByAccount.set(financialAccountId, links);
      } catch (error) {
        if (!(error instanceof YardError) || error.reason !== "shared_account_confirmation_required") throw error;
        destinations.set(sourceKey, null);
        holds.push({ sourceKey, sourceTable, field: error.reason, fields: [error.reason] });
      }
    }
  }
  return { destinations, summary: {
    sourceTable: candidates.sourceTable, sourceCount: candidates.sourceCount,
    holdCount: holds.length, wouldCreateCount: candidates.sourceCount - holds.length, holds,
  } };
}
