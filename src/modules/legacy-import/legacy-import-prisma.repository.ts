import { assertLegacyArchiveProjection, isLegacyArchiveSourceTable } from "../legacy-archive/legacy-archive.types.js";
import { isLegacyCardRedaction, sanitizeLegacyCardRow } from "./card-sanitizer.js";
import { M03_KEY_COLUMNS, type M03SourceTable } from "./importers/m03.js";
import { assertM03RecordImage, completeM03Record } from "./importers/m03-physical-record.js";
import {
  assertM03TariffSnapshot, m03Cursor, resolveM03Tariff, type M03ArchiveCheckpoint, type M03ArchiveInput, type M03WorkCheckpoint, type M03WorkInput,
} from "./importers/m03.import.js";
import { applyLegacyM04Finance, LEGACY_M04_PAIR_CLAIM_ACTOR_ID, M04OriginClaimConflict, m04CheckpointOf, produceM04BatchEvidence, type M04StoredBatchEvidence, type M04AccountPartyDecision, type M04ArchiveEntry, type M04ArchiveProjectionInput, type M04InstitutionDecision, type M04ClassificationDecision, type M04ProveSource } from "./importers/m04.import.js";
import { createFinancialUowContextForTx } from "../financial-uow/financial-uow-prisma.js";
import { runLedgerWrite } from "../financial-entries/ledger-conflict-retry.js";
import { compareM04Origin, legacyM04OriginActionId, legacyM04PairOrigin, legacyM04RowOrigin, m04HoldDraft, m04RetentionReasons } from "./importers/m04.js";
import { LEGACY_M04_SOURCE_TABLES } from "./importers/m04.js";
import { m04MoneyStatus, m04PrivateSourceTable, reconcileM04AccountDestinations, reconcileM04MoneyAllocation } from "./importers/m04.import.js";
import { PrismaFinancialInstitutionRepository } from "../financial-institutions/financial-institution-prisma.repository.js";
import { documentForms } from "../customers/customer.validators.js";
import { acquireScopedTransactionLock } from "../../database/financial-period-lock.js";
import { PrismaCostCenterRepository, PrismaFinancialCategoryRepository } from "../registry/financial-classifications/financial-classifications-prisma.repository.js";
import { PrismaPriceTableRepository } from "../price-tables/price-table-prisma.repository.js";
import { parsePriceTableCreation } from "../price-tables/price-table.validators.js";
import { buildTariffMutationOverlapChecker } from "../price-tables/price-table-resolution.js";
import { acquirePricingLock } from "../price-tables/pricing-lock.js";
import { PrismaTariffRepository } from "../tariffs/tariff-prisma.repository.js";
import { parseTariffCreation } from "../tariffs/tariff.validators.js";
import { createImportedCatalogService } from "../service-catalog/service-catalog-prisma.repository.js";
import { parseServiceCatalogCreation } from "../service-catalog/service-catalog-creation.js";
import { ServiceCatalogError } from "../service-catalog/service-catalog.types.js";
import { archiveLegacyM06, type M06ArchiveInput, type M06ArchiveCounters, type M06ArchiveTarget } from "./importers/m06.import.js";
import { Prisma, type HistoricalLink, type HistoricalRecord, type LegacyImportBatch, type LegacyRecordMap, type PrismaClient } from "@prisma/client";
import { linkNewSupplierScopes } from "../suppliers/supplier-access-scope.repository.js";
import type { SupplierAccessScopeItem } from "../suppliers/supplier-access-scope.js";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { setTenantRlsContext, withTenantRls, withTenantRlsBudget } from "../../database/rls.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { RlsUserAccessScopeRepository } from "../core-saas/repositories/user-access-scope.repository.js";
import { applyLegacyM08People } from "./importers/m08.import.js";
import { LEGACY_M08_BUYER_AUCTION_EXITED_REPORT } from "./importers/m08.js";
import { issueSeverity } from "./contracts/legacy-issue-policy.js";
import { assertPersistedM08RoleCoverage, createPrismaM08PeopleTarget, persistM08ProcessRoles } from "./importers/m08-prisma.target.js";
import {
  LegacyImportInProgressError,
  LegacyImportLeaseLostError,
  LEGACY_IMPORT_LEASE_SECONDS,
  lockAndAssertLegacyImportLease,
} from "./legacy-import-lease.js";
import { normalizeLegacySourceKey, type PersistLegacyDictionaryEntry } from "./dictionaries/index.js";
import {
  LegacyImportError,
  LEGACY_HISTORICAL_RECORD_TARGET_MODEL,
  m08CounterDelta,
  readM08Checkpoint,
  type CommitLegacyImportTableInput,
  type CreateLegacyImportBatchInput,
  type LegacyImportLeaseIdentity,
  type LegacyHistoricalRecordInput,
  type LegacyImportRepository,
  type LegacyM02InspectionCounters,
  type LegacyM01ProjectionCounters,
  type LegacyM01LinkPlan,
  type LegacyM08Checkpoint,
  type ProjectLegacyM08PeopleInput,
  type LegacyM09FoundationCounters,
  type ProjectLegacyBranchesInput,
  type ProjectLegacyTermTemplatesInput,
  type ProjectLegacyYardsInput,
  type ProjectLegacyDepartmentTeamsInput,
  type ProjectLegacyGeographicCatalogInput,
  type ProjectLegacyM02InspectionsInput,
  type ProjectLegacyM01ProcessesInput,
  type ProjectLegacyM05PresentationsInput,
  type ProjectLegacyM09FoundationInput,
  type PutLegacyRecordMapInput,
  type ResumeLegacyImportBatchInput,
} from "./legacy-import.types.js";
import { applyLegacyDepartmentTeams } from "./importers/departments.import.js";
import { planLegacyDepartmentTeams, type LegacyDepartmentRow, type LegacyDepartmentUserRow } from "./importers/departments.js";
import { legacyIssueKeyRef, readLegacyBatchIssueSummary, upsertLegacyImportIssuePreservingReasons, type LegacyImportRowOutcome } from "./legacy-import-issues.service.js";
import type { LegacyImportIssueDraft } from "./legacy-import-issues.types.js";
import { planLegacyBranches, type LegacySectorRow, type LegacyUopRow } from "./importers/branches.js";
import { LEGACY_PRF_TERM_TEMPLATE, planLegacyTermTemplates } from "./importers/term-template.js";
import { persistLegacyGeographicProjection } from "./importers/geographic.import.js";
import type { LegacyGeographyCounters } from "./importers/geographic.js";
import { AUTHORIZATION_GRANT_MODEL_PREFIX, M09_CALL_WITHOUT_YARD_REASON, applyLegacyM09Foundation, type M09ProjectionTarget } from "./importers/m09.import.js";
import { ensureDefaultYardLink } from "../authority/authority-unit.repository.js";
import { TeamError } from "../teams/team.types.js";
import { applyLegacyM02Inspections } from "./importers/m02.import.js";
import type { applyLegacyM02Media } from "./importers/m02-media.import.js";
import { applyLegacyM01Projection, type LegacySaleWriter } from "./importers/m01-projection.import.js";
import { applyLegacySaleTx } from "./importers/m06-legacy-sale.js";
import {
  decideStoredOutcome,
  lockHistoricalAttachmentByOrigin,
  markHistoricalAttachmentStored,
  markPieceStoredOnTx,
  reservePendingPieceOnTx,
  resolveHistoricalAttachmentOrigin,
} from "../legacy-archive/historical-attachment-origin.js";
import type { LegacyMediaPersistence } from "./media/ingest.js";
import { LegacyMediaIngestError } from "./media/ingest-error.js";
import { archiveLegacyM05, type M05ArchiveInput, type M05ArchiveCounters, type M05ArchiveTarget } from "./importers/m05.import.js";
import { M05_YARD_LINK_SOURCES, resolveExactM05RecordYard, storedM05YardSourceKey, type M05RecordYard, type M05YardLinkRepair } from "./importers/m05-yard-link.js";
import {
  LEGACY_M05_PRESENTATION_SOURCE_TABLE,
  LEGACY_M05_PRESENTATION_TARGET_MODEL,
  projectLegacyM05Presentations,
  type LegacyM05PresentationCounters,
  type LegacyM05PresentationProjection,
  type LegacyM05PresentationTarget,
} from "./importers/m05.presentations.js";
import { reconcileLegacySnapshot } from "./reconciliation.engine.js";
import { PrismaLegacyReconciliationRepository, saveLegacyReconciliationTx } from "./reconciliation-prisma.repository.js";
import { reconcileM04Report } from "./reconciliation.engine.js";
import type { M04ReconciliationMoneyEffect } from "./reconciliation.types.js";
import type { M04StoredLedgerFields } from "./importers/m04.import.js";
import { FINANCIAL_TITLE_STATUSES, type FinancialTitleStatus } from "../financial-titles/financial-title.types.js";
import { m04ReportDecimalToCents } from "./m04-financial-report.contract.js";
import { LegacyReconciliationService } from "./reconciliation.service.js";
import type { YardPayoutProfile } from "../payouts/payout.types.js";
import { PrismaPayoutRepository } from "../payouts/payout-store.prisma.js";
import type { M05FiscalProfile, M05TaxRule } from "./importers/m05.import.js";
import { assertNoStaleLegacyArchiveVersion } from "./legacy-archive-version-gate.js";
import { canonicalJson } from "./legacy-row.transformer.js";
import { assertLegacyM02InspectionManifest, type LegacyM02InspectionManifest } from "./importers/m02.js";
import { claimLegacyImportBranchForWrite, readLegacyImportBranchBindingInTx } from "./legacy-import-branch-binding.js";

type M04StoredRevision = HistoricalRecord & { links: Pick<HistoricalLink,
  "target_entity_type" | "target_entity_id" | "relation" | "match_confidence">[] };

function m04YardLink(yardId: string) {
  return { target_entity_type: "Yard", target_entity_id: yardId, relation: "record_yard", match_confidence: "exact" };
}

// A impressão cobre a prova que o payload não distingue (por exemplo, número e texto com a mesma grafia).
// O vínculo efetivo é conferido à parte, diretamente no acervo.
function m04ProofRef(entry: M04ArchiveEntry, unit: readonly M04ArchiveEntry[], yardId: string | null) {
  const proof = [
    unit.map(({ origin }) => [origin.table, origin.sourceKey]),
    entry.yardSourceKey ?? null,
    [...new Set(entry.missingReferences.concat(entry.yardSourceKey && !yardId ? ["yard"] : []))].sort(),
    entry.issues.map(({ reason }) => reason),
  ];
  return createHash("sha256").update(JSON.stringify(proof)).digest("hex");
}

function sameM04Identity(saved: M04StoredRevision, record: LegacyHistoricalRecordInput,
  sourceKey: string, proofRef: string, yardId: string | null): boolean {
  return isDeepStrictEqual({
    revision: [saved.source_system, saved.source_table, saved.source_key, saved.payload_schema_version],
    digest: saved.integrity_sha256,
    original: saved.payload,
    links: saved.links,
    references: saved.content_ref,
  }, {
    revision: [record.sourceSystem, record.sourceTable, sourceKey, record.payloadSchemaVersion],
    digest: record.integritySha256,
    original: record.payload,
    links: yardId ? [m04YardLink(yardId)] : [],
    references: proofRef,
  });
}

/** A origem exata precede o nome. O executor da unidade já arquivou a revisão e ainda não avançou o cursor. */
async function commitM04CatalogRow(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: M04ArchiveProjectionInput,
  source: M04ArchiveEntry["origin"],
  decision: Exclude<M04ClassificationDecision, { archiveOnly: true }>,
): Promise<"created" | "reused" | "par_incompleto" | "conflito_de_cadastro"> {
  if ("motive" in decision) return decision.motive;
  const { kind, name, common } = decision;
  const origin = {
    tenant_id: tenantId, source_system: input.sourceSystem, source_table: source.table,
    source_key: source.sourceKey, target_model: kind === "CostCenter" ? "CostCenter" : "FinancialCategory",
  };
  const maps = await tx.legacyRecordMap.findMany({
    where: origin, select: { target_id: true, relation_type: true }, take: 2,
  });
  const [map] = maps;
  if (map) {
    if (maps.length !== 1 || map.relation_type !== "1:1") return "conflito_de_cadastro";
    const mapped = kind === "CostCenter"
      ? await tx.costCenter.findFirst({ where: { tenant_id: tenantId, id: map.target_id, is_active: true } })
      : await tx.financialCategory.findFirst({
        where: { id: map.target_id, kind, is_active: true,
          ...(common ? { OR: [{ tenant_id: tenantId }, { tenant_id: null }] } : { tenant_id: tenantId }) },
      });
    return mapped ? "reused" : "conflito_de_cadastro";
  }

  const byName = { equals: name, mode: "insensitive" as const };
  const actor = input.actorUserId ?? undefined;
  let targetId: string;
  if (kind === "CostCenter") {
    const centers = await tx.costCenter.findMany({
      where: { tenant_id: tenantId, name: byName }, select: { id: true, is_active: true }, take: 2,
    });
    if (centers.length > 1 || centers[0]?.is_active === false) return "conflito_de_cadastro";
    targetId = centers[0]?.id ?? (await new PrismaCostCenterRepository(tx).create({
      tenantId, name, createdBy: actor, updatedBy: actor,
    })).id;
  } else {
    const filter = { kind, name: byName, is_active: true };
    let categories = await tx.financialCategory.findMany({
      where: { ...filter, tenant_id: tenantId }, select: { id: true }, take: 2,
    });
    if (categories.length === 0 && common) {
      categories = await tx.financialCategory.findMany({
        where: { ...filter, tenant_id: null }, select: { id: true }, take: 2,
      });
      if (categories.length === 0) return "par_incompleto";
    }
    if (categories.length > 1) return "conflito_de_cadastro";
    targetId = categories[0]?.id ?? (await new PrismaFinancialCategoryRepository(tx).create({
      tenantId, kind, name, createdBy: actor, updatedBy: actor,
    })).id;
  }

  const claimed = await tx.legacyRecordMap.findFirst({
    where: { tenant_id: tenantId, source_system: input.sourceSystem, source_table: source.table,
      target_model: origin.target_model, target_id: targetId },
    select: { id: true },
  });
  if (claimed) return "conflito_de_cadastro";
  await tx.legacyRecordMap.create({
    data: {
      ...origin, source_key_normalized: normalizeLegacySourceKey(source.sourceKey), target_id: targetId,
      relation_type: "1:1", import_batch_id: input.importBatchId, created_by: actor, updated_by: actor,
    },
  });
  return "created";
}


async function commitM04MoneyRow(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: M04ArchiveProjectionInput,
  entry: M04ArchiveEntry,
  revisionKey: string,
  unit: readonly M04ArchiveEntry[],
  yardId: string | undefined,
): Promise<{ kind: "applied" | "replayed" | "historical" } | { kind: "hold"; motive: string }> {
  const money = entry.money!;
  if (money.kind === "hold") return money;
  const pair = money.confirmedPair;
  const identity = ({ table, sourceKey }: M04ArchiveEntry["origin"]) => JSON.stringify([table, sourceKey]);
  if (pair ? unit.length !== 2 || unit.filter(({ money }) => money && "confirmedPair" in money && money.confirmedPair !== undefined).length !== 1
    || unit.some(({ origin }) => !pair.some((member) => identity(member) === identity(origin)))
    : unit.length !== 1) return { kind: "hold", motive: "par_incompleto" };
  const actorUserId = input.actorUserId;
  if (!actorUserId) throw new Error("legacy_m04_financial_operator_required");
  const base = { tenant_id: tenantId, source_system: input.sourceSystem };
  const mapsFor = (table: string, sourceKey: string, model: string) => tx.legacyRecordMap.findMany({
    where: { ...base, source_table: table, source_key: sourceKey, target_model: model },
    select: { target_id: true, relation_type: true }, take: 2,
  });
  const unique = (maps: Awaited<ReturnType<typeof mapsFor>>) =>
    maps.length === 1 && maps[0]?.relation_type === "1:1" ? maps[0].target_id : undefined;
  const writeMap = (table: string, key: string, model: string, id: string) => tx.legacyRecordMap.create({
    data: {
      ...base, source_table: table, source_key: key, source_key_normalized: normalizeLegacySourceKey(key),
      target_model: model, target_id: id, relation_type: "1:1", import_batch_id: input.importBatchId,
      created_by: actorUserId, updated_by: actorUserId,
    },
  });
  const { table, sourceKey } = entry.origin;
  const [terminals, ...titlesByOrigin] = await Promise.all([
    Promise.all(unit.map((member) => mapsFor(member.record.sourceTable, member.origin.sourceKey, "M04TerminalAccount"))),
    ...unit.map((member) => mapsFor(member.record.sourceTable, member.origin.sourceKey, "FinancialTitle")),
  ]);
  const titles = titlesByOrigin[0] ?? [];
  if (titlesByOrigin.some((maps) => maps.length !== titles.length || unique(maps) !== unique(titles))) {
    return { kind: "hold", motive: "par_recombinado" };
  }
  if (money.kind === "history") {
    if (titles.length) return { kind: "hold", motive: "estorno_ou_cancelamento_de_origem_promovida" };
    if (terminals.some((maps) => !maps.length)) {
      const revision = await tx.historicalRecord.findUniqueOrThrow({
        where: { tenant_id_source_table_source_key: {
          tenant_id: tenantId, source_table: entry.record.sourceTable, source_key: revisionKey,
        } },
        select: { id: true },
      });
      for (const [index, member] of unit.entries()) {
        if (terminals[index]!.length === 0) {
          await writeMap(member.record.sourceTable, member.origin.sourceKey, "M04TerminalAccount", revision.id);
        }
      }
    }
    return { kind: "historical" };
  }
  if (terminals.some((maps) => maps.length > 0)) return { kind: "hold", motive: "encerrado_reaparece_aberto" };
  if (titles.length && !unique(titles)) return { kind: "hold", motive: "destino_previo_sem_claim" };

  const { projection } = money;
  const customer = projection.direction === "receivable";
  const [accountMaps, partyMaps, entryMaps] = await Promise.all([
    mapsFor("bancos", projection.accountSourceKey, "FinancialAccount"),
    mapsFor("pessoas", projection.partySourceKey, customer ? "Customer" : "Supplier"),
    mapsFor(entry.record.sourceTable, sourceKey, "FinancialEntry"),
  ]);
  const entryId = unique(entryMaps);
  if (entryMaps.length && !entryId) return { kind: "hold", motive: "destino_previo_sem_claim" };
  const accountId = unique(accountMaps);
  const partyId = unique(partyMaps);
  if (!accountId || !partyId) return { kind: "hold", motive: "par_incompleto" };
  const partyFilter = { tenant_id: tenantId, id: partyId, is_active: true };
  const [account, party] = await Promise.all([
    tx.financialAccount.findFirst({
      where: { tenant_id: tenantId, id: accountId, is_active: true, status: "active" },
      select: { id: true, currency: true },
    }),
    customer ? tx.customer.findFirst({ where: partyFilter, select: { id: true, name: true } })
      : tx.supplier.findFirst({ where: partyFilter, select: { id: true, name: true } }),
  ]);
  if (!account || !party) return { kind: "hold", motive: "par_incompleto" };

  let settlement;
  if (money.settlement) {
    const { author, ...facts } = money.settlement;
    const authors = author ? await mapsFor(author.table, author.sourceKey, "User") : [];
    const historicalAuthorId = unique(authors);
    if (author && (!historicalAuthorId || !await tx.user.findFirst({
      where: { tenant_id: tenantId, id: historicalAuthorId }, select: { id: true },
    }))) return { kind: "hold", motive: authors.length > 1 ? "autor_baixa_ambiguo" : "autor_baixa_ausente" };
    settlement = { ...facts, historicalAuthorId };
  }

  const correctionKey = (id: string) => createHash("sha256").update(JSON.stringify([table, sourceKey, id])).digest("hex");
  let correction;
  if (money.revision) {
    const { id, predecessorId, previousCents } = money.revision;
    if (!id.trim() || !/^\d{1,12}$/.test(previousCents) || !titles.length) {
      return { kind: "hold", motive: "ajuste_sem_predecessor" };
    }
    const confirmed = await mapsFor(entry.record.sourceTable, correctionKey(id), "M04FinancialAdjustment");
    const predecessor = predecessorId === undefined ? [] :
      await mapsFor(entry.record.sourceTable, correctionKey(predecessorId), "M04FinancialAdjustment");
    const predecessorChangeId = unique(predecessor);
    if ((confirmed.length && !unique(confirmed)) || (predecessorId !== undefined && !predecessorChangeId)) {
      return { kind: "hold", motive: "predecessor_superado" };
    }
    correction = { previousCents: BigInt(previousCents), confirmedChangeId: unique(confirmed), predecessorChangeId };
  }
  const originOf = (member: M04ArchiveEntry["origin"]) => legacyM04RowOrigin(member.table, member.sourceKey, input.sourceSystem);
  const actionOrigin = pair ? legacyM04PairOrigin(originOf(pair[0]), originOf(pair[1])) : originOf(entry.origin);
  const result = await applyLegacyM04Finance(createFinancialUowContextForTx(tx, tenantId), {
    ...input, tenantId, actorUserId, origin: actionOrigin,
    projection, account, party, settlement, correction, yardId: pair ? yardId : undefined,
  }, unique(titles), entryId);
  if (result.kind === "applied") {
    for (const member of unit) await writeMap(member.record.sourceTable, member.origin.sourceKey, "FinancialTitle", result.titleId);
  }
  if ((result.kind === "applied" && "entryId" in result) || result.kind === "settled") {
    await writeMap(entry.record.sourceTable, sourceKey, "FinancialEntry", result.entryId!);
  }
  if (result.kind === "adjusted" && money.revision) {
    await writeMap(entry.record.sourceTable, correctionKey(money.revision.id), "M04FinancialAdjustment", result.changeId);
    await writeMap(entry.record.sourceTable, revisionKey, "FinancialTitleChange", result.changeId);
  }
  if (result.kind === "adjusted" || result.kind === "settled") return { kind: "applied" };
  return result;
}

/** Banco, agência e número da conta: do vínculo com a instituição do retrato ou da ficha completada pelo Financeiro. */
async function m04BankIdentity(
  tx: Prisma.TransactionClient,
  tenantId: string,
  sourceSystem: string,
  proof: Extract<M04AccountPartyDecision, { kind: "FinancialAccount" }>["bank"],
) {
  if ("kind" in proof) {
    return { kind: proof.kind, bank_name: proof.bankName ?? null, agency: proof.agency ?? null, account_number: proof.accountNumber ?? null };
  }
  const { institutionSourceKey, agency, accountNumber } = proof;
  const institutionMaps = await tx.legacyRecordMap.findMany({
    where: {
      tenant_id: tenantId, source_system: sourceSystem, source_table: "financeiras", source_key: institutionSourceKey,
      target_model: "FinancialInstitution",
    },
    select: { target_id: true, relation_type: true }, take: 2,
  });
  const [institutionMap] = institutionMaps;
  if (!institutionMap) return "par_incompleto" as const;
  if (institutionMaps.length !== 1 || institutionMap.relation_type !== "1:1") return "conflito_de_cadastro" as const;
  const institution = await tx.financialInstitution.findFirst({
    where: { tenant_id: tenantId, id: institutionMap.target_id, is_active: true }, select: { name: true },
  });
  if (!institution || institution.name.length > 120) return "par_incompleto" as const;
  return { kind: "bank", bank_name: institution.name, agency, account_number: accountNumber };
}

async function commitM04AccountParty(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: M04ArchiveProjectionInput,
  source: M04ArchiveEntry["origin"],
  decision: M04AccountPartyDecision,
  resolveYard: (sourceKey: string) => Promise<string | null>,
): Promise<"created" | "reused" | "par_incompleto" | "conflito_de_cadastro"> {
  if ("motive" in decision) return decision.motive;
  const origin = {
    tenant_id: tenantId, source_system: input.sourceSystem, source_table: source.table, source_key: source.sourceKey,
  };
  const { kind, name } = decision;
  const maps = await tx.legacyRecordMap.findMany({
    where: { ...origin, target_model: source.table === "pessoas" ? { in: ["Customer", "Supplier"] } : kind },
    select: { target_id: true, relation_type: true, target_model: true }, take: 2,
  });
  const [map] = maps;
  if (map && (maps.length !== 1 || map.relation_type !== "1:1")) return "conflito_de_cadastro";
  if (map && map.target_model !== kind) return "conflito_de_cadastro";

  const actor = input.actorUserId ?? null;
  const base = { tenant_id: tenantId, created_by: actor, updated_by: actor, name };
  const byName = { equals: name, mode: "insensitive" as const };
  const select = { id: true };
  let targetId: string;
  if (kind === "FinancialAccount") {
    const bank = await m04BankIdentity(tx, tenantId, input.sourceSystem, decision.bank);
    if (typeof bank === "string") return bank;
    const active = { tenant_id: tenantId, is_active: true };
    const account = await tx.financialAccount.findFirst({
      // Caixa e carteira só se identificam pelo nome; conta de banco, também por banco, agência e número.
      where: map ? { ...active, id: map.target_id, ...bank }
        : { ...active, OR: [{ name: byName }, ...(bank.kind === "bank" ? [bank] : [])] },
      select,
    });
    if (map) return account ? "reused" : "conflito_de_cadastro";
    if (account) return "conflito_de_cadastro";
    targetId = (await tx.financialAccount.create({ data: { ...base, ...bank }, select })).id;
  } else {
    const { document, documentInput, email, phone } = decision;
    const identity = { tenant_id: tenantId, document: { in: documentForms(documentInput) } };
    const mapped = map ? { ...identity, id: map.target_id, is_active: true } : undefined;
    const data = { ...base, document, email, phone };
    if (kind === "Customer") {
      const customer = await tx.customer.findFirst({ where: mapped ?? identity, select });
      if (map) return customer ? "reused" : "conflito_de_cadastro";
      if (customer || await tx.supplier.findFirst({ where: identity, select })) return "conflito_de_cadastro";
      targetId = (await tx.customer.create({ data, select })).id;
    } else {
      const supplier = await tx.supplier.findFirst({
        where: mapped ?? { tenant_id: tenantId, OR: [{ document: identity.document }, { name: byName }] }, select,
      });
      if (map) return supplier ? "reused" : "conflito_de_cadastro";
      if (supplier || await tx.customer.findFirst({ where: identity, select })) return "conflito_de_cadastro";
      // Como no cadastro normal, o fornecedor nasce vinculado a pátio ou filial, com autor e auditoria do vínculo.
      if (!actor) throw new Error("legacy_m04_financial_operator_required");
      const yardIds = new Set<string>();
      for (const yard of decision.yards) {
        const yardId = await resolveYard(yard);
        if (!yardId) return "par_incompleto";
        yardIds.add(yardId);
      }
      const scopes: SupplierAccessScopeItem[] = [
        ...[...yardIds].map((resourceId) => ({ type: "YARD" as const, resourceId })),
        ...decision.branches.map((resourceId) => ({ type: "BRANCH" as const, resourceId })),
      ];
      if (!scopes.length) return "par_incompleto";
      // A organização carrega o sistema antigo numa filial só: a gravação com filial reclama essa vinculação, como nas outras cargas.
      for (const branchId of decision.branches) await claimLegacyImportBranchForWrite(tx, tenantId, branchId);
      targetId = (await tx.supplier.create({ data, select })).id;
      await linkNewSupplierScopes(tx, { tenantId, userId: actor }, targetId, scopes);
    }
  }
  // O documento ilegível trocado na ficha fica no de-para, pela coluna de origem: é a procedência, e não vai a cadastro nem a acervo.
  const replaced = "replacedDocument" in decision ? decision.replacedDocument : undefined;
  for (const { source_table, source_key } of [
    { source_table: source.table, source_key: source.sourceKey },
    ...(replaced ? [{ source_table: "pessoas.pe_cpfcnpj", source_key: replaced }] : []),
  ]) {
    await tx.legacyRecordMap.create({
      data: {
        ...origin, source_table, source_key, source_key_normalized: normalizeLegacySourceKey(source_key), target_model: kind,
        target_id: targetId, relation_type: "1:1", import_batch_id: input.importBatchId, created_by: actor, updated_by: actor,
      },
    });
  }
  return "created";
}

// B-CADASTROS-COMPLETOS (F12): o que não tem o mínimo ESPERA (`hold_missing_criteria`), nunca some calado.
export function holdMissingCriteria(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: {
    readonly importBatchId: string;
    readonly sourceSystem: string;
    readonly actorUserId?: string | null;
    readonly preserveReasons?: boolean;
  },
) {
  return async (sourceTable: string, sourceKey: string, reason: string): Promise<void> => {
    const sourceKeyRef = legacyIssueKeyRef(input.sourceSystem, sourceTable, sourceKey);
    if (input.preserveReasons) {
      return upsertLegacyImportIssuePreservingReasons(tx, {
        tenantId,
        importBatchId: input.importBatchId,
        actorUserId: input.actorUserId,
        issue: { sourceTable, sourceKeyRef, issueCode: "hold_missing_criteria", severity: "review", reason },
      });
    }
    const key = {
      tenant_id: tenantId,
      import_batch_id: input.importBatchId,
      source_table: sourceTable,
      source_key_ref: sourceKeyRef,
      issue_code: "hold_missing_criteria",
    };
    await tx.legacyImportIssue.upsert({
      where: { tenant_id_import_batch_id_source_table_source_key_ref_issue_code: key },
      create: { ...key, severity: "review", reason, created_by: input.actorUserId ?? null, updated_by: input.actorUserId ?? null },
      update: {},
    });
  };
}

function m03CatalogTerm(payload: Readonly<Record<string, unknown>>, column: "it_franquia" | "it_cobranca_max") {
  const cents = payload[column];
  if (cents === null || cents === undefined) return undefined;
  if (typeof cents !== "string" || !/^(?:\d+|-0)$/.test(cents) || BigInt(cents) >= 10n ** 16n) {
    throw new ServiceCatalogError(422, "SERVICE_CATALOG_INVALID", "service_incomplete", `Campo inválido: ${column}.`);
  }
  return new Prisma.Decimal(cents).div(100);
}

// J3-02 (CA-13): o mesmo total cobrindo mais dias é prova nova e não pede revisão do valor. Todo o resto pede.
function onlyExtendsReceipt(previous: unknown, current: unknown): boolean {
  const [before, after] = [previous, current].map((payload) => (payload as Record<string, unknown>).batchReceipt as
    { entryDay?: unknown; billedThrough?: unknown; settledAmount?: unknown } | null | undefined);
  return typeof before?.billedThrough === "string" && typeof after?.billedThrough === "string"
    && before.entryDay === after.entryDay && before.settledAmount === after.settledAmount
    && after.billedThrough > before.billedThrough;
}

const HELD_TERM_TEMPLATE_REASONS = {
  term_template_branch_shared: "A filial recebe mais de uma empresa do sistema antigo: escolha o modelo do termo no cadastro da filial.",
  term_template_company_unmapped: "A empresa do modelo da Polícia Rodoviária Federal não tem filial definida.",
} as const;

const HELD_BRANCH_REASONS = {
  missing_name: "Falta o nome.",
  missing_company: "Falta a filial (empresa).",
  missing_sector: "Falta o setor.",
  missing_yard: "Falta o pátio.",
} as const;

const HELD_MEMBER_REASONS = {
  department_held: "Equipe do usuário ainda espera cadastro.",
  department_not_found: "Equipe do usuário não entrou.",
  user_not_found: "Usuário não encontrado.",
} as const;
import { OPEN_PROCESS_STATUSES, type ImpoundStatus } from "../impound/impound.types.js";
import { conferenceCompletenessError } from "./importers/m03-conference-evidence.js";
import { projectConferenceEvidence, type M03ConferenceProjectionInput } from "./importers/m03-conference-evidence.import.js";
import { readConferenceEvidenceAmount } from "../release/legacy-billed-period-evidence.js";
import { PrismaLegacyUserReconciliationRepository } from "./legacy-user-reconciliation-prisma.repository.js";

/**
 * B-LEG-M05-05 F2b — porta de leitura do perfil de imposto do M05, injetada. O caminho de carga não importa o módulo fiscal
 * (B-LEG-M14-05 C2/C4); quem compõe passa o leitor real (`legacyM05TaxReader`, em `legacy-import-m05-tax-reader.ts`).
 * `businessDay` captura o dia de negócio UMA vez; `readTaxRules` lê na transação do chamador, sem abrir outra.
 */
export type LegacyM05TaxReader = {
  businessDay(now: Date): Date;
  readTaxRules(tx: Prisma.TransactionClient, tenantId: string, businessDay: Date): Promise<readonly M05TaxRule[]>;
};

export const LEGACY_GEOGRAPHIC_TX_TIMEOUT_MS = 600_000;

type LegacyYardWriter = (
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: ProjectLegacyYardsInput,
) => Promise<ReadonlyMap<string, string | null>>;

export type GuardLegacyImportBatchCreation = (
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: CreateLegacyImportBatchInput,
) => Promise<void>;

export type GuardLegacyLoad = (tx: Prisma.TransactionClient, tenantId: string, batchId?: string) => Promise<void>;

const M04_PRIVATE_SOURCE_TABLES = LEGACY_M04_SOURCE_TABLES.map(m04PrivateSourceTable);
const M04_HOLD_REASON_PREFIX = "m04\\_";

function openM04BlockingHoldsWhere(tenantId: string): Prisma.LegacyImportIssueWhereInput {
  return {
    tenant_id: tenantId, severity: "blocking", state: "open",
    source_table: { in: M04_PRIVATE_SOURCE_TABLES }, reason: { startsWith: M04_HOLD_REASON_PREFIX },
  };
}

export class PrismaLegacyImportRepository implements LegacyImportRepository {
  readonly previewYards?: LegacyImportRepository["previewYards"];
  readonly projectYards?: LegacyImportRepository["projectYards"];
  readonly projectM02Media?: LegacyImportRepository["projectM02Media"];

  constructor(
    private readonly client: PrismaClient,
    private readonly clock: () => Date = () => new Date(),
    private readonly m05TaxReader?: LegacyM05TaxReader,
    private readonly geographicTxTimeoutMs = LEGACY_GEOGRAPHIC_TX_TIMEOUT_MS,
    private readonly legacySaleWriter: LegacySaleWriter = applyLegacySaleTx,
    yardWriter?: LegacyYardWriter,
    readonly m04ProveSource?: M04ProveSource,
    private readonly guardBatchCreation?: GuardLegacyImportBatchCreation,
    m02MediaWriter?: typeof applyLegacyM02Media,
    private readonly guardLoad?: GuardLegacyLoad,
    yardReader?: (
      tx: Prisma.TransactionClient,
      tenantId: string,
      input: Parameters<NonNullable<LegacyImportRepository["previewYards"]>>[1],
    ) => ReturnType<NonNullable<LegacyImportRepository["previewYards"]>>,
  ) {
    if (yardReader) {
      this.previewYards = (tenantId, input) => withTenantRls(
        this.client, tenantId, (tx) => yardReader(tx, tenantId, input),
        { isolationLevel: "RepeatableRead", timeout: 60_000 },
      );
    }
    if (m02MediaWriter) {
      this.projectM02Media = (tenantId, input, lease) => m02MediaWriter(this.m02Client(tenantId, lease), tenantId, input);
    }
    if (yardWriter) {
      this.projectYards = (tenantId, input, lease) => this.writeYards(tenantId, input, lease, yardWriter);
    }
  }

  createBatch(tenantId: string, input: CreateLegacyImportBatchInput): Promise<LegacyImportBatch> {
    assertIdentity(input);
    return withTenantRls(this.client, tenantId, async (tx) => {
      await this.guardLoad?.(tx, tenantId);
      return tx.legacyImportBatch.create({
        data: {
          tenant_id: tenantId,
          source_snapshot: input.sourceSnapshot,
          extractor_version: input.extractorVersion,
          transformer_version: input.transformerVersion,
          dictionary_version: input.dictionaryVersion,
          scope: input.scope,
          source_organization_map_version: input.sourceOrganizationMapVersion ?? null,
          target_yard_legacy_id: input.targetYardLegacyId ?? null,
          ...(input.yardSelection && { checkpoint: { yardSelection: input.yardSelection } }),
          ...(input.m04Checkpoint && { checkpoint: { m04: input.m04Checkpoint } }),
          ...(input.m02SnapshotDate && {
            checkpoint: {
              m02SnapshotDate: input.m02SnapshotDate,
              ...(input.m02MediaManifestDigest && { m02MediaManifestDigest: input.m02MediaManifestDigest }),
              ...(input.m02InspectionManifest && { m02InspectionManifest: input.m02InspectionManifest }),
            },
          }),
          operator_id: input.operatorId ?? null,
          created_by: input.actorUserId ?? null,
          updated_by: input.actorUserId ?? null,
        },
      });
    });
  }

  createBatchAndAcquireLease(
    tenantId: string,
    input: CreateLegacyImportBatchInput,
  ): Promise<{ readonly batch: LegacyImportBatch; readonly lease: LegacyImportLeaseIdentity }> {
    assertIdentity(input);
    return withTenantRls(this.client, tenantId, async (tx) => {
      await this.guardLoad?.(tx, tenantId);
      await this.guardBatchCreation?.(tx, tenantId, input);
      const created = await tx.legacyImportBatch.create({
        data: {
          tenant_id: tenantId,
          source_snapshot: input.sourceSnapshot,
          extractor_version: input.extractorVersion,
          transformer_version: input.transformerVersion,
          dictionary_version: input.dictionaryVersion,
          scope: input.scope,
          source_organization_map_version: input.sourceOrganizationMapVersion ?? null,
          target_yard_legacy_id: input.targetYardLegacyId ?? null,
          ...(input.yardSelection && { checkpoint: { yardSelection: input.yardSelection } }),
          ...(input.m04Checkpoint && { checkpoint: { m04: input.m04Checkpoint } }),
          ...(input.m02SnapshotDate && {
            checkpoint: {
              m02SnapshotDate: input.m02SnapshotDate,
              ...(input.m02MediaManifestDigest && { m02MediaManifestDigest: input.m02MediaManifestDigest }),
              ...(input.m02InspectionManifest && { m02InspectionManifest: input.m02InspectionManifest }),
            },
          }),
          operator_id: input.operatorId ?? null,
          created_by: input.actorUserId ?? null,
          updated_by: input.actorUserId ?? null,
        },
      });
      const lease = await acquireLeaseOnTx(tx, tenantId, created.id);
      // D2 — marca `running` NESTA transação de aquisição (M-01 mira esta atualização, não a do commitTable).
      const batch = await tx.legacyImportBatch.update({
        where: { tenant_id_id: { tenant_id: tenantId, id: created.id } },
        data: {
          state: "running",
          started_at: created.started_at ?? new Date(),
          finished_at: null,
          updated_by: input.actorUserId ?? null,
        },
      });
      return { batch, lease };
    });
  }

  acquireLeaseForBatch(
    tenantId: string, batchId: string, tariffIdentity?: string | null, m02InspectionManifest?: LegacyM02InspectionManifest,
  ): Promise<LegacyImportLeaseIdentity> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      await this.guardLoad?.(tx, tenantId, batchId);
      const batch = await tx.legacyImportBatch.findFirst({ where: { tenant_id: tenantId, id: batchId } });
      if (!batch) throw new LegacyImportError("legacy_import_batch_not_found", "batch_not_found");
      const lease = await acquireLeaseOnTx(tx, tenantId, batchId);
      // D2 — marca `running` NESTA transação de retomada (M-01 mira esta atualização, não a do commitTable).
      const resumed = await tx.legacyImportBatch.update({
        where: { tenant_id_id: { tenant_id: tenantId, id: batchId } },
        data: {
          state: "running",
          started_at: batch.started_at ?? new Date(),
          finished_at: null,
        },
      });
      // Se o checkpoint avançou após a leitura do runner, reverta também a aquisição da lease.
      if (tariffIdentity !== undefined) assertM03TariffSnapshot(resumed.checkpoint, tariffIdentity);
      assertLegacyM02InspectionManifest(resumed.checkpoint, m02InspectionManifest);
      return lease;
    });
  }

  findBatch(tenantId: string, batchId: string): Promise<LegacyImportBatch | null> {
    return withTenantRls(this.client, tenantId, (tx) =>
      tx.legacyImportBatch.findFirst({ where: { tenant_id: tenantId, id: batchId } }),
    );
  }

  resumeBatch(
    tenantId: string,
    batchId: string,
    input: ResumeLegacyImportBatchInput,
    lease?: LegacyImportLeaseIdentity,
  ): Promise<LegacyImportBatch> {
    assertIdentity(input);
    assertCounters(input);
    return withTenantRls(this.client, tenantId, async (tx) => {
      await this.guardLoad?.(tx, tenantId, batchId);
      if (lease) {
        if (lease.batchId !== batchId) throw new LegacyImportLeaseLostError();
        await lockAndAssertLegacyImportLease(tx, tenantId, lease);
      }
      const batch = await requireLockedLegacyImportBatch(tx, tenantId, batchId);
      assertM03CheckpointUnchanged(batch.checkpoint, input.checkpoint);
      assertYardSelectionUnchanged(batch.checkpoint, input.checkpoint);
      if (
        batch.source_snapshot !== input.sourceSnapshot ||
        batch.extractor_version !== input.extractorVersion ||
        batch.transformer_version !== input.transformerVersion ||
        batch.dictionary_version !== input.dictionaryVersion ||
        batch.scope !== input.scope
      ) {
        throw new LegacyImportError(
          "legacy_import_checkpoint_identity_mismatch",
          "snapshot_or_version_or_scope_changed",
        );
      }

      return tx.legacyImportBatch.update({
        where: { tenant_id_id: { tenant_id: tenantId, id: batchId } },
        data: {
          checkpoint: input.checkpoint as Prisma.InputJsonValue,
          rows_read: input.counters.rowsRead,
          rows_written: input.counters.rowsWritten,
          rows_held: input.counters.rowsHeld,
          rows_skipped_structure_only: input.counters.rowsSkippedStructureOnly,
          state: input.state,
          started_at: batch.started_at ?? new Date(),
          finished_at: input.finishedAt ?? null,
          updated_by: input.actorUserId ?? null,
        },
      });
    });
  }

  heartbeatLegacyImportLease(tenantId: string, lease: LegacyImportLeaseIdentity): Promise<void> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      await this.guardLoad?.(tx, tenantId, lease.batchId);
      const affected = await tx.$executeRaw`
        UPDATE legacy_import_tenant_leases
        SET heartbeat_at = clock_timestamp(),
            expires_at = clock_timestamp() + make_interval(secs => ${LEGACY_IMPORT_LEASE_SECONDS}),
            updated_at = clock_timestamp()
        WHERE tenant_id = ${tenantId}::uuid
          AND import_batch_id = ${lease.batchId}::uuid
          AND owner_token = ${lease.ownerToken}::uuid
          AND generation = ${lease.generation}
          AND expires_at > clock_timestamp()
      `;
      if (affected === 0) throw new LegacyImportLeaseLostError();
    });
  }

  finishBatchAndReleaseLease(
    tenantId: string,
    batchId: string,
    input: ResumeLegacyImportBatchInput,
    lease: LegacyImportLeaseIdentity,
  ): Promise<LegacyImportBatch> {
    assertIdentity(input);
    assertCounters(input);
    return withTenantRls(this.client, tenantId, async (tx) => {
      await this.guardLoad?.(tx, tenantId, batchId);
      await lockAndAssertLegacyImportLease(tx, tenantId, lease);
      const batch = await requireLockedLegacyImportBatch(tx, tenantId, batchId);
      assertM03CheckpointUnchanged(batch.checkpoint, input.checkpoint);
      assertYardSelectionUnchanged(batch.checkpoint, input.checkpoint);
      if (
        batch.source_snapshot !== input.sourceSnapshot ||
        batch.extractor_version !== input.extractorVersion ||
        batch.transformer_version !== input.transformerVersion ||
        batch.dictionary_version !== input.dictionaryVersion ||
        batch.scope !== input.scope
      ) {
        throw new LegacyImportError(
          "legacy_import_checkpoint_identity_mismatch",
          "snapshot_or_version_or_scope_changed",
        );
      }
      let checkpoint = input.checkpoint;
      const m04 = m04CheckpointOf(checkpoint);
      const state = m04 && input.state === "done" &&
        await tx.legacyImportIssue.count({ where: openM04BlockingHoldsWhere(tenantId) }) > 0
        ? "failed" : input.state;
      if (state !== input.state) checkpoint = { ...checkpoint, complete: false };
      if (state === "done") {
        await assertPersistedM08RoleCoverage(tx, batch, input.m08LinkPassRan === true, input.actorUserId, input.checkpoint.m01 !== undefined);
        if (input.m08LinkPassRan) {
          // A conferência da cobertura pode gravar os últimos motivos de revisão sob a lease.
          const summary = await readLegacyBatchIssueSummary(tx, tenantId, batchId, readM08Checkpoint(checkpoint)?.buyerAuctionExited);
          if (summary.openBlocking) throw new Error("legacy_import_blocking_issues_open");
          if (summary.reasons.length) checkpoint = { ...checkpoint, issueSummary: summary };
        }
      }
      const updated = await tx.legacyImportBatch.update({
        where: { tenant_id_id: { tenant_id: tenantId, id: batchId } },
        data: {
          checkpoint: checkpoint as Prisma.InputJsonValue,
          rows_read: input.counters.rowsRead,
          rows_written: input.counters.rowsWritten,
          rows_held: input.counters.rowsHeld,
          rows_skipped_structure_only: input.counters.rowsSkippedStructureOnly,
          state,
          started_at: batch.started_at ?? new Date(),
          finished_at: input.finishedAt ?? null,
          updated_by: input.actorUserId ?? null,
        },
      });
      if (input.m04Reconciliation) {
        const projection = input.m04Reconciliation;
        const evidence = await this.readM04BatchArchiveEvidence(tx, tenantId, projection);
        const { fields, ...money } = await this.readM04BatchLedgerEvidence(tx, tenantId, projection);
        const snapshot = produceM04BatchEvidence(projection, evidence, money, fields);
        // A evidência já inclui as esperas reaproveitadas por origem exata, inclusive em lote incompleto.
        const report = reconcileM04Report({
          ...snapshot, incompleteBatch: state !== "done",
          allocation: reconcileM04MoneyAllocation(projection, evidence, money), ...(projection.financialMoney && { accounts: reconcileM04AccountDestinations(projection, evidence) }),
        });
        const previous = batch.checkpoint;
        const hadIncompleteReport = previous !== null && typeof previous === "object" && !Array.isArray(previous)
          && previous.complete === false && batch.state !== "done";
        await saveLegacyReconciliationTx(tx, tenantId, input.actorUserId ?? null, { ...report, batchId }, hadIncompleteReport);
      }
      await releaseLeaseOnTx(tx, tenantId, lease);
      return updated;
    }, input.m04Reconciliation ? { timeout: 60_000, isolationLevel: "RepeatableRead" } : undefined);
  }

  failBatchAndReleaseLease(
    tenantId: string,
    batchId: string,
    lease: LegacyImportLeaseIdentity,
  ): Promise<LegacyImportBatch> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      await this.guardLoad?.(tx, tenantId, batchId);
      let holds = true;
      try {
        await lockAndAssertLegacyImportLease(tx, tenantId, lease);
      } catch (error) {
        if (error instanceof LegacyImportLeaseLostError) holds = false;
        else throw error;
      }
      if (holds) {
        await tx.legacyImportBatch.update({
          where: { tenant_id_id: { tenant_id: tenantId, id: batchId } },
          data: { state: "failed", finished_at: new Date(), updated_by: null },
        });
      }
      await releaseLeaseOnTx(tx, tenantId, lease);
      const batch = await tx.legacyImportBatch.findFirst({ where: { tenant_id: tenantId, id: batchId } });
      if (!batch) throw new LegacyImportError("legacy_import_batch_not_found", "batch_not_found");
      return batch;
    });
  }

  putRecordMap(tenantId: string, input: PutLegacyRecordMapInput): Promise<LegacyRecordMap> {
    assertNonBlank(input.sourceSystem, "source_system_required", true);
    assertNonBlank(input.sourceTable, "source_table_required", true);
    assertNonBlank(input.sourceKey, "source_key_required", false);
    assertNonBlank(input.targetModel, "target_model_required", true);

    return withTenantRls(this.client, tenantId, async (tx) => {
      await this.guardLoad?.(tx, tenantId, input.importBatchId);
      return tx.legacyRecordMap.upsert({
        where: {
          tenant_id_source_system_source_table_source_key_target_model_target_id: {
            tenant_id: tenantId,
            source_system: input.sourceSystem,
            source_table: input.sourceTable,
            source_key: input.sourceKey,
            target_model: input.targetModel,
            target_id: input.targetId,
          },
        },
        create: {
          tenant_id: tenantId,
          source_system: input.sourceSystem,
          source_table: input.sourceTable,
          source_key: input.sourceKey,
          source_key_normalized: normalizeLegacySourceKey(input.sourceKey),
          target_model: input.targetModel,
          target_id: input.targetId,
          relation_type: input.relationType,
          import_batch_id: input.importBatchId,
          created_by: input.actorUserId ?? null,
          updated_by: input.actorUserId ?? null,
        },
        update: {},
      });
    });
  }

  persistDictionaryEntry(
    tenantId: string,
    importBatchId: string,
    input: PersistLegacyDictionaryEntry,
  ): Promise<void> {
    assertNonBlank(input.dictionaryVersion, "dictionary_version_required", true);
    assertNonBlank(input.sourceCode, "dictionary_source_code_required", false);
    assertNonBlank(input.label, "dictionary_label_required", true);
    const normalizedSourceKey = normalizeLegacySourceKey(input.sourceCode);

    return withTenantRls(this.client, tenantId, async (tx) => {
      await this.guardLoad?.(tx, tenantId, importBatchId);
      const batch = await tx.legacyImportBatch.findFirst({
        where: { tenant_id: tenantId, id: importBatchId },
        select: { dictionary_version: true },
      });
      if (!batch) throw new LegacyImportError("legacy_import_batch_not_found", "batch_not_found");
      if (batch.dictionary_version !== input.dictionaryVersion) {
        throw new LegacyImportError(
          "legacy_import_checkpoint_identity_mismatch",
          "dictionary_version_changed",
        );
      }

      const sourceTable = `legacy_dictionary:${input.dictionary}`;
      const historicalSourceKey = `${input.dictionaryVersion}\u001f${input.sourceCode}`;
      const payload = {
        dictionary: input.dictionary,
        dictionary_version: input.dictionaryVersion,
        source_code: input.sourceCode,
        source_key_normalized: normalizedSourceKey,
        label: input.label,
        target_id: input.targetId,
        inactive: input.inactive,
      } satisfies Prisma.InputJsonObject;
      const existing = await tx.historicalRecord.findUnique({
        where: {
          tenant_id_source_table_source_key: {
            tenant_id: tenantId,
            source_table: sourceTable,
            source_key: historicalSourceKey,
          },
        },
      });
      if (existing && !isDeepStrictEqual(existing.payload, payload)) {
        throw new LegacyImportError("invalid_legacy_import_input", "dictionary_version_is_immutable");
      }
      const historical =
        existing ??
        (await tx.historicalRecord.create({
          data: {
            tenant_id: tenantId,
            source_system: "legacy",
            source_table: sourceTable,
            source_key: historicalSourceKey,
            record_class: "historical",
            period_state: "closed",
            payload,
            payload_schema_version: "legacy_dictionary_entry@1",
            import_batch_id: importBatchId,
          },
        }));

      await tx.legacyRecordMap.upsert({
        where: {
          tenant_id_source_system_source_table_source_key_target_model_target_id: {
            tenant_id: tenantId,
            source_system: "legacy",
            source_table: input.dictionary,
            source_key: input.sourceCode,
            target_model: "HistoricalRecord",
            target_id: historical.id,
          },
        },
        create: {
          tenant_id: tenantId,
          source_system: "legacy",
          source_table: input.dictionary,
          source_key: input.sourceCode,
          source_key_normalized: normalizedSourceKey,
          target_model: "HistoricalRecord",
          target_id: historical.id,
          relation_type: "1:1",
          import_batch_id: importBatchId,
        },
        update: {},
      });
    });
  }

  listRecordMapsBySource(
    tenantId: string,
    sourceSystem: string,
    sourceTable: string,
    sourceKey: string,
  ): Promise<readonly LegacyRecordMap[]> {
    return withTenantRls(this.client, tenantId, (tx) =>
      tx.legacyRecordMap.findMany({
        where: {
          tenant_id: tenantId,
          source_system: sourceSystem,
          source_table: sourceTable,
          source_key: sourceKey,
        },
        orderBy: [{ target_model: "asc" }, { target_id: "asc" }],
      }),
    );
  }

  countOpenBlockingIssues(tenantId: string, batchId: string, sourceSnapshot?: string): Promise<number> {
    const scope = sourceSnapshot === undefined
      ? { import_batch_id: batchId }
      : { import_batch: { is: { tenant_id: tenantId, source_snapshot: sourceSnapshot } } };
    return withTenantRls(this.client, tenantId, (tx) => tx.legacyImportIssue.count({
      where: { tenant_id: tenantId, ...scope, severity: "blocking", state: "open" },
    }));
  }

  countOpenM04BlockingHolds(tenantId: string): Promise<number> {
    return withTenantRls(this.client, tenantId, (tx) => tx.legacyImportIssue.count({
      where: openM04BlockingHoldsWhere(tenantId),
    }));
  }

  readYardArchiveOutcomes: NonNullable<LegacyImportRepository["readYardArchiveOutcomes"]> =
    (tenantId, batchId, sourceSystem, selection) => withTenantRls(this.client, tenantId, async (tx) => {
      const heldByTable = new Map<string, Set<string>>();
      const issues = await tx.legacyImportIssue.findMany({
        where: {
          tenant_id: tenantId, import_batch_id: batchId, state: "open", severity: { not: "info" },
          source_table: { in: selection.map(({ sourceTable }) => sourceTable) },
        },
        select: { source_table: true, source_key_ref: true },
      });
      for (const { source_table, source_key_ref } of issues) {
        const held = heldByTable.get(source_table) ?? new Set<string>();
        held.add(source_key_ref);
        heldByTable.set(source_table, held);
      }
      const outcomes: LegacyImportRowOutcome[] = [];
      for (const { sourceTable, sourceKeys } of selection) {
        const origin = { tenant_id: tenantId, source_system: sourceSystem, source_table: sourceTable };
        const held = heldByTable.get(sourceTable);
        const ownRecords = await tx.historicalRecord.findMany({
          where: { ...origin, import_batch_id: batchId },
          select: { source_key: true },
        });
        const keys = new Set(ownRecords.map(({ source_key }) => source_key));
        // O acervo é único por origem e pode ter sido criado por uma carga anterior.
        const reused = sourceKeys.filter((key) => !keys.has(key));
        for (let start = 0; start < reused.length; start += 5000) {
          const previous = await tx.historicalRecord.findMany({
            where: { ...origin, source_key: { in: reused.slice(start, start + 5000) } },
            select: { source_key: true },
          });
          for (const { source_key } of previous) keys.add(source_key);
        }
        for (const sourceKey of keys) {
          const disposition = held?.has(legacyIssueKeyRef(sourceSystem, sourceTable, sourceKey)) ? "held" : "entered";
          outcomes.push({ sourceTable, sourceKey, disposition });
        }
      }
      return outcomes;
    });

  readBatchIssueSummary(tenantId: string, batchId: string, buyerAuctionExited?: number) {
    return withTenantRls(this.client, tenantId, (tx) =>
      readLegacyBatchIssueSummary(tx, tenantId, batchId, buyerAuctionExited));
  }

  commitTable(
    tenantId: string,
    input: CommitLegacyImportTableInput,
    lease?: LegacyImportLeaseIdentity,
  ): Promise<{ readonly batch: LegacyImportBatch; readonly records: readonly import("@prisma/client").HistoricalRecord[] }> {
    assertIdentity(input);
    assertCounters(input);
    return withTenantRls(this.client, tenantId, async (tx) => {
      await this.guardLoad?.(tx, tenantId, input.batchId);
      if (lease) await lockAndAssertLegacyImportLease(tx, tenantId, lease);
      const batch = await tx.legacyImportBatch.findFirst({
        where: { tenant_id: tenantId, id: input.batchId },
      });
      if (!batch) throw new LegacyImportError("legacy_import_batch_not_found", "batch_not_found");
      assertBatchIdentity(batch, input);

      const records = await this.persistLegacyTableRows(tx, tenantId, batch, input);

      const updated = await tx.legacyImportBatch.update({
        where: { tenant_id_id: { tenant_id: tenantId, id: input.batchId } },
        data: {
          checkpoint: checkpointAfterTable(batch.checkpoint, input.nextTableIndex, input.table, input.m05PresentationDigest),
          rows_read: input.counters.rowsRead,
          rows_written: input.counters.rowsWritten,
          rows_held: input.counters.rowsHeld,
          rows_skipped_structure_only: input.counters.rowsSkippedStructureOnly,
          state: "running",
          started_at: batch.started_at ?? new Date(),
          updated_by: input.actorUserId ?? null,
        },
      });
      return { batch: updated, records };
    });
  }

  private async persistLegacyTableRows(
    tx: Prisma.TransactionClient,
    tenantId: string,
    batch: LegacyImportBatch,
    input: CommitLegacyImportTableInput,
    m03Yards?: ReadonlyMap<string, string>,
  ) {
    const claimedBranches = new Set<string>();
    const ensureBranchClaim = async (branchId: string): Promise<void> => {
      if (claimedBranches.has(branchId)) return;
      await claimLegacyImportBranchForWrite(tx, tenantId, branchId);
      claimedBranches.add(branchId);
    };

    const records = [];
    for (const sourceTable of new Set(input.records.map((record) => record.sourceTable))) {
      if (!m03Yards) await assertNoStaleLegacyArchiveVersion(tx, tenantId, sourceTable);
    }
    for (const record of input.records) {
      if (sanitizeLegacyCardRow(record.payload, record.sourceTable) !== record.payload
        || isLegacyCardRedaction(record.sourceKey) || record.recordMaps.some((map) => isLegacyCardRedaction(map.sourceKey))) {
        throw new Error("legacy_archive_sensitive_payload");
      }
      if (record.branchId) await ensureBranchClaim(record.branchId);
    }

    const createData = (record: LegacyHistoricalRecordInput): Prisma.HistoricalRecordCreateManyInput => ({
      tenant_id: tenantId, source_system: record.sourceSystem, source_table: record.sourceTable, source_key: record.sourceKey,
      record_class: record.recordClass, period_state: record.periodState, branch_id: record.branchId ?? null,
      business_date: record.businessDate, payload: record.payload as Prisma.InputJsonObject,
      payload_schema_version: record.payloadSchemaVersion, integrity_sha256: record.integritySha256,
      import_batch_id: input.batchId, created_by: input.actorUserId ?? null, updated_by: input.actorUserId ?? null,
    });
    const savedM03 = new Map<string, HistoricalRecord>();
    const createdM03 = new Set<string>();
    const maps: Prisma.LegacyRecordMapCreateManyInput[] = [];
    const links: Prisma.HistoricalLinkCreateManyInput[] = [];
    if (m03Yards && input.records.length > 0) {
      const inserted = await tx.historicalRecord.createManyAndReturn({ data: input.records.map(createData), skipDuplicates: true });
      for (const row of inserted) {
        savedM03.set(row.source_key, row);
        createdM03.add(row.id);
      }
      const priorKeys = input.records.filter((record) => !savedM03.has(record.sourceKey)).map(({ sourceKey }) => sourceKey);
      if (priorKeys.length > 0) {
        const existing = await tx.historicalRecord.findMany({
          where: { tenant_id: tenantId, source_table: input.table, source_key: { in: priorKeys } },
        });
        for (const row of existing) savedM03.set(row.source_key, row);
      }
    }
    for (const record of input.records) {
      let saved = m03Yards ? savedM03.get(record.sourceKey) : await tx.historicalRecord.upsert({
        where: {
          tenant_id_source_table_source_key: {
            tenant_id: tenantId,
            source_table: record.sourceTable,
            source_key: record.sourceKey,
          },
        },
        create: createData(record),
        update: {},
      });
      if (!saved) throw new Error("legacy_m03_record_missing");
      if (m03Yards) {
        const yardId = m03Yards.get(record.sourceKey) ?? null;
        if (!createdM03.has(saved.id)) {
          saved = await completeM03Record(tx, tenantId, batch, saved, record, yardId);
        } else if (yardId) {
          links.push({
            tenant_id: tenantId, historical_record_id: saved.id, target_entity_type: "Yard", target_entity_id: yardId,
            relation: "record_yard", match_confidence: "exact", import_batch_id: batch.id,
            created_by: input.actorUserId ?? null, updated_by: input.actorUserId ?? null,
          });
        }
      }
      if (!m03Yards && saved.integrity_sha256 !== record.integritySha256) {
        throw new LegacyImportError(
          "legacy_import_checkpoint_identity_mismatch",
          `source_record_changed:${record.sourceTable}:${record.sourceKey}`,
        );
      }
      records.push(saved);
      for (const map of record.recordMaps) {
        assertNonBlank(map.sourceTable, "source_table_required", true);
        assertNonBlank(map.sourceKey, "source_key_required", false);
        const key = {
          tenant_id: tenantId, source_system: record.sourceSystem, source_table: map.sourceTable, source_key: map.sourceKey,
          target_model: LEGACY_HISTORICAL_RECORD_TARGET_MODEL, target_id: saved.id,
        };
        const create = {
          ...key, source_key_normalized: normalizeLegacySourceKey(map.sourceKey), relation_type: map.relationType,
          import_batch_id: input.batchId, created_by: input.actorUserId ?? null, updated_by: input.actorUserId ?? null,
        };
        if (m03Yards) maps.push(create);
        else await tx.legacyRecordMap.upsert({
          where: { tenant_id_source_system_source_table_source_key_target_model_target_id: key }, create, update: {},
        });
      }
      for (const attachment of record.attachments) {
        // R5: UMA linha por origem (sistema, tabela, chave, coluna, papel), pela porta única; repetir não duplica.
        const attachmentOrigin = await resolveHistoricalAttachmentOrigin(tx, tenantId, {
          historicalRecordId: saved.id,
          sourceSystem: record.sourceSystem,
          sourceTable: record.sourceTable,
          sourceKey: record.sourceKey,
          sourceColumn: attachment.sourceColumn,
          kind: attachment.kind,
        });
        await lockHistoricalAttachmentByOrigin(tx, attachmentOrigin, {
          historicalRecordId: saved.id,
          stage: null,
          position: null,
          status: attachment.status,
          kind: attachment.kind,
          manifestRef: null,
          importBatchId: input.batchId,
          actorUserId: input.actorUserId ?? null,
          contentType: null,
        });
      }
    }

    if (maps.length > 0) await tx.legacyRecordMap.createMany({ data: maps, skipDuplicates: true });
    if (links.length > 0) await tx.historicalLink.createMany({ data: links, skipDuplicates: true });

    for (const issue of input.issues) {
      if (m03Yards) {
        await upsertLegacyImportIssuePreservingReasons(tx, { tenantId, importBatchId: batch.id, issue, actorUserId: input.actorUserId });
        continue;
      }
      await tx.legacyImportIssue.upsert({
        where: {
          tenant_id_import_batch_id_source_table_source_key_ref_issue_code: {
            tenant_id: tenantId,
            import_batch_id: input.batchId,
            source_table: issue.sourceTable,
            source_key_ref: issue.sourceKeyRef,
            issue_code: issue.issueCode,
          },
        },
        create: {
          tenant_id: tenantId,
          import_batch_id: input.batchId,
          source_table: issue.sourceTable,
          source_key_ref: issue.sourceKeyRef,
          issue_code: issue.issueCode,
          severity: issue.severity,
          reason: issue.reason,
          created_by: input.actorUserId ?? null,
          updated_by: input.actorUserId ?? null,
        },
        update: {},
      });
    }

    return records;
  }

  projectM03Archive(
    tenantId: string,
    input: M03ArchiveInput,
    lease?: LegacyImportLeaseIdentity,
  ): Promise<LegacyImportBatch> {
    assertIdentity(input);
    if (input.page.length > 100 || (input.page.length === 0 && !input.complete)) {
      throw new Error("legacy_m03_invalid_page");
    }
    return withTenantRlsBudget(this.client, tenantId, {
      maxWait: 5_000, timeout: 30_000, lockTimeoutMs: 1_000, statementTimeoutMs: 10_000,
    }, async (tx) => {
      await this.guardLoad?.(tx, tenantId, input.importBatchId);
      if (lease) {
        if (lease.batchId !== input.importBatchId) throw new LegacyImportLeaseLostError();
        await lockAndAssertLegacyImportLease(tx, tenantId, lease);
      }
      const batch = await requireLockedLegacyImportBatch(tx, tenantId, input.importBatchId);
      if (batch.dictionary_version !== input.dictionaryVersion) throw new Error("legacy_m03_dictionary_mismatch");
      assertBatchIdentity(batch, input);
      const checkpoint = batch.checkpoint as Record<string, unknown> | null;
      const current = (checkpoint?.m03 ?? null) as M03ArchiveCheckpoint | null;
      if (!isDeepStrictEqual(current, input.expected) || current?.complete || current && current.identity !== input.identity) {
        throw new Error("legacy_m03_cursor_conflict");
      }
      const zero = { read: 0, written: 0, held: 0, structureOnly: 0, work: 0 };
      const totals = { ...(current?.totals ?? zero) };
      const updatedTables: Partial<Record<M03SourceTable, typeof zero>> = {};
      const pageIssues = input.page.flatMap((entry) => entry.issues);
      const actual = input.page.map(({ record }) => record);
      const yardIds = new Map<string, string>();
      const resolvedYards = new Map<string, string | null>();
      let cursor = current?.table && current.lastKey !== null ? m03Cursor(current.table, current.lastKey) : null;
      const first = actual[0];
      for (const row of input.page) {
        const { record } = row;
        if (!isLegacyArchiveSourceTable(record.sourceTable) || !Object.hasOwn(M03_KEY_COLUMNS, record.sourceTable)
          || record.sourceTable !== first?.sourceTable || record.sourceSystem !== input.sourceSystem) {
          throw new Error("legacy_m03_invalid_page");
        }
        const next = m03Cursor(record.sourceTable, record.sourceKey);
        if (cursor !== null && next <= cursor) throw new Error("legacy_m03_cursor_order");
        cursor = next;
        assertM03RecordImage(record);
        let yardId: string | null = null;
        if (row.yardSourceKey && !resolvedYards.has(row.yardSourceKey)) {
          const maps = await tx.legacyRecordMap.findMany({
            where: {
              tenant_id: tenantId, source_system: input.sourceSystem, source_table: "patios",
              source_key: row.yardSourceKey, target_model: "Yard",
            },
            select: { target_id: true },
            take: 2,
          });
          if (maps.length === 1) {
            const yard = await tx.yard.findFirst({
              where: { tenant_id: tenantId, id: maps[0]!.target_id }, select: { id: true },
            });
            yardId = yard?.id ?? null;
          }
          resolvedYards.set(row.yardSourceKey, yardId);
        }
        if (row.yardSourceKey) yardId = resolvedYards.get(row.yardSourceKey) ?? null;
        const orphan = row.expectsYard && !yardId;
        if (orphan) {
          pageIssues.push({
            sourceTable: record.sourceTable,
            sourceKeyRef: legacyIssueKeyRef(input.sourceSystem, record.sourceTable, record.sourceKey),
            issueCode: "ORPHAN_PARENT", severity: "review", reason: "Pátio de origem não resolvido.",
          });
        }
        if (yardId) yardIds.set(record.sourceKey, yardId);
        const table = record.sourceTable as M03SourceTable;
        const tableTotals = updatedTables[table] ??= { ...(current?.byTable?.[table] ?? zero) };
        for (const count of [totals, tableTotals]) {
          count.read++;
          if (orphan || row.destination === "hold") count.held++;
          else if (record.recordClass === "structure_only") count.structureOnly++;
          else count.written++;
          if (!orphan && row.destination === "work") count.work++;
        }
      }
      const last = actual.at(-1);
      const next: M03ArchiveCheckpoint = {
        identity: input.identity,
        table: last?.sourceTable as M03SourceTable | undefined ?? current?.table ?? null,
        lastKey: last?.sourceKey ?? current?.lastKey ?? null,
        totals,
        byTable: { ...current?.byTable, ...updatedTables },
        complete: input.complete,
      };
      const counters = {
        rowsRead: batch.rows_read + BigInt(totals.read - (current?.totals.read ?? 0)),
        rowsWritten: batch.rows_written + BigInt(totals.written - (current?.totals.written ?? 0)),
        rowsHeld: batch.rows_held + BigInt(totals.held - (current?.totals.held ?? 0)),
        rowsSkippedStructureOnly: batch.rows_skipped_structure_only + BigInt(totals.structureOnly - (current?.totals.structureOnly ?? 0)),
      };
      await this.persistLegacyTableRows(tx, tenantId, batch, {
        ...input, batchId: batch.id, table: first?.sourceTable ?? "m03", nextTableIndex: 0,
        records: actual, issues: pageIssues, counters,
      }, yardIds);
      return tx.legacyImportBatch.update({
        where: { tenant_id_id: { tenant_id: tenantId, id: batch.id } },
        data: {
          checkpoint: { ...checkpoint, m03: next } as Prisma.InputJsonValue,
          rows_read: counters.rowsRead,
          rows_written: counters.rowsWritten,
          rows_held: counters.rowsHeld,
          rows_skipped_structure_only: counters.rowsSkippedStructureOnly,
          state: "running",
          started_at: batch.started_at ?? this.clock(),
          updated_by: input.actorUserId ?? null,
        },
      });
    });
  }

  projectM04Archive(
    tenantId: string,
    input: M04ArchiveProjectionInput,
    lease: LegacyImportLeaseIdentity,
  ): Promise<LegacyImportBatch> {
    if (input.financialMoney) throw new Error("legacy_m04_archive_money_mode");
    return this.projectM04Batch(tenantId, input, lease);
  }

  async projectM04Batch(
    tenantId: string,
    input: M04ArchiveProjectionInput,
    lease: LegacyImportLeaseIdentity,
  ): Promise<LegacyImportBatch> {
    if (!this.m04ProveSource) throw new Error("legacy_m04_archive_target_missing");
    if (lease.batchId !== input.importBatchId) throw new LegacyImportLeaseLostError();
    const { units, initial } = input.prepared;
    let batch = await this.findBatch(tenantId, input.importBatchId);
    if (!batch) throw new LegacyImportError("legacy_import_batch_not_found", "batch_not_found");
    let expected = m04CheckpointOf(batch.checkpoint);
    if (!expected || expected.identity !== initial.identity || expected.nextUnitIndex > units.length) {
      throw new Error("legacy_m04_cursor_conflict");
    }
    assertBatchIdentity(batch, input);
    for (let index = expected.nextUnitIndex; index < units.length; index++) {
      const unit = units[index]!;
      const persist = (retainConflict: boolean) => withTenantRlsBudget(this.client, tenantId, {
        maxWait: 5_000, timeout: 30_000, lockTimeoutMs: 1_000, statementTimeoutMs: 10_000,
      }, async (tx) => {
        await this.guardLoad?.(tx, tenantId, input.importBatchId);
        if (unit.some(({ accountParty }) => accountParty && "kind" in accountParty)) {
          await acquireScopedTransactionLock(tx, `legacy_m04_accounts_parties:${tenantId}`, "exclusive");
        }
        await lockAndAssertLegacyImportLease(tx, tenantId, lease);
        const locked = await requireLockedLegacyImportBatch(tx, tenantId, lease.batchId);
        assertBatchIdentity(locked, input);
        const current = m04CheckpointOf(locked.checkpoint);
        if (!current || !isDeepStrictEqual(current, expected)) throw new Error("legacy_m04_cursor_conflict");
        if (unit.some(({ money }) => money)) {
          const lockOrder = unit.map(({ origin }) => [origin.table, origin.sourceKey] as const).sort(compareM04Origin);
          for (const member of lockOrder) {
            await acquireScopedTransactionLock(tx, JSON.stringify(["m04:origin", tenantId, input.sourceSystem, member]), "exclusive");
          }
        }
        if (retainConflict) {
          await this.persistM04ArchiveUnit(tx, tenantId, unit.map((entry) => ({
            ...entry, money: { kind: "hold", motive: "destino_previo_sem_claim" },
          })), input);
          return tx.legacyImportBatch.update({
            where: { tenant_id_id: { tenant_id: tenantId, id: locked.id } },
            data: { state: "paused", updated_by: input.actorUserId ?? null },
          });
        }
        const { outcome, held: holdUnit, reusedHold } = await this.persistM04ArchiveUnit(tx, tenantId, unit, input);
        const next = {
          ...current, nextUnitIndex: index + 1, [outcome]: current[outcome] + 1,
          heldExisting: (current.heldExisting ?? 0) + (reusedHold ? unit.length : 0),
        };
        const held = holdUnit ? BigInt(unit.length) : 0n;
        return tx.legacyImportBatch.update({
          where: { tenant_id_id: { tenant_id: tenantId, id: locked.id } },
          data: {
            checkpoint: { m04: next },
            rows_read: locked.rows_read + BigInt(unit.length),
            rows_written: locked.rows_written + BigInt(unit.length) - held,
            rows_held: locked.rows_held + held,
            state: "running",
            started_at: locked.started_at ?? this.clock(),
            updated_by: input.actorUserId ?? null,
          },
        });
      });
      try {
        // Com dinheiro, a unidade segue a rede das demais portas do razão: só repete o que o banco desfez inteiro.
        batch = await (input.financialMoney ? runLedgerWrite(() => persist(false)) : persist(false));
      } catch (error) {
        if (!(error instanceof M04OriginClaimConflict) || input.retainMoneyConflict !== true) throw error;
        return await persist(true);
      }
      expected = m04CheckpointOf(batch.checkpoint);
    }
    return batch;
  }

  private async persistM04ArchiveUnit(
    tx: Prisma.TransactionClient,
    tenantId: string,
    unit: readonly M04ArchiveEntry[],
    input: M04ArchiveProjectionInput,
  ): Promise<{ outcome: "applied" | "replayed" | "retained" | "divergent"; held: boolean; reusedHold: boolean }> {
    const candidates: {
      entry: M04ArchiveEntry; saved: M04StoredRevision | null; sourceKey: string; proofRef: string; yardId: string | null;
    }[] = [];
    const actor = input.actorUserId ?? null;
    let divergent = false;
    for (const entry of unit) {
      const { record, origin, yardSourceKey } = entry;
      const yardId = yardSourceKey ? await this.resolveM04ArchiveYard(tx, tenantId, input.sourceSystem, yardSourceKey) : null;
      const proofRef = m04ProofRef(entry, unit, yardId);
      const originFilter = {
        tenant_id: tenantId, source_system: input.sourceSystem, source_table: record.sourceTable,
        source_key: origin.sourceKey, target_model: LEGACY_HISTORICAL_RECORD_TARGET_MODEL,
      };
      const findRevision = (sourceKey: string) => tx.historicalRecord.findUnique({
        where: { tenant_id_source_table_source_key: {
          tenant_id: tenantId, source_table: record.sourceTable, source_key: sourceKey,
        } },
        include: { links: { select: {
          target_entity_type: true, target_entity_id: true, relation: true, match_confidence: true,
        } } },
      });
      let sourceKey = record.sourceKey;
      let saved = await findRevision(sourceKey);
      const hasMap = async (target_id: string) => {
        const map = await tx.legacyRecordMap.findUnique({
          where: { tenant_id_source_system_source_table_source_key_target_model_target_id: {
            ...originFilter, target_id,
          } },
        });
        return map?.relation_type === "1:N";
      };
      let mapped = saved && await hasMap(saved.id);
      // Cada prova mapeada pode ter recebido novos vínculos. Siga a cadeia até a prova exata
      // ou a primeira chave livre, preservando as revisões e os recortes das esperas anteriores.
      while (saved && mapped && !sameM04Identity(saved, record, sourceKey, proofRef, yardId)) {
        sourceKey = "m04rev:" + createHash("sha256").update(JSON.stringify([
          sourceKey, record.integritySha256, canonicalJson(record.payload), proofRef, yardId,
        ])).digest("hex");
        saved = await findRevision(sourceKey);
        mapped = saved && await hasMap(saved.id);
        divergent ||= !saved;
      }
      if (!saved && !divergent) {
        const prior = await tx.legacyRecordMap.findMany({ where: originFilter, select: { target_id: true }, take: 1 });
        divergent = prior.length > 0;
      }
      if ((entry.classification || entry.accountParty) && !saved && divergent) throw new Error("legacy_m04_source_conflict");
      if (saved && !mapped) {
        for (const member of unit) {
          const ref = legacyIssueKeyRef(input.sourceSystem, member.record.sourceTable, `m04conflict:${member.origin.sourceKey}`);
          for (const issue of m04HoldDraft(member.origin.table, ref, ["chave_reservada"])) {
            await upsertLegacyImportIssuePreservingReasons(tx, {
              tenantId, importBatchId: input.importBatchId,
              issue: { ...issue, sourceTable: member.record.sourceTable }, actorUserId: actor,
            });
          }
        }
        return { outcome: "retained", held: true, reusedHold: false };
      }
      candidates.push({ entry, saved, sourceKey, proofRef, yardId });
    }

    let held = false;
    let allHoldsReused = true;
    let catalogDecided = false;
    let moneyApplied = false;
    const moneyPair = unit.some(({ money }) => money && "confirmedPair" in money && money.confirmedPair);
    const unresolvedPairYard = moneyPair && candidates.some(({ entry, yardId }) => entry.yardSourceKey && !yardId);
    for (const { entry, saved, sourceKey, proofRef, yardId } of candidates) {
      const { record, origin, yardSourceKey } = entry;
      if (!saved) {
        const created = await tx.historicalRecord.create({
          data: {
            tenant_id: tenantId, source_system: input.sourceSystem, source_table: record.sourceTable, source_key: sourceKey,
            record_class: record.recordClass, period_state: record.periodState, payload: record.payload as Prisma.InputJsonObject,
            content_ref: proofRef,
            payload_schema_version: record.payloadSchemaVersion, integrity_sha256: record.integritySha256,
            import_batch_id: input.importBatchId, created_by: actor, updated_by: actor,
          },
        });
        await tx.legacyRecordMap.create({
          data: {
            tenant_id: tenantId, source_system: input.sourceSystem, source_table: record.sourceTable,
            source_key: origin.sourceKey, source_key_normalized: normalizeLegacySourceKey(origin.sourceKey),
            target_model: LEGACY_HISTORICAL_RECORD_TARGET_MODEL, target_id: created.id, relation_type: "1:N",
            import_batch_id: input.importBatchId, created_by: actor, updated_by: actor,
          },
        });
        if (yardId) {
          await tx.historicalLink.create({
            data: {
              tenant_id: tenantId, historical_record_id: created.id, ...m04YardLink(yardId),
              import_batch_id: input.importBatchId,
              created_by: actor, updated_by: actor,
            },
          });
        }
      }
      const issues = [...entry.issues];
      if (entry.money && !unresolvedPairYard && (issues.length === 0 || entry.money.kind !== "ready")) {
        const money = await commitM04MoneyRow(tx, tenantId, input, entry, sourceKey, unit, yardId ?? undefined);
        if (money.kind === "hold") issues.push(...m04HoldDraft(origin.table,
          legacyIssueKeyRef(input.sourceSystem, origin.table, origin.sourceKey), [money.motive]));
        moneyApplied ||= money.kind === "applied";
      }
      if (yardSourceKey && !yardId && !issues.some((issue) => issue.issueCode === "ORPHAN_PARENT")) {
        const ref = legacyIssueKeyRef(input.sourceSystem, origin.table, origin.sourceKey);
        issues.push(...m04HoldDraft(origin.table, ref, ["par_incompleto"]));
      }
      if (!moneyPair && !entry.money && sourceKey !== record.sourceKey && !issues.some((issue) => issue.issueCode === "ORPHAN_PARENT")) {
        const ref = legacyIssueKeyRef(input.sourceSystem, origin.table, origin.sourceKey);
        issues.push(...m04HoldDraft(origin.table, ref, ["par_recombinado"]));
      }
      const classification = entry.classification && !("archiveOnly" in entry.classification) ? entry.classification : undefined;
      if ((entry.institution || classification || entry.accountParty) && issues.length === 0) {
        const result = entry.accountParty
          ? await commitM04AccountParty(tx, tenantId, input, origin, entry.accountParty,
            (yard) => this.resolveM04ArchiveYard(tx, tenantId, input.sourceSystem, yard))
          : classification
            ? await commitM04CatalogRow(tx, tenantId, input, origin, classification)
            : await this.persistM04Institution(tx, tenantId, input, origin.sourceKey, entry.institution!);
        catalogDecided ||= result !== "reused";
        if (result === "par_incompleto" || result === "conflito_de_cadastro") {
          const ref = legacyIssueKeyRef(input.sourceSystem, origin.table, origin.sourceKey);
          issues.push(...m04HoldDraft(origin.table, ref, [result]));
        }
      }
      for (const draft of issues) {
        // A F13 resolve a espera pela revisão privada e pelo vínculo exato já gravado.
        const issue = {
          ...draft,
          sourceTable: record.sourceTable,
          sourceKeyRef: legacyIssueKeyRef(input.sourceSystem, record.sourceTable, sourceKey),
        };
        const open = await tx.legacyImportIssue.findFirst({
          where: {
            tenant_id: tenantId, source_table: issue.sourceTable, source_key_ref: issue.sourceKeyRef,
            issue_code: issue.issueCode, state: "open", reason: { startsWith: M04_HOLD_REASON_PREFIX },
          },
          select: { id: true, import_batch_id: true, severity: true },
          orderBy: { created_at: "asc" },
        });
        await upsertLegacyImportIssuePreservingReasons(tx, {
          tenantId, importBatchId: open?.import_batch_id ?? input.importBatchId, issue, actorUserId: actor,
        });
        if (open && issue.severity === "blocking" && open.severity !== "blocking") {
          await tx.legacyImportIssue.updateMany({
            where: { tenant_id: tenantId, id: open.id, state: "open" },
            data: { severity: "blocking", updated_by: actor ?? null },
          });
        }
        held = true;
        allHoldsReused &&= open !== null;
      }
    }
    const reuse = { held, reusedHold: held && allHoldsReused };
    if (held && unit.some(({ money }) => money)) return { outcome: "retained", ...reuse };
    if (moneyApplied) return { outcome: "applied", ...reuse };
    if (divergent) return { outcome: "divergent", ...reuse };
    if (catalogDecided) return { outcome: held ? "retained" : "applied", ...reuse };
    if (candidates.every(({ saved }) => saved)) return { outcome: "replayed", ...reuse };
    return { outcome: held ? "retained" : "applied", ...reuse };
  }

  private async readM04BatchArchiveEvidence(
    tx: Prisma.TransactionClient, tenantId: string, input: M04ArchiveProjectionInput,
  ): Promise<M04StoredBatchEvidence[]> {
    const evidence: M04StoredBatchEvidence[] = [];
    const entries = input.prepared.units.flatMap((unit) => unit.map((entry) => ({ entry, unit })));
    for (let start = 0; start < entries.length; start += 200) {
      const chunk = entries.slice(start, start + 200);
      const maps = await tx.legacyRecordMap.findMany({
        where: {
          tenant_id: tenantId, source_system: input.sourceSystem, target_model: LEGACY_HISTORICAL_RECORD_TARGET_MODEL,
          relation_type: "1:N",
          OR: chunk.map(({ entry }) => ({ source_table: entry.record.sourceTable, source_key: entry.origin.sourceKey })),
        },
        select: { source_table: true, source_key: true, target_id: true },
      });
      const revisions = await tx.historicalRecord.findMany({
        where: { tenant_id: tenantId, source_system: input.sourceSystem, id: { in: maps.map(({ target_id }) => target_id) } },
        include: { links: { select: {
          target_entity_type: true, target_entity_id: true, relation: true, match_confidence: true,
        } } },
      });
      const byId = new Map(revisions.map((row) => [row.id, row]));
      const byOrigin = new Map<string, M04StoredRevision[]>();
      for (const map of maps) {
        const saved = byId.get(map.target_id);
        if (!saved) continue;
        const key = JSON.stringify([map.source_table, map.source_key]);
        const rows = byOrigin.get(key) ?? [];
        rows.push(saved);
        byOrigin.set(key, rows);
      }
      const selected = [];
      for (const { entry, unit } of chunk) {
        const { origin, record, yardSourceKey } = entry;
        const yardId = yardSourceKey ? await this.resolveM04ArchiveYard(tx, tenantId, input.sourceSystem, yardSourceKey) : null;
        const proofRef = m04ProofRef(entry, unit, yardId);
        const applicable = byOrigin.get(JSON.stringify([record.sourceTable, origin.sourceKey])) ?? [];
        const exact = applicable.filter((saved) => sameM04Identity(saved, record, saved.source_key, proofRef, yardId));
        const revision = exact.length === 1 ? exact[0] : undefined;
        const issueKey = revision?.source_key ?? `m04conflict:${origin.sourceKey}`;
        const ref = legacyIssueKeyRef(input.sourceSystem, record.sourceTable, issueKey);
        selected.push({ origin, revision, sourceTable: record.sourceTable, ref });
      }
      const issues = await tx.legacyImportIssue.findMany({
        where: {
          tenant_id: tenantId, reason: { startsWith: M04_HOLD_REASON_PREFIX },
          OR: selected.map(({ sourceTable, ref }) => ({ source_table: sourceTable, source_key_ref: ref })),
          AND: { OR: [{ import_batch_id: input.importBatchId }, { state: "open" }] },
        },
        select: { source_table: true, source_key_ref: true, reason: true, state: true },
      });
      const reasonsByOrigin = new Map<string, string[]>();
      const openReasonsByOrigin = new Map<string, string[]>();
      for (const issue of issues) {
        const key = JSON.stringify([issue.source_table, issue.source_key_ref]);
        const reasons = reasonsByOrigin.get(key) ?? [];
        reasons.push(...m04RetentionReasons(issue.reason));
        reasonsByOrigin.set(key, reasons);
        if (issue.state === "open") {
          const open = openReasonsByOrigin.get(key) ?? [];
          open.push(...m04RetentionReasons(issue.reason));
          openReasonsByOrigin.set(key, open);
        }
      }
      for (const { origin, revision, sourceTable, ref } of selected) {
        const payload = revision?.payload;
        evidence.push({
          table: origin.table, sourceKey: origin.sourceKey,
          ...(payload && typeof payload === "object" && !Array.isArray(payload) ? {
            payload: payload as Record<string, string | null>,
          } : {}),
          retentionReasons: reasonsByOrigin.get(JSON.stringify([sourceTable, ref])) ?? [],
          openRetentionReasons: openReasonsByOrigin.get(JSON.stringify([sourceTable, ref])) ?? [],
        });
      }
    }
    return evidence;
  }

  private async readM04BatchLedgerEvidence(
    tx: Prisma.TransactionClient, tenantId: string, input: M04ArchiveProjectionInput,
  ) {
    const source: M04ReconciliationMoneyEffect[] = [];
    const target: M04ReconciliationMoneyEffect[] = [];
    const fields: M04StoredLedgerFields[] = [];
    const originOf = ({ table, sourceKey }: M04ArchiveEntry["origin"]) =>
      legacyM04RowOrigin(table, sourceKey, input.sourceSystem);
    const whereTenant = { tenant_id: tenantId };
    for (const unit of input.prepared.units) {
      const entry = unit.find(({ money }) => money?.kind === "ready");
      if (!entry || entry.money?.kind !== "ready") continue;
      const { money } = entry;
      const pair = money.confirmedPair;
      const origin = pair ? legacyM04PairOrigin(originOf(pair[0]), originOf(pair[1])) : originOf(entry.origin);
      const { projection } = money;
      const accounts = await tx.legacyRecordMap.findMany({
        where: {
          ...whereTenant, source_system: input.sourceSystem, source_table: "bancos", source_key: projection.accountSourceKey,
          target_model: "FinancialAccount", relation_type: "1:1",
        },
        select: { target_id: true }, take: 2,
      });
      const account = accounts.length === 1 ? await tx.financialAccount.findFirst({
        where: { ...whereTenant, id: accounts[0]!.target_id }, select: { id: true, currency: true },
      }) : null;
      const yard = pair && entry.yardSourceKey ? await this.resolveM04ArchiveYard(tx, tenantId, input.sourceSystem, entry.yardSourceKey) : null;
      const branch = yard ? await tx.yard.findFirst({ where: { ...whereTenant, id: yard }, select: { branch_id: true } }) : null;
      const settlement = money.settlement;
      if (account) {
        const expected = {
          origin, account: account.id, currency: account.currency, status: m04MoneyStatus(money),
          direction: projection.direction, yard: yard ?? undefined, branch: branch?.branch_id ?? undefined,
        } as const;
        source.push({ ...expected, effect: "obligation", month: projection.issueDate.slice(0, 7), cents: projection.cents.toString() });
        if (settlement) source.push({
          ...expected, effect: "settlement", month: settlement.paidOn.slice(0, 7), cents: settlement.cents.toString(),
        });
      }
      const action = legacyM04OriginActionId(origin, "obligation");
      const launch = await tx.financialTitleLaunch.findUnique({
        where: { tenant_id_created_by_client_action_id: {
          tenant_id: tenantId, created_by: LEGACY_M04_PAIR_CLAIM_ACTOR_ID, client_action_id: action,
        } },
        select: {
          titles: {
            where: { ...whereTenant, deleted_at: null },
            select: {
              id: true, account_id: true, currency: true, status: true, competencia: true, amount: true,
              issue_date: true, due_date: true,
              direction: true, yard_id: true, yard: { select: { branch_id: true } }, work_order_id: true,
              financial_entries: {
                where: { ...whereTenant, deleted_at: null },
                select: {
                  id: true, account_id: true, currency: true, competencia: true, amount: true, yard_id: true, direction: true,
                  yard: { select: { branch_id: true } }, reversal_of: true, client_action_id: true,
                  occurred_at: true,
                },
              },
            },
          },
        },
      });
      const titles = launch?.titles ?? [];
      const paymentIds = titles.flatMap(({ financial_entries }) => financial_entries.map(({ id }) => id));
      // O estorno grava a contrapartida sem título e mantém o original no razão.
      // Cada par ativo tem efeito líquido zero, e a contrapartida não pode ser estornada.
      const reversals = paymentIds.length === 0 ? [] : await tx.financialEntry.findMany({
        where: { ...whereTenant, deleted_at: null, reversal_of: { in: paymentIds } },
        select: { reversal_of: true },
      });
      const reversedPayments = new Set(reversals.map(({ reversal_of }) => reversal_of));
      const settlementAction = legacyM04OriginActionId(origin, "settlement");
      for (const title of titles) {
        if (!FINANCIAL_TITLE_STATUSES.some((status) => status === title.status)) continue;
        for (const payment of title.financial_entries) {
          if (reversedPayments.has(payment.id)) continue;
          const proven = !payment.reversal_of && payment.client_action_id === settlementAction;
          target.push({
            origin, effect: "settlement", account: payment.account_id, status: title.status as FinancialTitleStatus,
            currency: payment.currency, month: payment.competencia,
            cents: m04ReportDecimalToCents(payment.amount.toFixed(2)).toString(),
            direction: proven ? (payment.direction === "in" ? "receivable" : "payable") : "unconfirmed",
            yard: payment.yard_id ?? undefined, branch: payment.yard?.branch_id ?? undefined,
          });
        }
      }
      const title = titles.length === 1 ? titles[0] : undefined;
      if (!title?.account_id || !FINANCIAL_TITLE_STATUSES.some((status) => status === title.status)) continue;
      const status = title.status as FinancialTitleStatus;
      const amountCents = m04ReportDecimalToCents(title.amount.toFixed(2)).toString();
      const payments = title.financial_entries.filter(({ id }) => !reversedPayments.has(id));
      const [payment] = payments;
      const proven = payment && payments.length === 1 && !payment.reversal_of && payment.client_action_id === settlementAction;
      if (!pair && entry.origin.table === "contas") {
        fields.push({
          sourceKey: entry.origin.sourceKey,
          title: {
            amountCents, issuedOn: title.issue_date.toISOString().slice(0, 10),
            dueOn: title.due_date.toISOString().slice(0, 10),
          },
          ...(proven ? { settlement: {
            amountCents: m04ReportDecimalToCents(payment.amount.toFixed(2)).toString(),
            paidOn: payment.occurred_at.toISOString().slice(0, 10),
          } } : !payment ? { settlement: null } : {}),
        });
      }
      target.push({
        origin, effect: "obligation", account: title.account_id, status, currency: title.currency,
        month: title.competencia, cents: amountCents,
        direction: title.direction, yard: title.yard_id ?? undefined, branch: title.yard?.branch_id ?? undefined,
        process: title.work_order_id ?? undefined,
      });
    }
    return { source, target, fields };
  }

  private async persistM04Institution(
    tx: Prisma.TransactionClient,
    tenantId: string,
    input: M04ArchiveProjectionInput,
    sourceKey: string,
    decision: M04InstitutionDecision,
  ): Promise<"created" | "reused" | "par_incompleto" | "conflito_de_cadastro"> {
    if ("motive" in decision && decision.unprovenKey) return decision.motive;
    const origin = {
      tenant_id: tenantId, source_system: input.sourceSystem, source_table: "financeiras",
      source_key: sourceKey, target_model: "FinancialInstitution",
    };
    const maps = await tx.legacyRecordMap.findMany({
      where: origin, select: { target_id: true, relation_type: true }, take: 2,
    });
    if (maps.length > 0) {
      const [map] = maps;
      if (maps.length !== 1 || map?.relation_type !== "1:1") return "conflito_de_cadastro";
      const mapped = await tx.financialInstitution.findFirst({
        where: { tenant_id: tenantId, id: map.target_id }, select: { id: true },
      });
      return mapped ? "reused" : "conflito_de_cadastro";
    }
    if ("motive" in decision) return decision.motive;

    const existing = await tx.financialInstitution.findFirst({
      where: { OR: [{ tenant_id: tenantId }, { tenant_id: null }], name: { equals: decision.name, mode: "insensitive" } },
      select: { id: true },
    });
    if (existing) return "conflito_de_cadastro";

    const created = await new PrismaFinancialInstitutionRepository(tx).create({
      tenantId, name: decision.name, createdBy: input.actorUserId ?? undefined,
    });
    await tx.legacyRecordMap.create({
      data: {
        ...origin, source_key_normalized: normalizeLegacySourceKey(sourceKey), target_id: created.id,
        relation_type: "1:1", import_batch_id: input.importBatchId,
        created_by: input.actorUserId ?? null, updated_by: input.actorUserId ?? null,
      },
    });
    return "created";
  }

  private async resolveM04ArchiveYard(
    tx: Prisma.TransactionClient, tenantId: string, sourceSystem: string, sourceKey: string,
  ): Promise<string | null> {
    const maps = await tx.legacyRecordMap.findMany({
      where: { tenant_id: tenantId, source_system: sourceSystem, source_table: "patios", source_key: sourceKey, target_model: "Yard" },
      select: { target_id: true },
      take: 2,
    });
    if (maps.length !== 1) return null;
    const yard = await tx.yard.findFirst({ where: { tenant_id: tenantId, id: maps[0]!.target_id }, select: { id: true } });
    return yard?.id ?? null;
  }

  listTenantBranches(
    tenantId: string,
    branchIds: readonly string[],
  ): Promise<readonly { readonly id: string; readonly kind: string; readonly status: string }[]> {
    if (branchIds.length === 0) return Promise.resolve([]);
    return withTenantRls(this.client, tenantId, (tx) =>
      tx.branch.findMany({
        where: { tenant_id: tenantId, id: { in: [...branchIds] } },
        select: { id: true, kind: true, status: true },
      }),
    );
  }

  projectM03Work(tenantId: string, input: M03WorkInput, lease?: LegacyImportLeaseIdentity): Promise<LegacyImportBatch> {
    assertIdentity(input);
    const { row } = input;
    const table = input.phase === "tariff" ? "itens_planilha_setor" : "itens_planilha";
    if (row.record.sourceTable !== table || row.record.sourceSystem !== input.sourceSystem
      || row.record.sourceKey !== encodeURIComponent(row.sourceKey)) {
      throw new Error("legacy_m03_work_invalid_origin");
    }
    assertM03RecordImage(row.record);
    return withTenantRlsBudget(this.client, tenantId, {
      maxWait: 5_000, timeout: 30_000, lockTimeoutMs: 1_000, statementTimeoutMs: 10_000,
    }, async (tx) => {
      await this.guardLoad?.(tx, tenantId, input.importBatchId);
      if (!lease || lease.batchId !== input.importBatchId) throw new LegacyImportLeaseLostError();
      await lockAndAssertLegacyImportLease(tx, tenantId, lease);
      const batch = await requireLockedLegacyImportBatch(tx, tenantId, input.importBatchId);
      assertBatchIdentity(batch, input);
      if (batch.dictionary_version !== input.dictionaryVersion) throw new Error("legacy_m03_dictionary_mismatch");
      const checkpoint = batch.checkpoint as Record<string, unknown> | null;
      const archive = (checkpoint?.m03 ?? null) as M03ArchiveCheckpoint | null;
      if (!archive?.complete || archive.identity !== input.archiveIdentity) throw new Error("legacy_m03_work_archive_required");
      const current = (checkpoint?.m03Work ?? null) as M03WorkCheckpoint | null;
      const phase = input.phase === "tariff" ? current?.tariff : current;
      if (!isDeepStrictEqual(current, input.expected) || phase?.complete
        || phase && (phase.identity !== input.identity || m03Cursor(table, phase.lastKey) >= m03Cursor(table, row.record.sourceKey))
        || input.phase === "tariff" && current && (!current.complete || current.identity !== input.catalogIdentity)) {
        throw new Error("legacy_m03_work_cursor_conflict");
      }

      const archived = await tx.historicalRecord.findFirstOrThrow({
        where: { tenant_id: tenantId, source_system: input.sourceSystem, source_table: table, source_key: row.record.sourceKey },
      });
      // A mesma linha histórica serializa projeções da origem feitas por lotes distintos.
      await completeM03Record(tx, tenantId, batch, archived, row.record);

      let outcome: "created" | "reused" | "held";
      if (input.phase === "tariff") {
        outcome = await this.createM03TariffTarget(tx, tenantId, input);
      } else {
        const origin = {
          tenant_id: tenantId, source_system: input.sourceSystem, source_table: table,
          source_key: row.sourceKey, target_model: "ServiceCatalog",
        };
        const mapped = await tx.legacyRecordMap.findFirst({ where: origin, select: { id: true } });
        outcome = mapped ? "reused" : await this.createM03CatalogTarget(tx, tenantId, input, origin);
      }
      const next = {
        identity: input.identity, lastKey: row.record.sourceKey,
        created: phase?.created ?? 0, reused: phase?.reused ?? 0, held: phase?.held ?? 0,
        complete: input.complete,
      };
      const totals = { ...next, [outcome]: next[outcome] + 1 };
      const work: M03WorkCheckpoint = input.phase === "tariff" ? {
        ...(current ?? { identity: input.catalogIdentity, lastKey: "", created: 0, reused: 0, held: 0, complete: true }),
        tariff: totals,
      } : totals;
      return tx.legacyImportBatch.update({
        where: { tenant_id_id: { tenant_id: tenantId, id: batch.id } },
        data: {
          checkpoint: { ...checkpoint, m03Work: work } as Prisma.InputJsonValue,
          updated_by: input.actorUserId ?? null,
        },
      });
    });
  }

  private async createM03CatalogTarget(
    tx: Prisma.TransactionClient,
    tenantId: string,
    input: Exclude<M03WorkInput, { readonly phase: "tariff" }>,
    origin: Pick<Prisma.LegacyRecordMapCreateManyInput, "tenant_id" | "source_system" | "source_table" | "source_key" | "target_model">,
  ): Promise<"created" | "held"> {
    const { row } = input;
    const holdDuplicate = async () => {
      await upsertLegacyImportIssuePreservingReasons(tx, {
        tenantId, importBatchId: input.importBatchId, actorUserId: input.actorUserId,
        issue: {
          sourceTable: origin.source_table, sourceKeyRef: legacyIssueKeyRef(input.sourceSystem, origin.source_table, row.sourceKey),
          issueCode: "UNKNOWN_CODE", severity: "review", reason: "Nome de serviço repetido. A origem requer conferência.",
        },
      });
      return "held" as const;
    };
    let catalog;
    try {
      const fields = parseServiceCatalogCreation({ ...row.criteria, name: row.name });
      if (fields.basePrice !== undefined && fields.basePrice > 9_999_999_999.99) {
        throw new ServiceCatalogError(422, "SERVICE_CATALOG_INVALID", "service_incomplete", "Campo inválido: base_price.");
      }
      catalog = {
        ...fields,
        tenantId,
        freeAllowance: m03CatalogTerm(row.record.payload, "it_franquia"),
        quantityCap: m03CatalogTerm(row.record.payload, "it_cobranca_max"),
        createdBy: input.actorUserId ?? undefined,
        updatedBy: input.actorUserId ?? undefined,
      };
    } catch (error) {
      if (!(error instanceof ServiceCatalogError)) throw error;
      await holdMissingCriteria(tx, tenantId, { ...input, preserveReasons: true })(origin.source_table, row.sourceKey, error.message);
      return "held";
    }
    if (row.duplicateName) return holdDuplicate();
    const service = await createImportedCatalogService(tx, catalog);
    if (!service) return holdDuplicate();

    await tx.legacyRecordMap.create({
      data: {
        ...origin, source_key_normalized: normalizeLegacySourceKey(row.sourceKey), target_id: service.id,
        relation_type: "1:1", import_batch_id: input.importBatchId,
        created_by: input.actorUserId ?? null, updated_by: input.actorUserId ?? null,
      },
    });
    return "created";
  }

  private async createM03TariffTarget(
    tx: Prisma.TransactionClient,
    tenantId: string,
    input: Extract<M03WorkInput, { readonly phase: "tariff" }>,
  ): Promise<"created" | "reused" | "held"> {
    const { row, sourceSystem } = input;
    const origin = { tenant_id: tenantId, source_system: sourceSystem, source_table: "itens_planilha_setor" };
    const hold = async (field: string) => {
      const reason = `Campo ausente ou incompatível: ${field}.`;
      const priorHold = await tx.legacyImportIssue.findFirst({
        where: {
          tenant_id: tenantId, source_table: origin.source_table,
          source_key_ref: legacyIssueKeyRef(sourceSystem, origin.source_table, row.sourceKey),
          issue_code: "hold_missing_criteria", state: "open", reason,
          import_batch: { source_snapshot: input.sourceSnapshot },
        },
        select: { id: true },
      });
      if (!priorHold) {
        await holdMissingCriteria(tx, tenantId, { ...input, preserveReasons: true })(origin.source_table, row.sourceKey, reason);
      }
      return "held" as const;
    };
    if ("field" in row.price) return hold(row.price.field);
    if (!row.branchId || row.record.branchId !== row.branchId) return hold("branchId");

    const yardKeys = row.yards.flatMap(({ sourceKey }) => sourceKey ? [sourceKey] : []);
    const yardMaps = await tx.legacyRecordMap.findMany({
      where: { ...origin, source_table: "patios", target_model: "Yard", source_key: { in: yardKeys }, relation_type: "1:1" },
      select: { source_key: true, target_id: true },
    });
    const yards = await tx.yard.findMany({
      where: {
        tenant_id: tenantId, active: true,
        OR: [{ branch_id: row.branchId }, { id: { in: yardMaps.map((map) => map.target_id) } }],
      },
      select: { id: true, branch_id: true },
    });
    const branchOfYard = new Map(yards.map(({ id, branch_id }) => [id, branch_id]));
    const branchBySource = new Map<string, string>();
    const seenKeys = new Set<string>();
    const seenBranchYards = new Set<string>();
    for (const { source_key, target_id } of yardMaps) {
      const branch = branchOfYard.get(target_id);
      if (seenKeys.has(source_key)) {
        if (branch === row.branchId || branchBySource.get(source_key) === row.branchId) return hold("branchId");
        branchBySource.delete(source_key);
        continue;
      }
      seenKeys.add(source_key);
      if (branch) branchBySource.set(source_key, branch);
      if (branch === row.branchId) {
        if (seenBranchYards.has(target_id)) return hold("branchId");
        seenBranchYards.add(target_id);
      }
    }
    if (yards.some(({ id, branch_id }) => branch_id === row.branchId && !seenBranchYards.has(id))) return hold("branchId");
    const resolved = resolveM03Tariff(row, branchBySource);
    if ("field" in resolved) return hold(resolved.field);
    const branch = await tx.branch.findFirst({
      where: { tenant_id: tenantId, id: resolved.branchId, status: "active" }, select: { code: true },
    });
    if (!branch || branch.code.startsWith("SET-")) return hold("branchId");

    const serviceMaps = await tx.legacyRecordMap.findMany({
      where: { ...origin, source_table: "itens_planilha", source_key: resolved.itemKey, target_model: "ServiceCatalog", relation_type: "1:1" },
      select: { target_id: true }, take: 2,
    });
    if (serviceMaps.length !== 1) return hold("serviceCatalogId");
    const competingServiceOrigin = await tx.legacyRecordMap.findFirst({
      where: {
        ...origin, source_table: "itens_planilha", target_model: "ServiceCatalog",
        target_id: serviceMaps[0]!.target_id, source_key: { not: resolved.itemKey },
      },
      select: { id: true },
    });
    if (competingServiceOrigin) return hold("serviceCatalogId");
    const service = await tx.serviceCatalog.findFirst({
      where: { tenant_id: tenantId, id: serviceMaps[0]!.target_id, is_active: true, status: "active" },
      select: { id: true, free_allowance: true, quantity_cap: true },
    });
    if (!service) return hold("serviceCatalogId");
    if (service.free_allowance === null) return hold("free_allowance");
    if (service.quantity_cap === null) return hold("quantity_cap");

    await acquirePricingLock(tx, tenantId, "exclusive");
    const priceTables = new PrismaPriceTableRepository(tx);
    const tariffs = new PrismaTariffRepository(tx);
    const actor = { tenantId, userId: input.actorUserId ?? undefined };
    const { scope, vehicleCategory, branchId, validFrom, validTo, unitPrice, billingMode } = resolved;
    const bucketHash = createHash("sha256").update(JSON.stringify([sourceSystem, branchId, scope, vehicleCategory, validFrom, validTo])).digest("hex");
    const tableSource = { ...origin, source_key: `bucket:${bucketHash}`, target_model: "PriceTable" };
    const tableName = `Importação M03 · ${bucketHash}`;
    const expectedTable = parsePriceTableCreation(actor, {
      name: tableName, scope, vehicleCategory, validFrom, validTo, currency: "BRL",
    }, branchId, { requireCreationCriteria: true });
    const tableMaps = await tx.legacyRecordMap.findMany({ where: tableSource, select: { target_id: true }, take: 2 });
    const tariffOrigin = { ...origin, source_key: JSON.stringify([row.company, row.sourceKey]), target_model: "Tariff" };
    const tariffMaps = await tx.legacyRecordMap.findMany({ where: tariffOrigin, select: { target_id: true }, take: 2 });
    let table = tableMaps.length === 1 ? await priceTables.findById(tenantId, tableMaps[0]!.target_id) : undefined;
    if (tableMaps.length && (!table || !table.isActive || (table.status !== "draft" && tariffMaps.length !== 1) || table.branchId !== branchId
      || table.scope !== scope || table.vehicleCategory !== vehicleCategory || table.currency !== "BRL"
      || table.validFrom?.toISOString() !== validFrom || (table.validTo?.toISOString() ?? null) !== validTo)) return hold("priceTableId");

    const incompatibleDraft = tariffMaps.length ? null : await tx.tariff.findFirst({
      where: {
        tenant_id: tenantId, service_catalog_id: service.id, origin: "legacy_m03_itens_planilha_setor",
        ...(table ? { price_table_id: { not: table.id } } : {}),
        price_table: { status: "draft", branch_id: branchId, scope, vehicle_category: vehicleCategory },
        AND: [
          { OR: [{ valid_to: null }, { valid_to: { gte: expectedTable.validFrom } }] },
          ...(expectedTable.validTo ? [{ OR: [{ valid_from: null }, { valid_from: { lte: expectedTable.validTo } }] }] : []),
        ],
      },
      select: { id: true },
    });
    if (incompatibleDraft) return hold("validFrom");

    if (!table && tariffMaps.length) return hold("priceTableId");
    if (!table) {
      const nameConflict = await tx.priceTable.findFirst({ where: { tenant_id: tenantId, name: tableName }, select: { id: true } });
      if (nameConflict) return hold("priceTableId");
      table = await priceTables.create(expectedTable);
      await this.mapM03TariffTarget(tx, input, tableSource, table.id);
    }
    const tariffInput = parseTariffCreation(actor, {
      priceTableId: table.id, serviceCatalogId: service.id, currency: "BRL",
      origin: "legacy_m03_itens_planilha_setor", billingMode, unitPrice, validFrom, validTo,
    });
    const existing = await tx.tariff.findMany({
      where: { tenant_id: tenantId, price_table_id: table.id, service_catalog_id: service.id, customer_id: null },
      take: 2,
    });
    if (existing.length || tariffMaps.length) {
      const tariff = existing[0];
      if (existing.length !== 1 || !tariff || !tariff.is_active || tariff.status !== "active" || tariff.applies_to_all_services
        || tariff.origin !== tariffInput.origin || tariff.currency !== "BRL" || tariff.billing_mode !== billingMode
        || !tariff.unit_price.equals(unitPrice) || tariff.valid_from?.toISOString() !== validFrom
        || (tariff.valid_to?.toISOString() ?? null) !== validTo) return hold("priceTableId");
      if (tariffMaps.length === 1 && tariffMaps[0]!.target_id === tariff.id) return "reused";
      if (tariffMaps.length) return hold("priceTableId");
      const importedMap = await tx.legacyRecordMap.findFirst({
        where: { ...origin, target_model: "Tariff", target_id: tariff.id }, select: { id: true },
      });
      if (!importedMap) return hold("priceTableId");
      await this.mapM03TariffTarget(tx, input, tariffOrigin, tariff.id);
      return "reused";
    }
    if (await buildTariffMutationOverlapChecker(priceTables, tariffs)({
      tenantId, priceTableId: table.id, incomingServiceCatalogId: service.id,
    })) throw new Error("legacy_m03_tariff_overlaps");
    const tariff = await tariffs.create({ ...tariffInput, unitPrice });
    await this.mapM03TariffTarget(tx, input, tariffOrigin, tariff.id);
    return "created";
  }

  private async mapM03TariffTarget(
    tx: Prisma.TransactionClient,
    input: M03WorkInput,
    origin: Pick<Prisma.LegacyRecordMapCreateManyInput, "tenant_id" | "source_system" | "source_table" | "source_key" | "target_model">,
    targetId: string,
  ): Promise<void> {
    await tx.legacyRecordMap.create({
      data: {
        ...origin, target_id: targetId, relation_type: "1:1",
        source_key_normalized: normalizeLegacySourceKey(origin.source_key), import_batch_id: input.importBatchId,
        created_by: input.actorUserId ?? null, updated_by: input.actorUserId ?? null,
      },
    });
  }

  readLegacyImportBranchBinding(tenantId: string): Promise<string | null> {
    return withTenantRls(this.client, tenantId, (tx) => readLegacyImportBranchBindingInTx(tx, tenantId));
  }

  readLegacyYardBranchLinks(
    tenantId: string,
    sourceSystem: string,
  ): Promise<ReadonlyMap<string, { readonly yardId: string; readonly branchId: string | null }>> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const maps = await tx.legacyRecordMap.findMany({
        where: { tenant_id: tenantId, source_system: sourceSystem, source_table: "patios", target_model: "Yard" },
        orderBy: { created_at: "asc" },
        select: { source_key: true, target_id: true },
      });
      const yards = await tx.yard.findMany({
        where: { tenant_id: tenantId, id: { in: maps.map((map) => map.target_id) } },
        select: { id: true, branch_id: true },
      });
      const branchByYard = new Map(yards.map((yard) => [yard.id, yard.branch_id]));
      const links = new Map<string, { readonly yardId: string; readonly branchId: string | null }>();
      for (const map of maps) {
        // O primeiro mapa vence; pátio que não é desta organização não entra.
        if (links.has(map.source_key) || !branchByYard.has(map.target_id)) continue;
        links.set(map.source_key, { yardId: map.target_id, branchId: branchByYard.get(map.target_id) ?? null });
      }
      return links;
    });
  }

  projectDepartmentTeams(
    tenantId: string,
    input: ProjectLegacyDepartmentTeamsInput,
    lease?: LegacyImportLeaseIdentity,
  ): Promise<import("./legacy-import.types.js").LegacyDepartmentProjectionCounters> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      await this.guardLoad?.(tx, tenantId, input.importBatchId);
      if (lease) await lockAndAssertLegacyImportLease(tx, tenantId, lease);
      // B-CADASTROS-COMPLETOS (F12): o sistema antigo não tem líder nem filial da equipe. Departamento sem equipe já
      // cadastrada ESPERA alguém completar no cadastro; o que já existe segue atualizado.
      const hold = holdMissingCriteria(tx, tenantId, input);
      // Uma espera por par pessoa + equipe: a mesma pessoa em duas equipes não perde nenhum dos dois vínculos.
      const holdMember = (userSourceKey: string, departmentKey: string, reason: string) => hold("usuarios", `${userSourceKey}|${departmentKey}`, reason);
      const departmentRows = input.departmentRows as readonly LegacyDepartmentRow[];
      const departmentPlan = planLegacyDepartmentTeams(departmentRows);
      for (const item of departmentPlan.held) await hold("departamentos", item.sourceKey, "Falta o nome.");
      const waiting = new Set<string>();
      const mappedTeamIds = new Map<string, string>();
      for (const team of departmentPlan.teams) {
        const mapping = await tx.legacyRecordMap.findFirst({
          where: {
            tenant_id: tenantId,
            source_system: input.sourceSystem,
            source_table: "departamentos",
            source_key: team.sourceKey,
            target_model: "Team",
          },
          select: { target_id: true },
          orderBy: { created_at: "asc" },
        });
        const existing = await tx.team.findFirst({
          where: { tenant_id: tenantId, ...(mapping ? { id: mapping.target_id } : { name: team.name }) },
          select: { id: true },
        });
        if (existing) {
          if (mapping) mappedTeamIds.set(team.sourceKey, existing.id);
          continue;
        }
        waiting.add(team.sourceKey);
        await hold("departamentos", team.sourceKey, `Equipe sem líder e sem filial de atuação. Departamento de origem ${team.sourceKey}.`);
      }
      // A atualização dos escopos bloqueia as equipes em ordem de ID. A recarga segue a mesma ordem.
      const teamOrder = (row: LegacyDepartmentRow) => mappedTeamIds.get(String(row.dt_id).trim()) ?? "";
      const eligibleDepartments = departmentRows.filter((row) => !waiting.has(String(row.dt_id).trim()));
      eligibleDepartments.sort((left, right) => {
        const leftId = teamOrder(left);
        const rightId = teamOrder(right);
        return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
      });
      const applied = await applyLegacyDepartmentTeams({
        departmentRows: eligibleDepartments,
        userRows: input.userRows as readonly LegacyDepartmentUserRow[],
        resolveUserId: async (legacyUserId) => {
          const mapping = await tx.legacyRecordMap.findFirst({
            where: {
              tenant_id: tenantId,
              source_system: input.sourceSystem,
              source_table: "usuarios",
              source_key: legacyUserId,
              target_model: "User",
            },
            orderBy: { created_at: "asc" },
          });
          return mapping?.target_id ?? null;
        },
        target: {
          ensureTeam: async (team) => {
            const mappedTeamId = mappedTeamIds.get(team.sourceKey);
            if (mappedTeamId) {
              // Mesma trava da edição de equipes. A contagem roda depois da trava, na mesma transação.
              await tx.$queryRaw`
                SELECT id FROM teams WHERE tenant_id = ${tenantId}::uuid AND id = ${mappedTeamId}::uuid FOR UPDATE
              `;
              const scopes = await tx.userAccessScope.count({
                where: { tenant_id: tenantId, team_id: mappedTeamId, scope_type: "TEAM" },
              });
              if (scopes > 0) {
                throw new TeamError(409, "TEAM_CONFLICT", "team_in_access_scope", "Team is used as an access scope.");
              }
              const updated = await tx.team.update({
                where: { tenant_id_id: { tenant_id: tenantId, id: mappedTeamId } },
                data: {
                  name: team.name,
                  type: team.type,
                  is_active: team.isActive,
                  updated_by: input.actorUserId ?? null,
                },
              });
              return { id: updated.id };
            }
            const target = await tx.team.findFirst({ where: { tenant_id: tenantId, name: team.name } })
              ?? await tx.team.create({
                data: {
                  tenant_id: tenantId,
                  name: team.name,
                  type: team.type,
                  is_active: team.isActive,
                  created_by: input.actorUserId ?? null,
                  updated_by: input.actorUserId ?? null,
                },
              });
            await tx.legacyRecordMap.create({
              data: {
                tenant_id: tenantId,
                source_system: input.sourceSystem,
                source_table: "departamentos",
                source_key: team.sourceKey,
                source_key_normalized: normalizeLegacySourceKey(team.sourceKey),
                target_model: "Team",
                target_id: target.id,
                relation_type: "1:1",
                import_batch_id: input.importBatchId,
                created_by: input.actorUserId ?? null,
                updated_by: input.actorUserId ?? null,
              },
            });
            return { id: target.id };
          },
          // O sistema antigo não diz a função do membro: quem ainda não é membro ESPERA o cadastro.
          ensureMember: async ({ teamSourceKey, teamId, userId, userSourceKey }) => {
            const existing = await tx.teamMember.findFirst({
              where: { tenant_id: tenantId, team_id: teamId, user_id: userId },
            });
            if (!existing) {
              await holdMember(userSourceKey, teamSourceKey, `Membro de equipe sem função. Departamento de origem ${teamSourceKey}, equipe ${teamId}.`);
              return "held";
            }
            return "existing";
          },
        },
      });
      for (const item of applied.heldMembers) {
        await holdMember(item.userSourceKey, item.departmentKey, `${HELD_MEMBER_REASONS[item.reason]} Departamento de origem ${item.departmentKey}.`);
      }
      const held = applied.heldMembers.length + applied.heldMemberships.length;
      return {
        total: applied.members.length + held,
        created: applied.createdMembers,
        existing: applied.members.length - applied.createdMembers,
        held,
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  previewCutoverUsers: NonNullable<LegacyImportRepository["previewCutoverUsers"]> = (tenantId, decisions, batchId) =>
    new PrismaLegacyUserReconciliationRepository(this.client).previewCutoverUsers(tenantId, decisions, batchId);

  persistCutoverUser: NonNullable<LegacyImportRepository["persistCutoverUser"]> = (tenantId, input, lease) => {
    if (lease.batchId !== input.importBatchId) throw new LegacyImportLeaseLostError();
    return new PrismaLegacyUserReconciliationRepository(this.client).persist(tenantId, input, {
      yardIds: input.yardIds,
      assertLease: async (tx) => {
        await this.guardLoad?.(tx, tenantId, lease.batchId);
        await lockAndAssertLegacyImportLease(tx, tenantId, lease);
      },
    });
  };

  private writeYards(
    tenantId: string,
    input: ProjectLegacyYardsInput,
    lease: LegacyImportLeaseIdentity,
    writer: LegacyYardWriter,
  ): Promise<ReadonlyMap<string, string | null>> {
    if (lease.batchId !== input.importBatchId) throw new LegacyImportLeaseLostError();
    return withTenantRlsBudget(this.client, tenantId, { maxWait: 5_000, timeout: 30_000 }, async (tx) => {
      await this.guardLoad?.(tx, tenantId, input.importBatchId);
      await lockAndAssertLegacyImportLease(tx, tenantId, lease);
      return writer(tx, tenantId, input);
    });
  }

  projectBranches(
    tenantId: string,
    input: ProjectLegacyBranchesInput,
    lease?: LegacyImportLeaseIdentity,
  ): Promise<void> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      await this.guardLoad?.(tx, tenantId, input.importBatchId);
      if (lease) await lockAndAssertLegacyImportLease(tx, tenantId, lease);
      const plan = planLegacyBranches(
        input.sectorRows as readonly LegacySectorRow[],
        input.uopRows as readonly LegacyUopRow[],
      );
      const resolveTarget = async (sourceTable: string, sourceKey: string, targetModel: string) => {
        const mapping = await tx.legacyRecordMap.findFirst({
          where: {
            tenant_id: tenantId,
            source_system: input.sourceSystem,
            source_table: sourceTable,
            source_key: sourceKey,
            target_model: targetModel,
          },
          orderBy: { created_at: "asc" },
        });
        return mapping?.target_id ?? null;
      };

      const hold = holdMissingCriteria(tx, tenantId, input);
      for (const item of plan.held) await hold(item.sourceTable, item.sourceKey, HELD_BRANCH_REASONS[item.reason]);

      for (const item of plan.branches) {
        const parentId = await resolveTarget(item.parentSourceTable, item.parentSourceKey, "Branch");
        const parent = parentId ? await tx.branch.findFirst({ where: { tenant_id: tenantId, id: parentId } }) : null;
        if (!parentId || !parent) {
          await hold(item.sourceTable, item.sourceKey, item.kind === "UOP" ? "Unidade sem setor cadastrado." : "Setor sem filial cadastrada.");
          continue;
        }

        let yardId: string | null = null;
        if (item.kind === "UOP") {
          yardId = item.yardSourceKey
            ? await resolveTarget("patios", item.yardSourceKey, "Yard")
            : null;
          const yard = yardId ? await tx.yard.findFirst({ where: { tenant_id: tenantId, id: yardId, active: true } }) : null;
          if (!yard || parent.kind !== "SETOR" || yard.branch_id !== parent.parent_branch_id) {
            await hold(item.sourceTable, item.sourceKey, "Unidade sem pátio ativo da mesma filial.");
            continue;
          }
        } else if (parent.kind !== "FILIAL") {
          await hold(item.sourceTable, item.sourceKey, "Setor sem filial cadastrada.");
          continue;
        }

        const mapping = await tx.legacyRecordMap.findFirst({
          where: {
            tenant_id: tenantId,
            source_system: input.sourceSystem,
            source_table: item.sourceTable,
            source_key: item.sourceKey,
            target_model: "Branch",
          },
          orderBy: { created_at: "asc" },
        });
        let target = mapping
          ? await tx.branch.findFirst({ where: { tenant_id: tenantId, id: mapping.target_id } })
          : null;
        const data = {
          name: item.name,
          code: item.code,
          kind: item.kind,
          status: item.status,
          parent_branch_id: parentId,
          yard_id: yardId,
        };
        if (target) {
          target = await tx.branch.update({
            where: { tenant_id_id: { tenant_id: tenantId, id: target.id } },
            data,
          });
        } else {
          target = await tx.branch.findFirst({ where: { tenant_id: tenantId, code: item.code } });
          target ??= await tx.branch.create({ data: { tenant_id: tenantId, ...data } });
        }
        if (!mapping) {
          await tx.legacyRecordMap.create({
            data: {
              tenant_id: tenantId,
              source_system: input.sourceSystem,
              source_table: item.sourceTable,
              source_key: item.sourceKey,
              source_key_normalized: normalizeLegacySourceKey(item.sourceKey),
              target_model: "Branch",
              target_id: target.id,
              relation_type: "1:1",
              import_batch_id: input.importBatchId,
              created_by: input.actorUserId ?? null,
              updated_by: input.actorUserId ?? null,
            },
          });
        }
      }
    });
  }

  // B-LEG-IMPRESSOS-F2d — só sobe DEFAULT → PRF: repetir o lote não muda nada e o que o cadastro marcou não é rebaixado.
  projectTermTemplates(
    tenantId: string,
    input: ProjectLegacyTermTemplatesInput,
    lease?: LegacyImportLeaseIdentity,
  ): Promise<void> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      await this.guardLoad?.(tx, tenantId, input.importBatchId);
      if (lease) await lockAndAssertLegacyImportLease(tx, tenantId, lease);
      const plan = planLegacyTermTemplates(input);
      const hold = holdMissingCriteria(tx, tenantId, input);
      for (const item of plan.held) await hold(item.sourceTable, item.sourceKey, HELD_TERM_TEMPLATE_REASONS[item.reason]);

      // Cadastros anteriores ao marcador têm NULL e ainda podem receber o modelo da carga.
      if (plan.prfBranchId) {
        await tx.branch.updateMany({
          where: {
            tenant_id: tenantId,
            id: plan.prfBranchId,
            term_template: "DEFAULT",
            OR: [{ term_template_user_selected: false }, { term_template_user_selected: null }],
          },
          data: { term_template: LEGACY_PRF_TERM_TEMPLATE },
        });
      }
      if (plan.prfYardSourceKeys.length === 0) return;
      const mappings = await tx.legacyRecordMap.findMany({
        where: {
          tenant_id: tenantId,
          source_system: input.sourceSystem,
          source_table: "patios",
          source_key: { in: [...plan.prfYardSourceKeys] },
          target_model: "Yard",
        },
        select: { target_id: true },
      });
      if (mappings.length === 0) return;
      // O ensaio do prefixo ainda executa a carga sobre o schema anterior à filial obrigatória.
      await tx.$executeRaw`
        UPDATE "yards"
        SET "term_template" = ${LEGACY_PRF_TERM_TEMPLATE}, "updated_at" = CURRENT_TIMESTAMP
        WHERE "tenant_id" = ${tenantId}::uuid
          AND "id" IN (${Prisma.join(mappings.map(({ target_id }) => Prisma.sql`${target_id}::uuid`))})
          AND "branch_id" IS NULL
          AND "term_template" = 'DEFAULT'
          AND "term_template_user_selected" IS NOT TRUE
      `;
    });
  }

  projectGeographicCatalog(
    tenantId: string,
    input: ProjectLegacyGeographicCatalogInput,
    lease?: LegacyImportLeaseIdentity,
  ): Promise<LegacyGeographyCounters> {
    return this.client.$transaction(async (tx) => {
      await setTenantRlsContext(tx, tenantId);
      await this.guardLoad?.(tx, tenantId, input.importBatchId);
      if (lease) await lockAndAssertLegacyImportLease(tx, tenantId, lease);
      const batch = await tx.legacyImportBatch.findFirst({
        where: { tenant_id: tenantId, id: input.importBatchId },
        select: { id: true },
      });
      if (!batch) throw new LegacyImportError("legacy_import_batch_not_found", "batch_not_found");
      await persistLegacyGeographicProjection(tx, tenantId, input);
      return input.projection.counters;
    }, { timeout: this.geographicTxTimeoutMs });
  }

  get m06Reconciliation(): LegacyReconciliationService {
    return new LegacyReconciliationService(new PrismaLegacyReconciliationRepository(this.client));
  }

  projectM06Archive(tenantId: string, input: M06ArchiveInput, lease?: LegacyImportLeaseIdentity): Promise<M06ArchiveCounters> {
    return this.client.$transaction(async (tx) => {
      await setTenantRlsContext(tx, tenantId);
      await this.guardLoad?.(tx, tenantId, input.importBatchId);
      await assertLegacyM05LeaseBeforeProjection(tx, tenantId, lease);
      const batch = await tx.legacyImportBatch.findFirst({ where: { tenant_id: tenantId, id: input.importBatchId }, select: { id: true } });
      if (!batch) throw new LegacyImportError("legacy_import_batch_not_found", "batch_not_found");
      const branchesOutsideTenant = new Set<string>();
      for (const branchId of new Set(Object.values(input.sourceOrganizationMap ?? {}))) {
        if (!await tx.branch.findFirst({ where: { tenant_id: tenantId, id: branchId }, select: { id: true } })) {
          branchesOutsideTenant.add(branchId);
        }
      }
      const actor = input.actorUserId ?? null;
      const target: M06ArchiveTarget = {
        branchesOutsideTenant,
        projectEvent: async (draft) => {
          if (!actor) throw new Error("legacy_m06_actor_required");
          const hex = createHash("sha256").update(JSON.stringify([tenantId, input.sourceSystem, "leilao_nome", draft.sourceKey])).digest("hex");
          const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
          const existing = await tx.legacyRecordMap.findFirst({ where: { tenant_id: tenantId, source_system: input.sourceSystem, source_table: "leilao_nome", source_key: draft.sourceKey, target_model: "AuctionEvent" } });
          if (existing && existing.target_id !== id) throw new Error("legacy_m06_event_map_conflict");
          await tx.auctionEvent.upsert({ where: { id }, create: { id, tenant_id: tenantId, branch_id: draft.branchId, name: draft.name, auction_on: draft.auctionOn, status: draft.status, created_by: actor, updated_by: actor, client_action_id: id }, update: {} });
          await tx.legacyRecordMap.upsert({ where: { tenant_id_source_system_source_table_source_key_target_model_target_id: { tenant_id: tenantId, source_system: input.sourceSystem, source_table: "leilao_nome", source_key: draft.sourceKey, target_model: "AuctionEvent", target_id: id } }, create: { tenant_id: tenantId, source_system: input.sourceSystem, source_table: "leilao_nome", source_key: draft.sourceKey, source_key_normalized: normalizeLegacySourceKey(draft.sourceKey), target_model: "AuctionEvent", target_id: id, relation_type: "1:1", import_batch_id: input.importBatchId, created_by: actor, updated_by: actor }, update: {} });
        },
        hasMap: async (sourceTable, sourceKey) => Boolean(await tx.legacyRecordMap.findFirst({
          where: { tenant_id: tenantId, source_system: input.sourceSystem, source_table: sourceTable, source_key: sourceKey,
            target_model: sourceTable === "veiculos" ? "ImpoundProcess" : { not: LEGACY_HISTORICAL_RECORD_TARGET_MODEL } }, select: { id: true },
        })),
        hasRecord: async (sourceTable, sourceKey) => Boolean(await tx.historicalRecord.findFirst({
          where: { tenant_id: tenantId, source_system: input.sourceSystem, source_table: sourceTable, source_key: sourceKey },
          select: { id: true },
        })),
        archive: async (record) => {
          await assertNoStaleLegacyArchiveVersion(tx, tenantId, record.sourceTable);
          const previous = await tx.historicalRecord.findUnique({ where: { tenant_id_source_table_source_key: { tenant_id: tenantId, source_table: record.sourceTable, source_key: record.sourceKey } }, select: { id: true, source_system: true, branch_id: true } });
          if (previous && (previous.source_system !== record.sourceSystem || previous.branch_id !== (record.branchId ?? null))) {
            throw new LegacyImportError("legacy_import_checkpoint_identity_mismatch", `source_record_changed:${record.sourceTable}:${record.sourceKey}`);
          }
          const historical = await tx.historicalRecord.upsert({
            where: { tenant_id_source_table_source_key: { tenant_id: tenantId, source_table: record.sourceTable, source_key: record.sourceKey } },
            create: {
              tenant_id: tenantId, source_system: record.sourceSystem, source_table: record.sourceTable,
              source_key: record.sourceKey, record_class: record.recordClass, period_state: record.periodState,
              branch_id: record.branchId ?? null, business_date: record.businessDate,
              payload: record.payload as Prisma.InputJsonValue, payload_schema_version: record.payloadSchemaVersion,
              integrity_sha256: record.integritySha256, import_batch_id: input.importBatchId,
              created_by: actor, updated_by: actor,
            },
            update: {},
          });
          if (historical.integrity_sha256 !== record.integritySha256) {
            throw new LegacyImportError(
              "legacy_import_checkpoint_identity_mismatch",
              `source_record_changed:${record.sourceTable}:${record.sourceKey}`,
            );
          }
          for (const map of record.recordMaps) {
            await tx.legacyRecordMap.upsert({
              where: { tenant_id_source_system_source_table_source_key_target_model_target_id: {
                tenant_id: tenantId, source_system: input.sourceSystem, source_table: map.sourceTable,
                source_key: map.sourceKey, target_model: LEGACY_HISTORICAL_RECORD_TARGET_MODEL,
                target_id: historical.id,
              } },
              create: {
                tenant_id: tenantId, source_system: input.sourceSystem, source_table: map.sourceTable,
                source_key: map.sourceKey, source_key_normalized: normalizeLegacySourceKey(map.sourceKey),
                target_model: LEGACY_HISTORICAL_RECORD_TARGET_MODEL, target_id: historical.id,
                relation_type: map.relationType, import_batch_id: input.importBatchId,
                created_by: actor, updated_by: actor,
              }, update: {},
            });
          }
          return !previous;
        },
        hold: async (issue) => {
          await tx.legacyImportIssue.upsert({
            where: { tenant_id_import_batch_id_source_table_source_key_ref_issue_code: {
              tenant_id: tenantId, import_batch_id: input.importBatchId, source_table: issue.sourceTable,
              source_key_ref: issue.sourceKeyRef, issue_code: issue.issueCode,
            } },
            create: {
              tenant_id: tenantId, import_batch_id: input.importBatchId, source_table: issue.sourceTable,
              source_key_ref: issue.sourceKeyRef, issue_code: issue.issueCode, severity: issue.severity,
              reason: issue.reason, created_by: actor, updated_by: actor,
            }, update: {},
          });
        },
      };
      return archiveLegacyM06(input, target);
    }, { timeout: 120_000 });
  }

  /** F6: prova das fontes, correspondência M01 e acervo financeiro numa transação por organização. */
  async projectM03ConferenceEvidence(
    tenantId: string,
    input: M03ConferenceProjectionInput,
    lease?: LegacyImportLeaseIdentity,
  ): Promise<void> {
    await this.client.$transaction(async (tx) => {
      await setTenantRlsContext(tx, tenantId);
      await this.guardLoad?.(tx, tenantId, input.importBatchId);
      if (lease) await lockAndAssertLegacyImportLease(tx, tenantId, lease);
      const batch = await tx.legacyImportBatch.findFirst({ where: { tenant_id: tenantId, id: input.importBatchId }, select: { id: true } });
      if (!batch) throw new Error("legacy_import_batch_not_found");
      const hold = async (reason: string): Promise<void> => {
        await upsertLegacyImportIssuePreservingReasons(tx, {
          tenantId, importBatchId: input.importBatchId, actorUserId: input.actorUserId,
          issue: { sourceTable: "conferencia_evidencia", sourceKeyRef: legacyIssueKeyRef(input.sourceSystem, "conferencia_evidencia", "fontes"),
            issueCode: "M05_E04", severity: "blocking", reason: `conferencia_fonte_incompleta:${reason}` },
        });
      };
      const incomplete = conferenceCompletenessError(input.sources);
      if (incomplete !== null) { await hold(incomplete); return; }
      const packageSha = input.sources[0]!.completeness!.packageSha256;
      const vehicles = await tx.historicalRecord.findMany({
        where: { tenant_id: tenantId, source_system: input.sourceSystem, source_table: "veiculos", payload_schema_version: "veiculos@2" },
        select: { source_key: true, payload: true, branch_id: true, import_batch: { select: { source_snapshot: true } } },
        orderBy: { source_key: "asc" },
      });
      if (vehicles.some((vehicle) => vehicle.import_batch?.source_snapshot !== packageSha || !vehicle.payload
        || typeof vehicle.payload !== "object" || Array.isArray(vehicle.payload)
        || String((vehicle.payload as Record<string, unknown>).ve_id ?? "") !== vehicle.source_key)) {
        await hold("veiculos_sem_prova_do_mesmo_pacote");
        return;
      }
      const maps = await tx.legacyRecordMap.findMany({
        where: { tenant_id: tenantId, source_system: input.sourceSystem, source_table: "veiculos", target_model: "ImpoundProcess" },
        select: { source_key: true, target_id: true },
      });
      const ids = [...new Set(maps.map((map) => map.target_id))];
      const processes = ids.length === 0 ? [] : await tx.impoundProcess.findMany({
        where: { tenant_id: tenantId, id: { in: ids } }, select: { id: true, status: true },
      });
      const open = new Set(processes.filter((process) => OPEN_PROCESS_STATUSES.has(process.status as ImpoundStatus)).map((process) => process.id));
      const mapped = new Map<string, string[]>();
      for (const map of maps) {
        if (!open.has(map.target_id)) continue;
        const targets = mapped.get(map.source_key) ?? []; targets.push(map.target_id); mapped.set(map.source_key, targets);
      }
      const branches = new Map(vehicles.map((vehicle) => [vehicle.source_key, vehicle.branch_id]));
      await projectConferenceEvidence({ ...input, vehicles: vehicles.map((vehicle) => vehicle.payload as Record<string, unknown>) }, {
        resolveProcessId: async (sourceKey) => {
          const found = mapped.get(sourceKey) ?? [];
          return found.length === 1 ? found[0]! : null;
        },
        hold,
        archive: async ({ sourceKey, ...payload }) => {
          assertLegacyArchiveProjection("conferencia_evidencia", payload);
          const integrity = createHash("sha256").update(JSON.stringify(payload), "utf8").digest("hex");
          const where = { tenant_id_source_table_source_key: { tenant_id: tenantId, source_table: "conferencia_evidencia", source_key: sourceKey } };
          const saved = await tx.historicalRecord.findUnique({ where }) ?? await tx.historicalRecord.upsert({
            where,
            create: { tenant_id: tenantId, source_system: input.sourceSystem, source_table: "conferencia_evidencia", source_key: sourceKey,
              record_class: "historical", period_state: "open", branch_id: branches.get(sourceKey) ?? null, business_date: null,
              payload: payload as unknown as Prisma.InputJsonValue, payload_schema_version: "conferencia_evidencia@1", integrity_sha256: integrity,
              import_batch_id: input.importBatchId, created_by: input.actorUserId ?? null, updated_by: input.actorUserId ?? null },
            update: {},
          });
          if (saved.source_system === input.sourceSystem && saved.integrity_sha256 === integrity) return;
          if (saved.source_system !== input.sourceSystem || saved.payload_schema_version !== "conferencia_evidencia@1" || saved.integrity_sha256 === null) {
            throw new Error("legacy_import_checkpoint_identity_mismatch:conferencia_evidencia");
          }
          // Todo conteúdo diferente da mesma origem é versão nova, sem lista de formas aceitas. O anterior fica guardado;
          // o piso do motor lê os dois, então uma carga menor nunca devolve dia já pago.
          const processId = mapped.get(sourceKey)![0]!;
          // A decisão e a recarga usam a mesma trava antes de comparar o hash gravado.
          await tx.$queryRaw`SELECT id FROM impound_processes WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid FOR UPDATE`;
          const updated = await tx.historicalRecord.updateMany({
            where: { id: saved.id, tenant_id: tenantId, integrity_sha256: saved.integrity_sha256 },
            data: {
              payload: payload as unknown as Prisma.InputJsonValue, integrity_sha256: integrity,
              import_batch_id: input.importBatchId, updated_by: input.actorUserId ?? null,
            },
          });
          if (updated.count !== 1) {
            const latest = await tx.historicalRecord.findUnique({ where, select: { integrity_sha256: true } });
            if (latest?.integrity_sha256 === integrity) return;
            throw new Error("legacy_import_checkpoint_identity_mismatch:conferencia_evidencia");
          }
          await tx.historicalRecordVersion.create({ data: {
            tenant_id: tenantId, historical_record_id: saved.id, payload: saved.payload as Prisma.InputJsonValue,
            payload_schema_version: saved.payload_schema_version, integrity_sha256: saved.integrity_sha256,
            import_batch_id: saved.import_batch_id, created_by: input.actorUserId ?? null,
          } }); // EVIDENCE_VERSION
          const previousAmount = readConferenceEvidenceAmount(saved.payload);
          if (previousAmount === undefined || onlyExtendsReceipt(saved.payload, payload)) return;
          await tx.$executeRaw`
            UPDATE legacy_billed_period_checks
            SET previous_evidence_settled_amount = ${previousAmount}::numeric
            WHERE tenant_id = ${tenantId}::uuid AND previous_evidence_settled_amount IS NULL
              AND id = (
                SELECT id FROM legacy_billed_period_checks
                WHERE tenant_id = ${tenantId}::uuid AND impound_process_id = ${processId}::uuid
                ORDER BY seq DESC LIMIT 1
              )
          `;
        },
      });
    }, { timeout: 600_000 });
  }

  // B-LEG-M05-05 F2a/F2b: acervo, mapa, issue, leitura fiscal e DRAFT decidem e gravam numa ÚNICA transação em
  // RepeatableRead (o snapshot fica fixo no primeiro comando; regra fiscal alterada por outra transação depois disso não
  // entra na decisão). O dia de negócio é capturado UMA vez e serve à associação de grupo, à vigência e ao ISS/ICMS.
  // `withTenantRls` não aceita nível de isolamento; o contexto RLS do ator é a primeira instrução, pelo helper existente.
  // B-GRV-LEGADO-IDEMPOTENCIA (#959): com lease, o fence `lockAndAssertLegacyImportLease` vem logo depois do contexto
  // RLS (a tabela da lease é FORCE RLS) e antes de qualquer leitura ou escrita de domínio; o FOR UPDATE fica preso até o
  // commit. Sob RepeatableRead, um heartbeat que renove a lease entre o snapshot e o fence aborta a transação com erro
  // de serialização: nada grava, e a transação INTEIRA é repetida (snapshot, contexto RLS e fence novos), com teto. Nada
  // lido numa tentativa passa para a seguinte; só o dia de negócio, capturado antes, é o mesmo.
  repairM05YardLinks({ tenantId, batchId, sourceSystem, source }: M05YardLinkRepair) {
    if (!M05_YARD_LINK_SOURCES.includes(source)) throw new Error("legacy_m05_yard_repair_invalid_source");
    return retryLegacyM05Serialization(() => withTenantRls(this.client, tenantId, async (tx) => {
      const batch = await requireLockedLegacyImportBatch(tx, tenantId, batchId);
      const checkpoint = batch.checkpoint;
      if (batch.state !== "done" || batch.dry_run || !checkpoint || typeof checkpoint !== "object" ||
          Array.isArray(checkpoint) || checkpoint.complete !== true || !checkpoint.m05PayoutSummary) {
        throw new Error("legacy_m05_yard_repair_requires_completed_m05_batch");
      }
      const records = await tx.historicalRecord.findMany({
        where: { tenant_id: tenantId, import_batch_id: batchId, source_system: sourceSystem, source_table: source },
        orderBy: { id: "asc" },
        select: { id: true, tenant_id: true, source_key: true, branch_id: true, payload: true },
      });
      let unresolved = 0;
      for (const record of records) {
        const key = storedM05YardSourceKey(source, record.source_key, record.payload);
        const candidates = key === null ? [] : await readM05RecordYards(tx, tenantId, sourceSystem, key);
        const yard = resolveExactM05RecordYard(candidates, record.branch_id);
        if (!yard || await writeM05RecordYardLink(tx, record, yard, batchId, null) === "yard_conflict") {
          unresolved += 1;
        }
      }

      const result = { scanned: records.length, unresolved };
      const previous = checkpoint.m05YardLinkRepair;
      const repaired = previous && typeof previous === "object" && !Array.isArray(previous) ? previous : {};
      const previousSystem = repaired[sourceSystem];
      const sources = previousSystem && typeof previousSystem === "object" && !Array.isArray(previousSystem) ? previousSystem : {};
      const saved = sources[source];
      // Sem originais neste recorte não há trabalho a registrar.
      if (records.length > 0 && (!saved || typeof saved !== "object" || Array.isArray(saved) ||
          saved.scanned !== result.scanned || saved.unresolved !== unresolved)) {
        const yardLinkRepair = { ...repaired, [sourceSystem]: { ...sources, [source]: result } };
        await tx.legacyImportBatch.update({
          where: { id: batchId, tenant_id: tenantId },
          data: { checkpoint: { ...checkpoint, m05YardLinkRepair: yardLinkRepair } },
        });
      }
      return result;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 60_000 }));
  }

  projectM05Archive(
    tenantId: string,
    input: M05ArchiveInput,
    lease?: LegacyImportLeaseIdentity,
  ): Promise<M05ArchiveCounters> {
    const taxReader = this.m05TaxReader;
    const businessDay = taxReader?.businessDay(this.clock());
    // O snapshot do M05 é fixado pelo contexto RLS antes da trava. Sem prova
    // de leitura posterior, o alvo operacional não pode prosseguir.
    if (this.guardLoad) throw new Error("cutover_in_progress");
    return retryLegacyM05Serialization(() => this.client.$transaction(async (tx) => {
      await setTenantRlsContext(tx, tenantId);
      await assertLegacyM05LeaseBeforeProjection(tx, tenantId, lease);
      let fiscalProfile: Promise<M05FiscalProfile> | undefined;
      const batch = await tx.legacyImportBatch.findFirst({ where: { tenant_id: tenantId, id: input.importBatchId }, select: { id: true, checkpoint: true } });
      if (!batch) throw new LegacyImportError("legacy_import_batch_not_found", "batch_not_found");
      const issueKeys = new Map<string, Set<string>>();
      const actor = input.actorUserId ?? null;
      const claimedBranches = new Set<string>();
      const ensureBranchClaim = async (branchId: string): Promise<void> => {
        if (claimedBranches.has(branchId)) return;
        await claimLegacyImportBranchForWrite(tx, tenantId, branchId);
        claimedBranches.add(branchId);
      };
      const target: M05ArchiveTarget = {
        hasMap: async (sourceTable, sourceKey) => Boolean(await tx.legacyRecordMap.findFirst({
          where: { tenant_id: tenantId, source_system: input.sourceSystem, source_table: sourceTable, source_key: sourceKey,
            target_model: { not: LEGACY_HISTORICAL_RECORD_TARGET_MODEL } },
          select: { id: true },
        })),
        resolveYardId: async (sourceKey) => {
          const mapping = await tx.legacyRecordMap.findFirst({
            where: { tenant_id: tenantId, source_system: input.sourceSystem, source_table: "patios", source_key: sourceKey, target_model: "Yard" },
            orderBy: { created_at: "asc" },
          });
          return mapping?.target_id ?? null;
        },
        resolveRecordYards: (sourceKey) => readM05RecordYards(tx, tenantId, input.sourceSystem, sourceKey),
        resolveYardBranchId: async (yardId) => {
          const yard = await tx.yard.findFirst({ where: { tenant_id: tenantId, id: yardId }, select: { branch_id: true } });
          return yard?.branch_id ?? null;
        },
        findActiveYardPayoutProfile: async (yardId) => {
          const row = await tx.yardPayoutProfile.findFirst({
            where: { tenant_id: tenantId, yard_id: yardId, status: "ACTIVE" },
            include: { shares: { orderBy: { entry_seq: "asc" } } },
          });
          if (!row) return null;
          return {
            id: row.id,
            tenantId: row.tenant_id,
            yardId: row.yard_id,
            receiptMode: row.receipt_mode as YardPayoutProfile["receiptMode"],
            version: row.version,
            status: row.status as YardPayoutProfile["status"],
            shares: row.shares.map((share) => ({
              recipientId: share.recipient_id,
              percentage: share.percentage.toFixed(6),
              enteredProfileAt: share.entered_profile_at,
              entrySeq: share.entry_seq,
            })),
          };
        },
        loadFiscalProfile: () => {
          // Sem leitor injetado a decisão da DRAFT falha fechado (a carga aborta; nada grava), nunca decide sem o perfil.
          if (!taxReader || !businessDay) return Promise.reject(new Error("legacy_m05_tax_reader_missing"));
          fiscalProfile ??= taxReader.readTaxRules(tx, tenantId, businessDay).then((taxRules) => ({
            businessDate: businessDay.toISOString().slice(0, 10),
            taxRules,
          }));
          return fiscalProfile;
        },
        archive: async (record, yard) => {
          await assertNoStaleLegacyArchiveVersion(tx, tenantId, record.sourceTable);
          if (record.branchId) await ensureBranchClaim(record.branchId);
          const historical = await tx.historicalRecord.upsert({
            where: { tenant_id_source_table_source_key: { tenant_id: tenantId, source_table: record.sourceTable, source_key: record.sourceKey } },
            create: {
              tenant_id: tenantId, source_system: record.sourceSystem, source_table: record.sourceTable,
              source_key: record.sourceKey, record_class: record.recordClass, period_state: record.periodState,
              branch_id: record.branchId ?? null, business_date: record.businessDate,
              payload: record.payload as Prisma.InputJsonValue, payload_schema_version: record.payloadSchemaVersion,
              integrity_sha256: record.integritySha256, import_batch_id: input.importBatchId,
              created_by: actor, updated_by: actor,
            },
            update: {},
          });
          if (historical.integrity_sha256 !== record.integritySha256) {
            throw new LegacyImportError(
              "legacy_import_checkpoint_identity_mismatch",
              `source_record_changed:${record.sourceTable}:${record.sourceKey}`,
            );
          }
          for (const map of record.recordMaps) {
            await tx.legacyRecordMap.upsert({
              where: { tenant_id_source_system_source_table_source_key_target_model_target_id: {
                tenant_id: tenantId, source_system: input.sourceSystem, source_table: map.sourceTable,
                source_key: map.sourceKey, target_model: LEGACY_HISTORICAL_RECORD_TARGET_MODEL,
                target_id: historical.id,
              } },
              create: {
                tenant_id: tenantId, source_system: input.sourceSystem, source_table: map.sourceTable,
                source_key: map.sourceKey, source_key_normalized: normalizeLegacySourceKey(map.sourceKey),
                target_model: LEGACY_HISTORICAL_RECORD_TARGET_MODEL, target_id: historical.id,
                relation_type: map.relationType, import_batch_id: input.importBatchId,
                created_by: actor, updated_by: actor,
              }, update: {},
            });
          }
          if (!yard) return;
          if (historical.source_system !== record.sourceSystem ||
            (historical.branch_id && yard.branchId && historical.branch_id !== yard.branchId)) {
            return "yard_conflict";
          }
          return writeM05RecordYardLink(tx, historical, yard, input.importBatchId, actor);
        },
        hold: async (issue) => {
          const keys = issueKeys.get(issue.issueCode) ?? new Set<string>();
          keys.add(JSON.stringify([issue.sourceTable, issue.sourceKeyRef]));
          issueKeys.set(issue.issueCode, keys);
          if (issue.issueCode !== "PATIO_FILIAL_DIVERGENTE" &&
              issueSeverity("m05", issue.issueCode, issue.reason) !== issue.severity) {
            throw new Error("legacy_issue_severity_mismatch");
          }
          await upsertLegacyImportIssuePreservingReasons(tx, {
            tenantId, importBatchId: input.importBatchId, issue, actorUserId: actor,
          });
        },
      };
      const result = await archiveLegacyM05(input, target);
      let draftsCreated = 0;
      for (const decision of result.payoutDecisions) {
        if (decision.kind !== "draft") continue;
        if (!actor) {
          throw new LegacyImportError(
            "invalid_legacy_import_input",
            `m05_payout_draft_requires_actor:${decision.sourceKey}`,
          );
        }
        // Replay não duplica: a regra pendurada nesta versão do perfil (DRAFT ou já confirmada) basta.
        const existing = await tx.payoutRule.findFirst({
          where: { tenant_id: tenantId, yard_id: decision.yardId, profile_id: decision.profileId, status: { in: ["DRAFT", "ACTIVE"] } },
          select: { id: true },
        });
        if (existing) continue;
        // A carga preserva o rascunho sem vigência. A confirmação no serviço exige a data informada pelo financeiro.
        const rule = await new PrismaPayoutRepository(tx).createDraftRuleFromProfile({
          tenantId,
          yardId: decision.yardId,
          scope: "YARD",
          profileId: decision.profileId,
          reason: "Importação legada: repasse do pátio aguarda confirmação.",
          actorId: actor,
          occurredAt: this.clock(),
        });
        const originKey = {
          tenant_id: tenantId,
          source_system: input.sourceSystem,
          source_table: "patios",
          source_key: decision.sourceKey,
          target_model: "PayoutRule",
          target_id: rule.id,
        };
        await tx.legacyRecordMap.upsert({
          where: { tenant_id_source_system_source_table_source_key_target_model_target_id: originKey },
          create: {
            ...originKey,
            source_key_normalized: normalizeLegacySourceKey(decision.sourceKey),
            relation_type: "1:1",
            import_batch_id: batch.id,
            created_by: actor,
            updated_by: actor,
          },
          update: {},
        });
        draftsCreated += 1;
      }
      const checkpoint = batch.checkpoint && typeof batch.checkpoint === "object" && !Array.isArray(batch.checkpoint)
        ? batch.checkpoint : {};
      if (!("m05PayoutSummary" in checkpoint)) {
        await tx.legacyImportBatch.updateMany({
          where: { id: input.importBatchId, tenant_id: tenantId },
          data: { checkpoint: {
            ...checkpoint,
            m05PayoutSummary: {
              version: 1,
              rowsRead: result.tables.reduce((total, table) => total + table.sourceKeys.length, 0),
              rowsArchived: result.archived,
              draftsCreated,
              issuesByCode: {
                M05_E01: issueKeys.get("M05_E01")?.size ?? 0,
                M05_E02: issueKeys.get("M05_E02")?.size ?? 0,
                M05_E03: issueKeys.get("M05_E03")?.size ?? 0,
                M05_E04: issueKeys.get("M05_E04")?.size ?? 0,
                M05_E05: issueKeys.get("M05_E05")?.size ?? 0,
                M05_E06: issueKeys.get("M05_E06")?.size ?? 0,
              },
            },
          } as Prisma.InputJsonValue },
        });
      }
      return result;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }));
  }

  /**
   * B-LEG-M05-08b — projeção do acervo M14 (veiculos_apresentar) nas apresentações antigas. Uma transação grava
   * obrigação, mapa 1:1, esperas (M05_E08..M05_E13) e reconciliação; erro reverte a projeção inteira (âncora M23:
   * nada de confirmação parcial). Replay idêntico grava zero — o mapa resolve a obrigação existente e o hash do
   * arquivo é revalidado; origem alterada falha fechado. O planejador puro vive em importers/m05.presentations.ts;
   * este target é o ÚNICO escritor de obrigação/mapa/espera da origem no fluxo de importação (E15/A15.1).
   */
  projectM05Presentations(
    tenantId: string,
    input: ProjectLegacyM05PresentationsInput,
    lease?: LegacyImportLeaseIdentity,
  ): Promise<LegacyM05PresentationCounters> {
    // A mesma restrição de snapshot do acervo M05 vale para as apresentações.
    if (this.guardLoad) throw new Error("cutover_in_progress");
    return withTenantRls(this.client, tenantId, async (tx) => {
      if (lease) await lockAndAssertLegacyImportLease(tx, tenantId, lease);
      const actor = input.actorUserId ?? null;
      // A14.2: import_batch_id identifica a primeira gravação. O manifesto do lote atual
      // também autoriza o replay exato de uma origem já arquivada.
      const sourceKeys = [...new Set(input.sourceRecords.map(({ sourceKey }) => sourceKey))].sort();
      const archived: Pick<HistoricalRecord, "id" | "source_key" | "integrity_sha256" | "payload">[] = [];
      // Limita os parâmetros da consulta sem dividir a transação da projeção.
      const pageSize = 10_000;
      for (let offset = 0; offset < sourceKeys.length; offset += pageSize) {
        const page = await tx.historicalRecord.findMany({
          where: {
            tenant_id: tenantId,
            source_system: input.sourceSystem,
            source_table: LEGACY_M05_PRESENTATION_SOURCE_TABLE,
            source_key: { in: sourceKeys.slice(offset, offset + pageSize) },
          },
          orderBy: { source_key: "asc" },
          select: { id: true, source_key: true, integrity_sha256: true, payload: true },
        });
        archived.push(...page);
      }
      const hashes = new Map(archived.map((row) => [row.source_key, row.integrity_sha256]));
      for (const { sourceKey, integritySha256 } of input.sourceRecords) {
        if (hashes.get(sourceKey) !== integritySha256) {
          throw new Error(`legacy_m05_presentation_projection_failed:source_record_changed:${sourceKey}`);
        }
      }
      const target: LegacyM05PresentationTarget = {
        findExistingProjection: async (sourceKey) => {
          const map = await tx.legacyRecordMap.findFirst({
            where: {
              tenant_id: tenantId,
              source_system: input.sourceSystem,
              source_table: LEGACY_M05_PRESENTATION_SOURCE_TABLE,
              source_key: sourceKey,
              target_model: LEGACY_M05_PRESENTATION_TARGET_MODEL,
            },
            orderBy: { created_at: "asc" },
          });
          if (!map) return null;
          const presentation = await tx.impoundPresentation.findFirst({
            where: { tenant_id: tenantId, id: map.target_id },
            select: { id: true, legacy_payload_hash: true },
          });
          if (!presentation) {
            throw new Error(`legacy_m05_presentation_projection_failed:map_without_presentation:${sourceKey}`);
          }
          return { presentationId: presentation.id, payloadHash: presentation.legacy_payload_hash };
        },
        resolveCandidates: async ({ placa, dataSaida }) => {
          // (empresa, placa normalizada, data de saída) → exatamente um processo e uma liberação FOR_REPAIR com
          // prazo (art. 23 §1º). Sob RLS a organização é o tenant do lote: não há travessia (T-BD01).
          const dayStart = dataSaida === null ? null : new Date(`${dataSaida}T00:00:00.000Z`);
          const dayEnd = dayStart === null ? null : new Date(dayStart.getTime() + 86_400_000);
          const releases = await tx.impoundRelease.findMany({
            where: {
              tenant_id: tenantId,
              kind: "FOR_REPAIR",
              repair_deadline: { not: null },
              ...(dayStart !== null && dayEnd !== null ? { released_at: { gte: dayStart, lt: dayEnd } } : {}),
              process: { tenant_id: tenantId, vehicle_plate: { equals: placa, mode: "insensitive" } },
            },
            select: { id: true, process_id: true, repair_deadline: true },
            orderBy: { created_at: "asc" },
          });
          return releases.map((release) => ({
            processId: release.process_id,
            releaseId: release.id,
            dueAt: release.repair_deadline!,
          }));
        },
        persist: (row) => persistM05PresentationTx(tx, {
          tenantId, actor, row, sourceSystem: input.sourceSystem, importBatchId: input.importBatchId,
        }),
        hold: async (issue) => {
          await putM05PresentationIssueTx(tx, {
            tenantId,
            actor,
            importBatchId: input.importBatchId,
            issue,
          });
        },
      };
      const counters = await projectLegacyM05Presentations(
        {
          sourceSystem: input.sourceSystem,
          importBatchId: input.importBatchId,
          actorUserId: actor,
          records: archived.map((item) => ({
            id: item.id,
            sourceKey: item.source_key,
            payloadHash: item.integrity_sha256,
            payload: (item.payload ?? {}) as Record<string, unknown>,
          })),
        },
        target,
      );
      if (input.saveReconciliation !== false) {
        const report = reconcileLegacySnapshot({
          batchId: input.importBatchId,
          tables: counters.tables,
          money: [],
          fiscal: [],
          media: [],
          parity: [],
        });
        await saveLegacyReconciliationTx(tx, tenantId, actor, report);
      }
      return counters;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  /**
   * B-LEG-M09-01 — fundação de remoção e prestadores sob RLS. O executor (importers/m09.import.ts)
   * planeja e aplica; este alvo concreto grava com idempotência por origem+id legado (LegacyRecordMap)
   * e preserva o original íntegro no acervo antes de qualquer espera. Replay não duplica: o mapa
   * resolve o destino existente e o upsert do acervo mantém a cardinalidade por origem.
   */
  projectM09Foundation(
    tenantId: string,
    input: ProjectLegacyM09FoundationInput,
    lease?: LegacyImportLeaseIdentity,
  ): Promise<LegacyM09FoundationCounters> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      await this.guardLoad?.(tx, tenantId, input.importBatchId);
      if (lease) await lockAndAssertLegacyImportLease(tx, tenantId, lease);
      const sourceSystem = input.sourceSystem;
      const organizationMap = input.sourceOrganizationMap ?? {};
      const actor = input.actorUserId ?? null;
      const userByMotorista = new Map<string, string>();
      for (const row of input.userRows ?? []) {
        const usId = String(row.us_id ?? "").trim();
        const mtId = String(row.us_motorista ?? "").trim();
        if (usId && mtId && mtId !== "0") userByMotorista.set(mtId, usId);
      }

      const resolveMap = async (sourceTable: string, sourceKey: string, targetModel: string): Promise<string | null> => {
        const mapping = await tx.legacyRecordMap.findFirst({
          where: { tenant_id: tenantId, source_system: sourceSystem, source_table: sourceTable, source_key: sourceKey, target_model: targetModel },
          orderBy: { created_at: "asc" },
        });
        return mapping?.target_id ?? null;
      };
      const putMap: M09ProjectionTarget["putMap"] = async (mapInput) => {
        await tx.legacyRecordMap.upsert({
          where: {
            tenant_id_source_system_source_table_source_key_target_model_target_id: {
              tenant_id: tenantId,
              source_system: sourceSystem,
              source_table: mapInput.sourceTable,
              source_key: mapInput.sourceKey,
              target_model: mapInput.targetModel,
              target_id: mapInput.targetId,
            },
          },
          create: {
            tenant_id: tenantId,
            source_system: sourceSystem,
            source_table: mapInput.sourceTable,
            source_key: mapInput.sourceKey,
            source_key_normalized: normalizeLegacySourceKey(mapInput.sourceKey),
            target_model: mapInput.targetModel,
            target_id: mapInput.targetId,
            relation_type: mapInput.relationType,
            import_batch_id: input.importBatchId,
            created_by: actor,
            updated_by: actor,
          },
          update: {},
        });
      };

      const claimedBranches = new Set<string>();
      const ensureBranchClaim = async (branchId: string): Promise<void> => {
        if (claimedBranches.has(branchId)) return;
        await claimLegacyImportBranchForWrite(tx, tenantId, branchId);
        claimedBranches.add(branchId);
      };

      const target: M09ProjectionTarget = {
        resolveMap,
        putMap,
        archive: async (record) => {
          await assertNoStaleLegacyArchiveVersion(tx, tenantId, record.sourceTable);
          if (record.branchId) await ensureBranchClaim(record.branchId);
          const historical = await tx.historicalRecord.upsert({
            where: { tenant_id_source_table_source_key: { tenant_id: tenantId, source_table: record.sourceTable, source_key: record.sourceKey } },
            create: {
              tenant_id: tenantId,
              source_system: record.sourceSystem,
              source_table: record.sourceTable,
              source_key: record.sourceKey,
              record_class: record.recordClass,
              period_state: record.periodState,
              branch_id: record.branchId ?? null,
              business_date: record.businessDate,
              payload: record.payload as Prisma.InputJsonValue,
              payload_schema_version: record.payloadSchemaVersion,
              integrity_sha256: record.integritySha256,
              import_batch_id: input.importBatchId,
              created_by: actor,
              updated_by: actor,
            },
            update: {},
          });
          for (const map of record.recordMaps) {
            await tx.legacyRecordMap.upsert({
              where: {
                tenant_id_source_system_source_table_source_key_target_model_target_id: {
                  tenant_id: tenantId,
                  source_system: sourceSystem,
                  source_table: map.sourceTable,
                  source_key: map.sourceKey,
                  target_model: LEGACY_HISTORICAL_RECORD_TARGET_MODEL,
                  target_id: historical.id,
                },
              },
              create: {
                tenant_id: tenantId,
                source_system: sourceSystem,
                source_table: map.sourceTable,
                source_key: map.sourceKey,
                source_key_normalized: normalizeLegacySourceKey(map.sourceKey),
                target_model: LEGACY_HISTORICAL_RECORD_TARGET_MODEL,
                target_id: historical.id,
                relation_type: map.relationType,
                import_batch_id: input.importBatchId,
                created_by: actor,
                updated_by: actor,
              },
              update: {},
            });
          }
        },
        hold: async (issue) => {
          await tx.legacyImportIssue.upsert({
            where: {
              tenant_id_import_batch_id_source_table_source_key_ref_issue_code: {
                tenant_id: tenantId,
                import_batch_id: input.importBatchId,
                source_table: issue.sourceTable,
                source_key_ref: issue.sourceKeyRef,
                issue_code: issue.issueCode,
              },
            },
            create: {
              tenant_id: tenantId,
              import_batch_id: input.importBatchId,
              source_table: issue.sourceTable,
              source_key_ref: issue.sourceKeyRef,
              issue_code: issue.issueCode,
              severity: issue.severity,
              reason: issue.reason,
              created_by: actor,
              updated_by: actor,
            },
            update: {},
          });
        },
        resolveCallYardHold: async (sourceKeyRef) => {
          if (!actor) return;
          const resolved = await tx.legacyImportIssue.updateManyAndReturn({
            where: {
              tenant_id: tenantId,
              source_table: "atendimento",
              source_key_ref: sourceKeyRef,
              issue_code: "ORPHAN_PARENT",
              reason: M09_CALL_WITHOUT_YARD_REASON,
              state: "open",
            },
            data: { state: "resolved", resolution_note: "Ordem de serviço vinculada após a resolução do pátio.", resolved_at: new Date(), resolved_by: actor, updated_by: actor },
            select: { id: true },
          });
          for (const { id } of resolved) {
            await tx.auditLog.create({ data: {
              tenant_id: tenantId, actor_user_id: actor, action: "legacy_import.issue.decided",
              entity: "legacy_import_issue", entity_id: id,
              metadata: { issue_code: "ORPHAN_PARENT", previous_state: "open", next_state: "resolved" },
            } });
          }
        },
        resolveSupplierId: (sourceKey) => resolveMap("auto_socorro", sourceKey, "Supplier"),
        resolveYardId: (sourceKey) => resolveMap("patios", sourceKey, "Yard"),
        resolveYardActive: async (yardId) => {
          const yard = await tx.yard.findFirst({ where: { tenant_id: tenantId, id: yardId }, select: { active: true } });
          return yard?.active ?? false;
        },
        resolveBranchId: async (code) => {
          const branchId = organizationMap[code];
          if (!branchId) return null;
          const branch = await tx.branch.findFirst({ where: { tenant_id: tenantId, id: branchId }, select: { id: true } });
          return branch?.id ?? null;
        },
        resolveCityName: async (sourceKey) => {
          const id = await resolveMap("cidades", sourceKey, "GeographicCode");
          if (!id) return null;
          const city = await tx.geographicCode.findFirst({ where: { id }, select: { name: true } });
          return city?.name ?? null;
        },
        resolveAuthorityUnit: async (sourceTable, sourceKey) => {
          const id = await resolveMap(sourceTable, sourceKey, "AuthorityUnit");
          if (!id) return null;
          return tx.authorityUnit.findFirst({ where: { tenant_id: tenantId, id }, select: { id: true, name: true } });
        },
        ensureAuthorityUnit: async (unitInput) => {
          const existingId = await resolveMap(unitInput.sourceTable, unitInput.sourceKey, "AuthorityUnit");
          const data = {
            kind: unitInput.kind,
            name: unitInput.name,
            parent_unit_id: unitInput.parentUnitId,
            default_yard_id: unitInput.defaultYardId,
            is_active: unitInput.isActive,
            updated_by: actor,
          };
          if (existingId) {
            // O pátio que alguém pôs na unidade para resolver a espera fica: o sistema antigo só o traz na UOP.
            const { default_yard_id: importedYardId, ...fields } = data;
            const updated = await tx.authorityUnit.update({
              where: { tenant_id_id: { tenant_id: tenantId, id: existingId } },
              data: importedYardId ? data : fields,
            });
            if (importedYardId) await ensureDefaultYardLink(tx, tenantId, updated.id, importedYardId, actor);
            return { id: updated.id };
          }
          const created = await tx.authorityUnit.create({ data: { tenant_id: tenantId, ...data, created_by: actor } });
          if (unitInput.defaultYardId) await ensureDefaultYardLink(tx, tenantId, created.id, unitInput.defaultYardId, actor);
          return { id: created.id };
        },
        ensureProviderVehicle: async (vehicleInput) => {
          const existingId = await resolveMap("reboques", vehicleInput.sourceKey, "ProviderVehicle");
          // B-LEG-M09-01 — o legado pode trazer a MESMA placa em mais de um reboque (linha repetida na virada).
          // Essa linha fica FORA da trava única parcial (plate_duplicate_exempt): o índice (tenant_id, plate) só
          // vigora entre não-isentas, então a repetição não quebra a carga nem esconde o cadastro novo.
          const samePlate = await tx.providerVehicle.findMany({
            where: { tenant_id: tenantId, plate: vehicleInput.plate },
            select: { id: true },
          });
          const dataExempt = samePlate.some((row) => row.id !== existingId);
          if (vehicleInput.branchId) await ensureBranchClaim(vehicleInput.branchId);
          const data = {
            plate: vehicleInput.plate,
            kind: vehicleInput.kind,
            branch_id: vehicleInput.branchId,
            supplier_id: vehicleInput.supplierId,
            is_active: vehicleInput.isActive,
            updated_by: actor,
            ...(dataExempt ? { plate_duplicate_exempt: true } : {}),
          };
          if (existingId) {
            const updated = await tx.providerVehicle.update({ where: { tenant_id_id: { tenant_id: tenantId, id: existingId } }, data });
            return { id: updated.id };
          }
          const created = await tx.providerVehicle.create({ data: { tenant_id: tenantId, ...data, created_by: actor } });
          return { id: created.id };
        },
        findProviderVehicleIdsByPlate: async (plate) => {
          const rows = await tx.providerVehicle.findMany({ where: { tenant_id: tenantId, plate }, select: { id: true } });
          return rows.map((row) => row.id);
        },
        setProviderVehicleAuthorization: async (providerVehicleId, authorizedUntil) => {
          await tx.providerVehicle.update({
            where: { tenant_id_id: { tenant_id: tenantId, id: providerVehicleId } },
            data: { authorized_until: authorizedUntil, updated_by: actor },
          });
        },
        listProviderVehiclesAuthorizedBy: async (sourceKey) => {
          const maps = await tx.legacyRecordMap.findMany({
            where: {
              tenant_id: tenantId, source_system: sourceSystem, source_table: "veiculos_autorizados", source_key: sourceKey,
              OR: [{ target_model: "ProviderVehicle" }, { target_model: { startsWith: AUTHORIZATION_GRANT_MODEL_PREFIX } }],
            },
            select: { target_id: true, target_model: true },
          });
          const vehicles = await tx.providerVehicle.findMany({
            where: { tenant_id: tenantId, id: { in: [...new Set(maps.map((map) => map.target_id))] } },
            select: { id: true, authorized_until: true },
          });
          return vehicles.map((vehicle) => ({
            providerVehicleId: vehicle.id,
            authorizedUntil: vehicle.authorized_until,
            targetModels: maps.filter((map) => map.target_id === vehicle.id).map((map) => map.target_model),
          }));
        },
        resolveMotoristaUserId: async (sourceKey) => {
          const usId = userByMotorista.get(sourceKey);
          if (!usId) return null;
          return resolveMap("usuarios", usId, "User");
        },
        resolveTowDriverYard: async (userId) => {
          if (!userId) return null;
          const reach = await readEffectiveReachInTx(tx, { tenantId, userId });
          return !reach.organizationWide && reach.yardIds.size === 1 ? [...reach.yardIds][0]! : null;
        },
        confirmTowDriverYard: async (yardId) => {
          if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(yardId)) return false;
          const yard = await tx.yard.findFirst({ where: { tenant_id: tenantId, id: yardId }, select: { id: true } });
          return yard !== null;
        },
        resolveTowDriverName: async (sourceKey) => {
          const partyId = await resolveMap("motoristas", sourceKey, "Party");
          if (!partyId) return null;
          const party = await tx.party.findFirst({ where: { tenant_id: tenantId, id: partyId }, select: { display_name: true } });
          return party?.display_name?.trim().slice(0, 160) || null;
        },
        ensureTowDriver: async (driverInput) => {
          const existingId = await resolveMap("motoristas", driverInput.sourceKey, "TowDriver");
          if (driverInput.branchId) await ensureBranchClaim(driverInput.branchId);
          if (existingId) {
            // Repetir a carga só preenche o que está VAZIO, no próprio UPDATE (sem ler e depois gravar): a
            // correção confirmada pela equipe, mesmo no meio da carga, fica. A carga desativa o que o legado
            // apagou, mas nunca reativa quem a equipe desativou.
            const fill = async (where: Prisma.TowDriverWhereInput, data: Prisma.TowDriverUncheckedUpdateManyInput) => {
              await tx.towDriver.updateMany({ where: { tenant_id: tenantId, id: existingId, ...where }, data: { ...data, updated_by: actor } });
            };
            const { fullName, yardId, supplierId, branchId, usualVehicleId, userId } = driverInput;
            if (fullName) await fill({ full_name: null }, { full_name: fullName });
            if (yardId) await fill({ yard_id: null }, { yard_id: yardId });
            await fill({ supplier_id: null }, { supplier_id: supplierId });
            if (branchId) await fill({ branch_id: null }, { branch_id: branchId });
            if (usualVehicleId) await fill({ usual_vehicle_id: null }, { usual_vehicle_id: usualVehicleId });
            if (userId) await fill({ user_id: null }, { user_id: userId });
            if (!driverInput.isActive) await fill({ is_active: true }, { is_active: false });
            return { id: existingId };
          }
          const created = await tx.towDriver.create({
            data: {
              tenant_id: tenantId,
              branch_id: driverInput.branchId,
              supplier_id: driverInput.supplierId,
              full_name: driverInput.fullName,
              yard_id: driverInput.yardId,
              usual_vehicle_id: driverInput.usualVehicleId,
              user_id: driverInput.userId,
              is_active: driverInput.isActive,
              created_by: actor,
              updated_by: actor,
            },
          });
          return { id: created.id };
        },
        ensureAuthorityCredential: async (credentialInput) => {
          const [yard] = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT y.id FROM authority_units u
            JOIN yards y ON y.tenant_id = u.tenant_id AND y.id = u.default_yard_id
            WHERE u.tenant_id = ${tenantId}::uuid AND u.id = ${credentialInput.authorityUnitId}::uuid
              AND u.is_active AND y.active
            FOR SHARE OF u, y
          `;
          if (!yard) return null;
          await ensureDefaultYardLink(tx, tenantId, credentialInput.authorityUnitId, yard.id, actor);
          const existingId = await resolveMap("autoridades", credentialInput.sourceKey, "AuthorityCredential");
          if (existingId) {
            // Replay: atualiza só o cadastro; NUNCA rotaciona senha nem reabre credencial suspensa.
            const updated = await tx.authorityCredential.update({
              where: { tenant_id_id: { tenant_id: tenantId, id: existingId } },
              data: {
                agent_name: credentialInput.agentName,
                registration_number: credentialInput.registrationNumber,
                functional_card: credentialInput.functionalCard,
                authority_unit_id: credentialInput.authorityUnitId,
              },
            });
            return { id: updated.id };
          }
          const created = await tx.authorityCredential.create({
            data: {
              tenant_id: tenantId,
              username: credentialInput.username,
              authority_name: credentialInput.authorityName,
              agent_name: credentialInput.agentName,
              registration_number: credentialInput.registrationNumber,
              functional_card: credentialInput.functionalCard,
              authority_unit_id: credentialInput.authorityUnitId,
              password_hash: credentialInput.passwordHash,
              status: credentialInput.status,
              created_by: actor,
            },
          });
          return { id: created.id };
        },
        resolveUnitYard: async (unitId) => {
          const unit = await tx.authorityUnit.findFirst({
            where: { tenant_id: tenantId, id: unitId },
            select: { default_yard: { select: { id: true, active: true } } },
          });
          return unit?.default_yard ?? null;
        },
        ensureRemovalCall: async ({ call, authorityUnitId, yardId, driverUserId, cityName }) => {
          const existingId = await resolveMap("atendimento", call.sourceKey, "WorkOrder");
          if (existingId) {
            const eventId = await resolveMap("atendimento", call.sourceKey, "FieldDispatchEvent");
            const workOrder = await tx.workOrder.findUnique({
              where: { tenant_id_id: { tenant_id: tenantId, id: existingId } },
              select: { yard_id: true },
            });
            return { workOrderId: existingId, dispatchEventId: eventId, yardId: workOrder?.yard_id ?? null };
          }
          const workOrder = await tx.workOrder.create({
            data: {
              tenant_id: tenantId,
              code: call.code,
              title: "Chamado de remoção",
              status: call.status,
              service_address: call.address,
              service_city: cityName,
              service_latitude: call.latitude,
              service_longitude: call.longitude,
              removal_reason: call.removalReason,
              occurrence_type: call.occurrenceType,
              removal_requested_at: call.requestedAt,
              tow_km_to_delivery: call.kmToDelivery,
              authority_unit_id: authorityUnitId,
              yard_id: yardId,
              created_by: actor,
              updated_by: actor,
            },
          });
          let dispatchEventId: string | null = null;
          const position = call.driverPosition;
          const hasPosition = [position.latitude, position.longitude, position.latitudeAtual, position.longitudeAtual, position.kmAteChegada].some((value) => value !== null);
          // FieldDispatch exige conta de usuário (FK NOT NULL): sem conta resolvida por id, a posição
          // permanece no acervo e o chamado segue sem despacho (§3.2 "onde o contrato já couber").
          if (driverUserId && hasPosition) {
            const dispatch = await tx.fieldDispatch.create({
              data: {
                tenant_id: tenantId,
                work_order_id: workOrder.id,
                operator_user_id: driverUserId,
                status: dispatchStatusForCall(call.status),
                metadata: {},
                created_by: actor,
                updated_by: actor,
              },
            });
            const event = await tx.fieldDispatchEvent.create({
              data: {
                tenant_id: tenantId,
                dispatch_id: dispatch.id,
                work_order_id: workOrder.id,
                event_type: "field_dispatch_created",
                message: "Despacho criado na importação; posição do motorista do sistema antigo no metadata.",
                metadata: {
                  latitude: position.latitude,
                  longitude: position.longitude,
                  latitude_atual: position.latitudeAtual,
                  longitude_atual: position.longitudeAtual,
                  km_ate_chegada: position.kmAteChegada,
                  source_table: "atendimento",
                  source_key: call.sourceKey,
                },
                actor_user_id: driverUserId,
              },
            });
            dispatchEventId = event.id;
          }
          return { workOrderId: workOrder.id, dispatchEventId, yardId: workOrder.yard_id };
        },
        resolveVeiculoWorkOrderId: (sourceKey) => resolveMap("veiculos", sourceKey, "WorkOrder"),
        applyVeiculoCallFields: async (workOrderId, fields) => {
          const data: Prisma.WorkOrderUncheckedUpdateInput = { updated_by: actor };
          if (fields.removalReason !== null) data.removal_reason = fields.removalReason;
          if (fields.originCity !== null) data.service_city = fields.originCity;
          if (fields.destinationCity !== null) data.destination_city = fields.destinationCity;
          if (fields.originState !== null) data.service_state = fields.originState;
          if (fields.destinationState !== null) data.destination_state = fields.destinationState;
          await tx.workOrder.update({ where: { tenant_id_id: { tenant_id: tenantId, id: workOrderId } }, data });
        },
      };

      return applyLegacyM09Foundation({ ...input, target });
    });
  }

  projectM02Inspections(
    tenantId: string,
    input: ProjectLegacyM02InspectionsInput,
    lease?: LegacyImportLeaseIdentity,
  ): Promise<LegacyM02InspectionCounters> {
    return applyLegacyM02Inspections(this.m02Client(tenantId, lease), tenantId, input);
  }

  private m02Client(tenantId: string, lease?: LegacyImportLeaseIdentity): PrismaClient {
    if (!lease && this.guardLoad) throw new Error("cutover_in_progress");
    if (!lease) return this.client as PrismaClient;
    // Fachada M02: `applyLegacyM02Inspections` abre `withTenantRls` (que chama `client.$transaction`),
    // então interceptar `$transaction` reinsere o fence da lease DENTRO da mesma transação.
    const fencedClient = {
      $transaction: (work: (tx: Prisma.TransactionClient) => Promise<unknown>): Promise<unknown> =>
        this.client.$transaction(async (tx) => {
          await setTenantRlsContext(tx, tenantId);
          await this.guardLoad?.(tx, tenantId, lease.batchId);
          await lockAndAssertLegacyImportLease(tx, tenantId, lease);
          return work(tx);
        }),
    };
    return fencedClient as unknown as PrismaClient;
  }

  readTenantModules(tenantId: string): Promise<readonly string[]> {
    return this.client.tenant
      .findUnique({ where: { id: tenantId }, select: { modules: true } })
      .then((tenant) => tenant?.modules ?? []);
  }

  async projectM08People(tenantId: string, input: ProjectLegacyM08PeopleInput, lease: LegacyImportLeaseIdentity) {
    const target = await this.m08PeopleTarget(tenantId, input, lease);
    const result = await applyLegacyM08People({ ...input, actorUserId: input.actor.userId, mode: "primary-pass", target });
    const buyerAuctionExited = Object.values(result.byOrganization).reduce((total, metrics) =>
      total + (metrics.byReason[LEGACY_M08_BUYER_AUCTION_EXITED_REPORT] ?? 0), 0);
    await this.confirmM08Pass(tenantId, input.actor.userId, lease, {
      ...result.counters, ...(buyerAuctionExited > 0 ? { buyerAuctionExited } : {}),
    });
    return result;
  }

  async linkM08ProcessRoles(
    tenantId: string, input: ProjectLegacyM08PeopleInput & { readonly plan: LegacyM01LinkPlan }, lease: LegacyImportLeaseIdentity,
  ) {
    const target = await this.m08PeopleTarget(tenantId, input, lease);
    const result = await persistM08ProcessRoles(input, target);
    await this.confirmM08Pass(tenantId, input.actor.userId, lease, { links: result.linked });
    return result;
  }

  private confirmM08Pass(
    tenantId: string, actorUserId: string, lease: LegacyImportLeaseIdentity,
    progress: Omit<LegacyM08Checkpoint, "links"> | Pick<LegacyM08Checkpoint, "links">,
  ): Promise<void> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      await this.guardLoad?.(tx, tenantId, lease.batchId);
      await lockAndAssertLegacyImportLease(tx, tenantId, lease);
      const batch = await requireLockedLegacyImportBatch(tx, tenantId, lease.batchId);
      const checkpoint = batch.checkpoint && typeof batch.checkpoint === "object" && !Array.isArray(batch.checkpoint)
        ? batch.checkpoint : {};
      const previous = readM08Checkpoint(checkpoint);
      let m08: LegacyM08Checkpoint;
      if ("links" in progress) {
        if (!previous) throw new Error("legacy_m08_primary_checkpoint_missing");
        m08 = { ...previous, links: progress.links };
      } else {
        m08 = { ...progress, links: previous?.links ?? 0 };
      }
      const delta = m08CounterDelta(m08, previous);
      await tx.legacyImportBatch.update({
        where: { tenant_id_id: { tenant_id: tenantId, id: lease.batchId } },
        data: {
          checkpoint: { ...checkpoint, m08 },
          rows_read: { increment: delta.rowsRead },
          rows_written: { increment: delta.rowsWritten },
          rows_held: { increment: delta.rowsHeld },
          rows_skipped_structure_only: { increment: delta.rowsSkippedStructureOnly },
          updated_by: actorUserId,
        },
      });
      await lockAndAssertLegacyImportLease(tx, tenantId, lease);
    });
  }

  private m08PeopleTarget(tenantId: string, input: ProjectLegacyM08PeopleInput, lease: LegacyImportLeaseIdentity) {
    if (tenantId !== input.actor.tenantId) throw new Error("legacy_m08_actor_tenant_mismatch");
    if (input.sourceSystem !== "patio_legacy") throw new Error("legacy_m08_source_invalid");
    return createPrismaM08PeopleTarget(this.client, {
      actor: input.actor, importBatchId: input.importBatchId, lease,
      accessScopeReader: new RlsUserAccessScopeRepository(this.client), guardLoad: this.guardLoad,
    });
  }

  projectM01Processes(
    tenantId: string,
    input: ProjectLegacyM01ProcessesInput,
    lease: LegacyImportLeaseIdentity,
    onLinkPlan?: (plan: LegacyM01LinkPlan) => void,
  ): Promise<LegacyM01ProjectionCounters> {
    return applyLegacyM01Projection(this.client, tenantId, input, lease, this.legacySaleWriter, onLinkPlan, this.guardLoad);
  }

  listRecordMapsByNormalizedSource(
    tenantId: string,
    sourceSystem: string,
    sourceTable: string,
    searchKey: string,
  ): Promise<readonly LegacyRecordMap[]> {
    return withTenantRls(this.client, tenantId, (tx) =>
      tx.legacyRecordMap.findMany({
        where: {
          tenant_id: tenantId,
          source_system: sourceSystem,
          source_table: sourceTable,
          source_key_normalized: normalizeLegacySourceKey(searchKey),
        },
        orderBy: [{ source_key: "asc" }, { target_model: "asc" }, { target_id: "asc" }],
      }),
    );
  }
}

/** Adaptador tenant-scoped da persistência de mídia do M14 (B-LEG-M02-15b, C3.5). Mesmo padrão
 * `withTenantRls` do repositório. Toda escrita entra pela porta única de `historical_attachments`
 * (`historical-attachment-origin.ts`): UMA linha por origem. `storeAttachment` grava a linha `stored` do
 * arquivo encerrado; `storePendingSignature` completa no lugar a linha pendente da 15a;
 * `reservePendingPiece`/`markPieceStored` (R6/E7) separam a reserva confirmada do armazenamento. */
export class PrismaLegacyMediaPersistence implements LegacyMediaPersistence {
  constructor(private readonly client: PrismaClient) {}

  storeAttachment(input: Parameters<LegacyMediaPersistence["storeAttachment"]>[0]): Promise<{ readonly id: string }> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      const persisted = await persistStoredPieceOnTx(tx, input);
      return { id: persisted.id };
    });
  }

  storePendingSignature(
    input: Parameters<NonNullable<LegacyMediaPersistence["storePendingSignature"]>>[0],
  ): Promise<{ readonly id: string; readonly replayed: boolean }> {
    return withTenantRls(this.client, input.tenantId, (tx) => persistPendingSignatureOnTx(tx, input));
  }

  reservePendingPiece(
    input: Parameters<NonNullable<LegacyMediaPersistence["reservePendingPiece"]>>[0],
  ): ReturnType<NonNullable<LegacyMediaPersistence["reservePendingPiece"]>> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      const reserved = await reservePendingPieceOnTx(tx, { ...input, importBatchId: input.importBatchId });
      if (reserved.outcome === "hash_divergence" || reserved.outcome === "key_divergence" || reserved.outcome === "placement_divergence") {
        throw new LegacyMediaIngestError(reserved.outcome === "hash_divergence" ? "source_record_changed" : reserved.outcome);
      }
      return {
        id: reserved.id,
        status: reserved.status === "stored" ? ("stored" as const) : ("pending_ingestion" as const),
        storageKey: reserved.storageKey ?? input.objectKey,
        checksumSha256: reserved.checksumSha256 ?? input.checksumSha256,
      };
    });
  }

  markPieceStored(
    input: Parameters<NonNullable<LegacyMediaPersistence["markPieceStored"]>>[0],
  ): ReturnType<NonNullable<LegacyMediaPersistence["markPieceStored"]>> {
    return withTenantRls(this.client, input.tenantId, (tx) => markPieceStoredOnTx(tx, input));
  }
}

type PersistStoredPieceInput = {
  readonly tenantId: string;
  readonly historicalRecordId: string;
  readonly sourceTable: string;
  readonly sourceColumn: string;
  readonly kind: string;
  readonly storageProvider: "local" | "s3";
  readonly storageKey: string;
  readonly checksumSha256: string;
  readonly sizeBytes: bigint;
  readonly manifestRef: string;
  readonly importBatchId: string;
  readonly integrityVerifiedAt: Date;
  readonly contentCheckApprovedAt: Date;
  readonly actorUserId?: string | null;
};

/** Portas #6 e #7: a linha da origem é travada pela porta única; `stored` com o mesmo hash é replay. */
async function persistStoredPieceOnTx(
  tx: Prisma.TransactionClient,
  input: PersistStoredPieceInput,
): Promise<{ readonly id: string; readonly replayed: boolean }> {
  const origin = await resolveHistoricalAttachmentOrigin(tx, input.tenantId, {
    historicalRecordId: input.historicalRecordId,
    sourceTable: input.sourceTable,
    sourceColumn: input.sourceColumn,
    kind: input.kind,
  });
  const locked = await lockHistoricalAttachmentByOrigin(tx, origin, {
    historicalRecordId: input.historicalRecordId,
    stage: null,
    position: null,
    status: "pending_ingestion",
    kind: input.kind,
    manifestRef: input.manifestRef,
    importBatchId: input.importBatchId,
    actorUserId: input.actorUserId ?? null,
    contentType: null,
  });
  if (decideStoredOutcome(locked, input.checksumSha256) === "replayed") return { id: locked.id, replayed: true };
  if (locked.status === "stored") throw new LegacyMediaIngestError("source_record_changed");
  await markHistoricalAttachmentStored(tx, input.tenantId, locked.id, {
    kind: input.kind,
    storageProvider: input.storageProvider,
    storageKey: input.storageKey,
    checksumSha256: input.checksumSha256,
    sizeBytes: input.sizeBytes,
    contentType: null,
    integrityVerifiedAt: input.integrityVerifiedAt,
    contentCheckApprovedAt: input.contentCheckApprovedAt,
    manifestRef: input.manifestRef,
    importBatchId: input.importBatchId,
    actorUserId: input.actorUserId ?? null,
  });
  return { id: locked.id, replayed: false };
}

export async function persistPendingSignatureOnTx(
  tx: Prisma.TransactionClient,
  input: {
    readonly tenantId: string;
    readonly historicalRecordId: string;
    readonly sourceTable: string;
    readonly sourceColumn: string;
    readonly kind: "photo" | "signature";
    readonly storageProvider: "local" | "s3";
    readonly storageKey: string;
    readonly checksumSha256: string;
    readonly sizeBytes: bigint;
    readonly manifestRef: string;
    readonly importBatchId: string;
    readonly integrityVerifiedAt: Date;
    readonly contentCheckApprovedAt: Date;
    readonly actorUserId?: string | null;
  },
): Promise<{ readonly id: string; readonly replayed: boolean }> {
  // Finaliza `signature` ou `photo` na MESMA linha da origem (papel `signature`), sem segunda linha da coluna.
  return persistStoredPieceOnTx(tx, input);
}

function dispatchStatusForCall(status: string): string {
  switch (status) {
    case "on_route":
      return "on_route";
    case "on_site":
      return "arrived";
    case "in_progress":
      return "in_service";
    case "completed":
      return "completed";
    case "accepted":
      return "accepted";
    default:
      return "assigned";
  }
}

function assertIdentity(input: CreateLegacyImportBatchInput): void {
  assertNonBlank(input.sourceSnapshot, "source_snapshot_required", true);
  assertNonBlank(input.extractorVersion, "extractor_version_required", true);
  assertNonBlank(input.transformerVersion, "transformer_version_required", true);
  assertNonBlank(input.dictionaryVersion, "dictionary_version_required", true);
}

function assertBatchIdentity(
  batch: LegacyImportBatch,
  input: Pick<CreateLegacyImportBatchInput, "sourceSnapshot" | "extractorVersion" | "transformerVersion" | "dictionaryVersion" | "scope">,
): void {
  if (
    batch.source_snapshot !== input.sourceSnapshot ||
    batch.extractor_version !== input.extractorVersion ||
    batch.transformer_version !== input.transformerVersion ||
    batch.dictionary_version !== input.dictionaryVersion ||
    batch.scope !== input.scope
  ) {
    throw new LegacyImportError(
      "legacy_import_checkpoint_identity_mismatch",
      "snapshot_or_version_or_scope_changed",
    );
  }
}

function assertCounters(input: Pick<ResumeLegacyImportBatchInput, "counters">): void {
  const counters = Object.values(input.counters);
  if (counters.some((value) => value < 0n)) {
    throw new LegacyImportError("invalid_legacy_import_input", "negative_counter");
  }
}

function assertNonBlank(value: string, reason: string, trim: boolean): void {
  if ((trim ? value.trim() : value).length === 0) {
    throw new LegacyImportError("invalid_legacy_import_input", reason);
  }
}

// M05 sob RepeatableRead: só a falha de serialização, que o banco manda resolver repetindo a transação inteira, repete.
// Lease perdida, erro de domínio e qualquer outro erro sobem na primeira vez; no teto, sobe a última falha.
const LEGACY_M05_SERIALIZATION_RETRY_LIMIT = 5;
const SERIALIZATION_CODES: ReadonlySet<string> = new Set(["P2034", "40001", "40P01"]);

async function retryLegacyM05Serialization<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      if (attempt >= LEGACY_M05_SERIALIZATION_RETRY_LIMIT || !isLegacyM05SerializationFailure(error)) throw error;
    }
  }
}

// Com o adaptador de driver, o código do Postgres chega aninhado (`P2010` → `meta.driverAdapterError.cause`); sem ele,
// como `P2034`. A busca olha só campos estruturados, nunca a mensagem.
function isLegacyM05SerializationFailure(error: unknown, depth = 0): boolean {
  if (depth > 6 || typeof error !== "object" || error === null) return false;
  const record = error as Record<string, unknown>;
  // O encerramento da transação prevalece sobre os diagnósticos internos do driver.
  if (record.code === "P2028") return false;
  for (const key of ["code", "originalCode"]) {
    const value = record[key];
    if (typeof value === "string" && SERIALIZATION_CODES.has(value)) return true;
  }
  if (record.kind === "TransactionWriteConflict") return true;
  return ["meta", "driverAdapterError", "cause"].some((key) => isLegacyM05SerializationFailure(record[key], depth + 1));
}

/** Fence do M05: com lease, confirma e prende o dono antes de qualquer leitura ou escrita de domínio, a cada tentativa. */
async function assertLegacyM05LeaseBeforeProjection(
  tx: Prisma.TransactionClient,
  tenantId: string,
  lease: LegacyImportLeaseIdentity | undefined,
): Promise<void> {
  if (lease) await lockAndAssertLegacyImportLease(tx, tenantId, lease);
}

async function acquireLeaseOnTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  batchId: string,
): Promise<LegacyImportLeaseIdentity> {
  const ownerToken = randomUUID();
  const rows = await tx.$queryRaw<
    ReadonlyArray<{
      readonly import_batch_id: string;
      readonly owner_token: string;
      readonly generation: bigint;
    }>
  >`
    WITH now_ts AS (SELECT clock_timestamp() AS t)
    INSERT INTO legacy_import_tenant_leases
      (tenant_id, import_batch_id, owner_token, generation, acquired_at, heartbeat_at, expires_at, updated_at)
    SELECT
      ${tenantId}::uuid,
      ${batchId}::uuid,
      ${ownerToken}::uuid,
      1::bigint,
      now_ts.t,
      now_ts.t,
      now_ts.t + make_interval(secs => ${LEGACY_IMPORT_LEASE_SECONDS}),
      now_ts.t
    FROM now_ts
    ON CONFLICT (tenant_id) DO UPDATE SET
      import_batch_id = EXCLUDED.import_batch_id,
      owner_token = EXCLUDED.owner_token,
      generation = legacy_import_tenant_leases.generation + 1,
      acquired_at = EXCLUDED.acquired_at,
      heartbeat_at = EXCLUDED.heartbeat_at,
      expires_at = EXCLUDED.expires_at,
      updated_at = EXCLUDED.updated_at
    WHERE legacy_import_tenant_leases.import_batch_id = EXCLUDED.import_batch_id
      AND legacy_import_tenant_leases.expires_at <= clock_timestamp()
    RETURNING import_batch_id, owner_token, generation
  `;
  const row = rows[0];
  if (!row) {
    throw new LegacyImportInProgressError();
  }
  return { batchId: row.import_batch_id, ownerToken: row.owner_token, generation: row.generation };
}

async function releaseLeaseOnTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  lease: LegacyImportLeaseIdentity,
): Promise<void> {
  await tx.$executeRaw`
    DELETE FROM legacy_import_tenant_leases
    WHERE tenant_id = ${tenantId}::uuid
      AND import_batch_id = ${lease.batchId}::uuid
      AND owner_token = ${lease.ownerToken}::uuid
      AND generation = ${lease.generation}
  `;
}


/** B-LEG-M05-08b — entrada do único escritor físico da obrigação importada (E15/A15.1). */
export type M05PresentationPersistInput = {
  readonly tenantId: string;
  readonly actor: string | null;
  readonly sourceSystem: string;
  readonly importBatchId: string;
  readonly row: LegacyM05PresentationProjection;
};

/**
 * Escritor da obrigação, da versão e do mapa de veiculos_apresentar (E15).
 * O ator do lote identifica a operação de importação, sem assinar os atos históricos.
 */
async function persistM05PresentationTx(
  tx: Prisma.TransactionClient,
  projection: M05PresentationPersistInput,
): Promise<{ presentationId: string }> {
  const { tenantId, actor, row, sourceSystem, importBatchId } = projection;
  const { id: presentationId } = await tx.impoundPresentation.create({
    data: {
      tenant_id: tenantId,
      process_id: row.processId,
      release_id: row.releaseId,
      due_at: row.dueAt,
      origin: row.origin,
      legacy_source_key: row.sourceKey,
      legacy_payload_hash: row.payloadHash,
      created_by: actor,
      updated_by: actor,
    },
    select: { id: true },
  });
  const closure = row.state === "open" ? null : row.state === "presented" ? "PRESENTED" : "VOIDED";
  const payload = row.payload as Prisma.InputJsonObject;
  const { id: versionId } = await tx.impoundPresentationVersion.create({
    data: {
      tenant_id: tenantId,
      presentation_id: presentationId,
      process_id: row.processId,
      version: 1,
      kind: row.origin,
      previous_due_at: row.dueAt,
      due_at: row.dueAt,
      snapshot: {
        historicalRecordId: row.historicalRecordId,
        sourceSystem,
        sourceTable: row.sourceTable,
        legacySourceKey: row.sourceKey,
        legacyPayloadHash: row.payloadHash,
        origin: row.origin,
        originLabel: row.originLabel,
        state: row.state,
        closure,
        presentedAt: row.presentedAt?.toISOString() ?? null,
        voidedAt: row.voidedAt?.toISOString() ?? null,
        notified: row.notified,
        notifiedAt: null,
        noticeProofId: null,
        vehiclePlate: payload.ve_veic_placa ?? null,
        vehicleBrand: payload.ve_veic_marca ?? null,
        vehicleModel: payload.ve_veic_modelo ?? null,
        vehicleColor: payload.ve_veic_cor ?? null,
        vehicleChassis: payload.ve_veic_chassi ?? null,
        vehicleRenavam: payload.ve_veic_renavan ?? null,
        ownerName: payload.ve_prop_nome ?? null,
        ownerDocument: payload.ve_prop_cpfcnpj ?? null,
        ownerCnh: payload.ve_prop_cnh ?? null,
        ownerPhone: payload.ve_prop_fone ?? null,
        ownerPostalCode: payload.ve_prop_cep ?? null,
        ownerStreet: payload.ve_prop_end ?? null,
        ownerNumber: payload.ve_prop_end_num ?? null,
        ownerComplement: payload.ve_prop_end_compl ?? null,
        ownerNeighborhood: payload.ve_prop_bairro ?? null,
        ownerCity: payload.ve_prop_cidade ?? null,
        ownerState: payload.ve_prop_uf ?? null,
        repair: payload.ve_reparo ?? null,
        note: payload.ve_obs ?? null,
        releasedAt: row.historicalDates.releasedAt,
        dueAt: row.dueAt.toISOString(),
        historicalDates: row.historicalDates,
        payload,
      },
    },
    select: { id: true },
  });
  if (closure !== null || row.notified) {
    await tx.impoundPresentation.update({
      where: { tenant_id_id: { tenant_id: tenantId, id: presentationId } },
      data: {
        legacy_closure_version_id: closure === null ? null : versionId,
        legacy_notice_version_id: row.notified ? versionId : null,
        presented_at: row.presentedAt,
        voided_at: row.voidedAt,
      },
    });
  }
  const mapKey = {
    tenant_id: tenantId,
    source_system: sourceSystem,
    source_table: row.sourceTable,
    source_key: row.sourceKey,
    target_model: LEGACY_M05_PRESENTATION_TARGET_MODEL,
    target_id: presentationId,
  };
  await tx.legacyRecordMap.upsert({
    where: { tenant_id_source_system_source_table_source_key_target_model_target_id: mapKey },
    create: {
      ...mapKey,
      source_key_normalized: normalizeLegacySourceKey(row.sourceKey),
      relation_type: "1:1",
      import_batch_id: importBatchId,
      created_by: actor,
      updated_by: actor,
    },
    update: {},
  });
  return { presentationId };
}

/** Só grava a espera da projeção (E15): chave tenant/lote/tabela/origem/código, idempotente em replay. */
async function putM05PresentationIssueTx(
  tx: Prisma.TransactionClient,
  input: {
    readonly tenantId: string;
    readonly actor: string | null;
    readonly importBatchId: string;
    readonly issue: LegacyImportIssueDraft;
  },
): Promise<void> {
  await tx.legacyImportIssue.upsert({
    where: {
      tenant_id_import_batch_id_source_table_source_key_ref_issue_code: {
        tenant_id: input.tenantId,
        import_batch_id: input.importBatchId,
        source_table: input.issue.sourceTable,
        source_key_ref: input.issue.sourceKeyRef,
        issue_code: input.issue.issueCode,
      },
    },
    create: {
      tenant_id: input.tenantId,
      import_batch_id: input.importBatchId,
      source_table: input.issue.sourceTable,
      source_key_ref: input.issue.sourceKeyRef,
      issue_code: input.issue.issueCode,
      severity: input.issue.severity,
      reason: input.issue.reason,
      created_by: input.actor,
      updated_by: input.actor,
    },
    update: {},
  });
}

async function readM05RecordYards(tx: Prisma.TransactionClient, tenantId: string, sourceSystem: string, sourceKey: string) {
  const maps = await tx.legacyRecordMap.findMany({
    where: { tenant_id: tenantId, source_system: sourceSystem, source_table: "patios", source_key: sourceKey, target_model: "Yard" },
    select: { target_id: true },
    take: 2,
  });
  return Promise.all(maps.map(async ({ target_id }) => {
    const yard = await tx.yard.findFirst({
      where: { tenant_id: tenantId, id: target_id }, select: { id: true, branch_id: true },
    });
    return yard && { id: yard.id, branchId: yard.branch_id };
  }));
}

async function writeM05RecordYardLink(
  tx: Prisma.TransactionClient,
  record: Pick<HistoricalRecord, "tenant_id" | "id">,
  yard: M05RecordYard,
  batchId: string,
  actor: string | null,
): Promise<"yard_conflict" | void> {
  const link = {
    tenant_id: record.tenant_id, historical_record_id: record.id, target_entity_type: "Yard", relation: "record_yard",
  };
  const existing = await tx.historicalLink.findMany({ where: link, select: { target_entity_id: true } });
  if (existing.some(({ target_entity_id }) => target_entity_id !== yard.id)) return "yard_conflict";
  if (existing.length > 0) return;
  const key = { ...link, target_entity_id: yard.id };
  await tx.historicalLink.upsert({
    where: { tenant_id_historical_record_id_target_entity_type_target_entity_id_relation: key },
    create: { ...key, match_confidence: "exact", import_batch_id: batchId, created_by: actor, updated_by: actor },
    update: {},
  });
}

async function requireLockedLegacyImportBatch(tx: Prisma.TransactionClient, tenantId: string, batchId: string): Promise<LegacyImportBatch> {
  await tx.$queryRaw`
    SELECT id FROM legacy_import_batches WHERE tenant_id = ${tenantId}::uuid AND id = ${batchId}::uuid FOR UPDATE
  `;
  const batch = await tx.legacyImportBatch.findFirst({ where: { tenant_id: tenantId, id: batchId } });
  if (!batch) throw new LegacyImportError("legacy_import_batch_not_found", "batch_not_found");
  return batch;
}

export function checkpointAfterTable(checkpoint: Prisma.JsonValue, nextTableIndex: number, lastTable: string, m05PresentationDigest?: string): Prisma.JsonObject {
  const previous = checkpoint && typeof checkpoint === "object" && !Array.isArray(checkpoint) ? checkpoint : {};
  return {
    ...(previous.m03 || previous.m05PresentationDigest || previous.m08 || previous.yardSelection || previous.m02SnapshotDate ? previous : {}),
    ...(previous.m05YardLinkRepair ? { m05YardLinkRepair: previous.m05YardLinkRepair } : {}),
    ...(m05PresentationDigest ? { m05PresentationDigest } : {}),
    nextTableIndex,
    lastTable,
  };
}

function assertYardSelectionUnchanged(previous: Prisma.JsonValue, incoming: Readonly<Record<string, unknown>>): void {
  const selection = previous && typeof previous === "object" && !Array.isArray(previous)
    ? previous.yardSelection
    : undefined;
  if (!isDeepStrictEqual(selection, incoming.yardSelection)) {
    throw new Error("legacy_import_checkpoint_identity_mismatch:tables");
  }
}

function assertM03CheckpointUnchanged(previous: Prisma.JsonValue, incoming: Readonly<Record<string, unknown>>): void {
  if (previous && typeof previous === "object" && !Array.isArray(previous) && previous.m03
    && !isDeepStrictEqual(previous.m03, incoming.m03)) throw new Error("legacy_m03_cursor_conflict");
}
