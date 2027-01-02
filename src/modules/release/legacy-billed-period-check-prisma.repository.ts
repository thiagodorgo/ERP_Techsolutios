import { decideBatchItem, readConferenceEvidenceAmount, verifiedBatchThrough, type LegacyBatchEvidence, type LegacyBatchItemDecision } from "./legacy-billed-period-evidence.js";
import { projectReviewEvidence } from "./legacy-billed-period-evidence.js";
import { randomUUID } from "node:crypto";

import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls, withTenantRlsBudget } from "../../database/rls.js";
import { localDateStr } from "../charging/charge.accrual.js";
import { capBaseFor } from "../charging/charge.item-terms.js";
import { PrismaChargeRepository } from "../charging/charge-prisma.repository.js";
import { assertChargeProcessInScopeInTx, chargeProcessNotFoundError } from "../charging/charge.process-access.js";
import { confirmLegacyPaidStop, dailyNetCents } from "../charging/charge.repository.js";
import { ChargeError, type AccrualContext, type ChargeActorContext, type CreateManualChargeInput, type ProcessCharge } from "../charging/charge.types.js";
import { resolveActorAccessScope, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { resolveCanonicalUserAccessScopes } from "../core-saas/repositories/user-access-scope.repository.js";
import { PrismaServiceCatalogRepository } from "../service-catalog/service-catalog-prisma.repository.js";
import { PrismaPriceTableRepository } from "../price-tables/price-table-prisma.repository.js";
import { resolvePublishedPriceTableIdsScoped } from "../price-tables/price-table-resolution.js";
import { acquirePricingLock } from "../price-tables/pricing-lock.js";
import { PrismaTariffRepository } from "../tariffs/tariff-prisma.repository.js";
import { loadDailyTariffBook } from "../tariffs/daily-tariff-book.js";
import { resolveTariff, type ResolveTariffInput } from "../tariffs/tariff-resolution.js";
import { resolveCheckedItem } from "./legacy-billed-period-check-item.js";
import { BILLING_ENTRY_SQL } from "../impound/impound-billing-entry.js";
import { PROMOTION_LINK_RELATION, PROMOTION_TARGET_ENTITY_TYPE } from "../legacy-archive/legacy-archive-promotion.types.js";
import {
  dailiesCoveredByLegacy, LEGACY_COVERED_DAILY_REVERSAL_DESCRIPTION,
  LegacyMixedChargeNeedsConfirmationError,
  settledDays,
  standingDailies,
  standingOtherCharges,
  type LegacyBatchCandidate,
  type LegacyCheckBlock,
  type LegacyCheckQueue,
  type LegacyCheckQueueRow,
  type LegacyCheckQueueStatus,
  type LegacyCheckRecord,
  type LegacyCheckRegistered,
  type LegacyCheckReviewSource,
} from "./legacy-billed-period-check.dto.js";
import {
  assertLegacyThroughDay,
  brDay,
  legacyCheckDays,
  invalid,
  normalizeChargeDescription,
  noteRequiredError,
  type LegacyCheckBody,
  type LegacyTypedChargeItem,
  type LegacyOtherChargesAnswer,
} from "./legacy-billed-period-check.validators.js";
import {
  checkLegacyPaidOn,
  legacyPaidOnOfPageSql,
  legacyPaidStopCandidate,
  readLegacyBilledPeriodTx,
  readLegacyChargeBasisTx,
  readLegacyPaidOnTx,
  type LegacyBilledPeriodStatus,
} from "./release-legacy-billed-period.js";
import { dropsLegacyPaidDays, largerLegacyReceipt, readLegacyReceiptProofsTx, readLegacyReceiptProofTx, type LegacyReceipt, type LegacyReceiptProof } from "./legacy-receipt-proof.js";
import { ReleaseError } from "./release.types.js";

// B-LEG-M03-CONFERENCIA-PERIODO (F2) — grava a conferência do que o sistema antigo já cobrou. Dinheiro: tudo numa
// transação, sob a MESMA trava do processo que a diária, a quitação e a liberação usam.

export type RegisterLegacyCheckInput = LegacyCheckBody & {
  readonly tenantId: string;
  readonly processId: string;
  readonly actor: ChargeActorContext;
  readonly now: Date;
  /** Identificador do lote, quando o registro vem do POST batch: fica na auditoria. */
  readonly batchId?: string;
};

export type LegacyCheckQueueFilter = {
  readonly batchAccess?: boolean;
  readonly batchCandidates?: boolean;
  readonly status?: LegacyCheckQueueStatus;
  readonly yardId?: string;
  readonly q?: string;
  readonly limit: number;
  readonly offset: number;
};

// B-LEG-M03-CONFERENCIA-PERIODO (F4) — lote. Cada item é a sua transação: um recusado não derruba os outros.
export type LegacyBatchRegisterInput = {
  readonly tenantId: string;
  readonly actor: ChargeActorContext;
  readonly now: Date;
  readonly items: readonly { readonly processId: string; readonly evidenceHash: string }[];
  /** `charging:create` E organização inteira, resolvido no servidor: sem ele o item que lançaria cobrança digitada é recusado. */
  readonly canPostNewItems: boolean;
};

export type LegacyBatchItemResult =
  | { readonly processId: string; readonly accepted: true; readonly verdict: "nothing_billed" | "billed_and_received"; readonly checkId: string; readonly status: string; readonly legacyBilledThrough: string | null }
  | { readonly processId: string; readonly accepted: false; readonly reason: string; readonly message: string; readonly statusCode?: 409; readonly currentSettledAmount?: string };

export type LegacyBatchResult = { readonly results: readonly LegacyBatchItemResult[] };

export interface LegacyCheckRepository {
  register(input: RegisterLegacyCheckInput): Promise<LegacyCheckRegistered>;
  review(actor: ChargeActorContext, processId: string): Promise<LegacyCheckReviewSource>;
  queue(actor: ChargeActorContext, filter: LegacyCheckQueueFilter, now?: Date): Promise<LegacyCheckQueue>;
  registerBatch(input: LegacyBatchRegisterInput): Promise<LegacyBatchResult>;
}

type ProcessForCheck = {
  readonly status: string;
  readonly enteredAt: Date | null;
  readonly yard_id: string | null;
  readonly profile_id: string;
};

type LatestCheck = { readonly id: string; readonly status: string; readonly legacy_billed_through: Date | null; readonly evidence_version_seen: bigint | null };
type MixedChargeConfirmation = { chargeId: string; code: "distinct_from_catalog"; catalogServices: readonly { id: string; name: string }[] };
type SettledOtherCharges = { ids: readonly string[]; confirmations: MixedChargeConfirmation[] };

// O veículo já saiu (ou o processo foi anulado): a conferência não muda mais nada.
const CLOSED_STATUSES = ["RELEASED", "AUCTION_CLOSED", "DIRECT_RECYCLING", "TRANSFERRED_OUT", "RELEASED_BY_COURT", "CLOSED", "CANCELLED"];
const REGISTER_BUDGET = { maxWait: 5_000, timeout: 60_000, lockTimeoutMs: 20_000, statementTimeoutMs: 20_000 };
const ACTIVE_RELEASE_STATUSES = ["IN_PROGRESS", "AUTHORIZED"];

/** A pessoa pagou no ERP dias que o antigo também recebeu: a correção não anda até a devolução. */
export class LegacyCatalogChargeAlreadyPostedError extends ReleaseError {
  readonly existingChargeId: string;
  readonly existingCharge: { readonly id: string; readonly service_catalog_id: string; readonly quantity: string; readonly total_amount: string };
  constructor(line: ProcessCharge) {
    super(409, "RELEASE_LEGACY_CHECK_CONFLICT", "legacy_catalog_charge_already_posted", "Este serviço já foi lançado. Marque o item existente; para corrigir a quantidade, troque o item, nunca some.");
    this.existingChargeId = line.id;
    this.existingCharge = { id: line.id, service_catalog_id: line.serviceCatalogId!, quantity: line.informedQuantity ?? line.quantity, total_amount: line.totalAmount };
  }
}

export class LegacyDaysSettledError extends ReleaseError {
  readonly nextStep = "manual_refund" as const;
  constructor(readonly days: readonly string[]) {
    super(
      409,
      "RELEASE_LEGACY_CHECK_CONFLICT",
      "legacy_billed_period_days_settled",
      `Estes dias já foram pagos no ERP: ${days.map(brDay).join(", ")}. Faça a devolução pelo financeiro e registre. A conferência atual continua valendo.`,
    );
  }
}

export class LegacyEvidenceChangedError extends ReleaseError {
  constructor(readonly currentSettledAmount: string | undefined) {
    super(409, "RELEASE_LEGACY_CHECK_CONFLICT", "legacy_billed_period_evidence_changed", "O resumo do sistema antigo mudou. Confira os dados atuais.");
  }
}

export async function registerLegacyCheckInTx(tx: Prisma.TransactionClient, input: RegisterLegacyCheckInput): Promise<LegacyCheckRegistered> {
  const charges = new PrismaChargeRepository(tx);
  const locked = await readProcessForCheck(tx, input.tenantId, input.processId, { forUpdate: true }); // LEGACY_CHECK_LOCK
  await assertChargeProcessInScopeInTx(tx, input.actor, locked); // LEGACY_CHECK_SCOPE
  const postsTypedItems = input.otherCharges?.newItems.some((item) => !("serviceCatalogId" in item)) ?? false; // TYPED_AMOUNT_UNDER_LOCK
  if (postsTypedItems) await assertOrganizationWideTx(tx, input.actor);

  if (input.evidenceHash !== undefined) {
    if (!await canReadFinancialEvidenceTx(tx, input.actor)) throw new ReleaseError(403, "FORBIDDEN", "financial_permission_required", "Acesso não permitido.");
    const maps = await tx.legacyRecordMap.findMany({ where: { tenant_id: input.tenantId, source_system: "patio_legacy", source_table: "veiculos", target_model: "ImpoundProcess", target_id: input.processId }, select: { source_key: true } });
    const evidence = maps.length === 1 ? await tx.historicalRecord.findFirst({ where: { tenant_id: input.tenantId, source_system: "patio_legacy", source_table: "conferencia_evidencia", source_key: maps[0]!.source_key }, select: { integrity_sha256: true, payload: true } }) : null;
    if (input.evidenceHash !== evidence?.integrity_sha256) {
      throw new LegacyEvidenceChangedError(readConferenceEvidenceAmount(evidence?.payload));
    }
  }
  const { origin } = await readOrigin(tx, input.tenantId, input.processId);
  if (!origin.legacyMapped) throw notMappedError(origin);
  if (await isReleaseActive(tx, input.tenantId, input.processId, locked.status)) throw releaseActiveError();
  if (locked.enteredAt === null) throw entryMissingError(); // LEGACY_CHECK_ENTRY

  const latest: LatestCheck | null = await tx.legacyBilledPeriodCheck.findFirst({
    where: { tenant_id: input.tenantId, impound_process_id: input.processId },
    orderBy: { seq: "desc" },
    select: { id: true, status: true, legacy_billed_through: true, evidence_version_seen: true },
  });
  if ((latest?.id ?? null) !== input.expectedCheckId) throw checkChangedError(); // LEGACY_CHECK_EXPECTED
  if (latest !== null && input.note === null) throw noteRequiredError(); // LEGACY_CHECK_NOTE

  const through = input.legacyBilledThrough;
  // Só quem vê o resumo atual (hash) e escreve o motivo pode reconhecer menos dias do que uma carga anterior comprovava.
  const confirmsEvidence = input.status === "confirmed" && input.evidenceHash !== undefined;
  const proof = await readLegacyReceiptProofTx(tx, input.tenantId, input.processId);
  const dropsPaidDays = input.status === "confirmed" && dropsLegacyPaidDays(proof, through);
  if (dropsPaidDays && (!confirmsEvidence || input.note === null)) throw largerProofError(); // LEGACY_CHECK_LARGER_PROOF
  let reversedDailies = 0;
  let otherCharges: SettledOtherCharges = { ids: [], confirmations: [] };
  if (input.status === "confirmed") {
    const context = await charges.loadAccrualContext(input.tenantId, input.processId);
    if (!context) throw chargeProcessNotFoundError();
    if (through !== null) assertLegacyThroughDay(input, through, input.note, legacyCheckDays({ ...context, enteredAt: locked.enteredAt }, input.now));
    const lines = await charges.listCharges({ tenantId: input.tenantId, processId: input.processId });
    // Estorno ANTES de qualquer lançamento: diária positiva fora do novo período cobriria por engano um dia novo.
    // B-PAGOU-PARA-DIARIA (F2) — pagou tudo no antigo e não deve nada aqui: nenhuma diária do ERP fica em pé.
    const stopDay = await paidStopDayTx(tx, input, lines, context.timezone);
    const toReverse = stopDay === null ? dailiesCoveredByLegacy(lines, through) : standingDailies(lines); // LEGACY_PAID_STOP_REVERSES_ALL
    reversedDailies = await reverseCoveredDailies(charges, input, toReverse);
    otherCharges = await settleOtherCharges(tx, charges, input, lines, context, { ...locked, enteredAt: locked.enteredAt });
  }
  const { ids: otherChargeIds, confirmations: mixedChargeConfirmations } = otherCharges;

  const check = await tx.legacyBilledPeriodCheck.create({
    data: {
      id: randomUUID(),
      tenant_id: input.tenantId,
      impound_process_id: input.processId,
      status: input.status,
      legacy_billed_through: toDbDay(through),
      note: input.note,
      other_charges: input.otherCharges?.answer ?? null,
      other_charge_ids: [...otherChargeIds],
      evidence_version_seen: confirmsEvidence ? proof.lastVersion : latest?.evidence_version_seen ?? null, // LEGACY_CHECK_SEEN
      checked_by: input.actor.userId,
      checked_at: input.now,
    },
  });
  // O motivo é texto livre: fica no registro e NÃO vai para a auditoria.
  const auditRow = {
    tenant_id: input.tenantId,
    actor_user_id: input.actor.userId,
    action: latest === null ? "release.legacy_billed_period.registered" : "release.legacy_billed_period.corrected",
    entity: "legacy_billed_period_check",
    entity_id: check.id,
    metadata: {
      processId: input.processId,
      status: input.status,
      previousStatus: latest?.status ?? null,
      legacyBilledThrough: through,
      previousLegacyBilledThrough: fromDbDay(latest?.legacy_billed_through ?? null),
      prepaid: input.prepaid,
      otherCharges: input.otherCharges?.answer ?? null,
      otherChargeIds: [...otherChargeIds],
      ...(mixedChargeConfirmations.length ? { mixedChargeConfirmations } : {}),
      reversedDailies,
      ...(dropsPaidDays ? { largerProofDismissed: true } : {}),
      ...(input.batchId !== undefined ? { batchId: input.batchId } : {}),
    },
  };
  await tx.auditLog.create({ data: auditRow }); // LEGACY_CHECK_AUDIT
  return { id: check.id, status: input.status, legacyBilledThrough: through, checkedAt: input.now, reversedDailies };
}

// Todas as linhas lidas sob a trava contam: a conferência que está sendo gravada é a mais nova do processo.
async function paidStopDayTx(tx: Prisma.TransactionClient, input: RegisterLegacyCheckInput, lines: readonly ProcessCharge[], timezone: string): Promise<string | null> {
  const answered = { through: input.legacyBilledThrough, otherCharges: input.otherCharges?.answer ?? null, checkedAt: input.now };
  if (answered.through === null || answered.otherCharges !== "none") return null;
  const candidate = legacyPaidStopCandidate(answered, await readLegacyPaidOnTx(tx, input.tenantId, input.processId));
  return candidate && confirmLegacyPaidStop(candidate, lines, timezone);
}

async function reverseCoveredDailies(charges: PrismaChargeRepository, input: RegisterLegacyCheckInput, toReverse: readonly ProcessCharge[]): Promise<number> {
  const daysSettledError = () => new LegacyDaysSettledError(settledDays(toReverse));
  if (toReverse.some((line) => line.settledAt !== undefined)) throw daysSettledError(); // LEGACY_CHECK_SETTLED
  if (toReverse.length === 0) return 0;
  const reversedIds = toReverse.map((line) => line.id);
  const reversal = {
    tenantId: input.tenantId,
    processId: input.processId,
    estornos: toReverse.map((line) => ({ dailyChargeId: line.id, currency: line.currency })),
    description: LEGACY_COVERED_DAILY_REVERSAL_DESCRIPTION,
    actorId: input.actor.userId,
    occurredAt: input.now,
  };
  const reversedDailies = await charges.reverseDailyCharges(reversal); // LEGACY_CHECK_REVERSE
  // A liberação exige quitação em toda linha; a diária zerada aqui não tem o que pagar.
  await charges.stampReversedDailies(input.tenantId, input.processId, reversedIds, "estornada na conferência", input.now, input.actor.userId); // LEGACY_CHECK_STAMP
  return reversedDailies;
}

// O que o antigo deixou em aberto (reboque, taxas) vira cobrança do processo UMA vez. O que este processo já lançou por
// conferências anteriores e continua em pé acompanha o registro novo, mesmo que a pessoa não o marque de novo.
async function settleOtherCharges(
  tx: Prisma.TransactionClient,
  charges: PrismaChargeRepository,
  input: RegisterLegacyCheckInput,
  lines: readonly ProcessCharge[],
  context: AccrualContext,
  locked: ProcessForCheck & { readonly enteredAt: Date },
): Promise<SettledOtherCharges> {
  const standing = standingOtherCharges(lines);
  const previous = await tx.legacyBilledPeriodCheck.findMany({
    where: { tenant_id: input.tenantId, impound_process_id: input.processId },
    select: { other_charge_ids: true },
  });
  const postedBefore = new Set(previous.flatMap((check) => check.other_charge_ids));
  const stillOpen = standing.filter((line) => postedBefore.has(line.id)).map((line) => line.id);
  const answer = input.otherCharges;
  if (answer === null || answer.answer === "none") {
    if (stillOpen.length > 0) throw otherChargesStillOpenError();
    return { ids: [], confirmations: [] };
  }
  const confirmed = await assertNoMixedChargeDuplicates(tx, input.tenantId, answer, standing, lines);
  assertOtherChargesAreNew(answer, standing, lines);
  const postedIds: string[] = [];
  const confirmations: MixedChargeConfirmation[] = [];
  const catalog = new PrismaServiceCatalogRepository(tx);
  const priceTables = new PrismaPriceTableRepository(tx);
  const tariffs = new PrismaTariffRepository(tx);
  for (const item of answer.newItems) {
    if (!("serviceCatalogId" in item)) {
      const charge = await charges.createManualCharge(toManualCharge(item, input));
      postedIds.push(charge.id);
      if (confirmed.has(item)) confirmations.push({ chargeId: charge.id, code: "distinct_from_catalog", catalogServices: item.confirmedCatalogServices! });
      continue;
    }
    const resolved = await resolveCheckedItem(item, {
      tenantId: input.tenantId, processId: input.processId, profileId: locked.profile_id, context,
      enteredAt: locked.enteredAt, actorId: input.actor.userId, now: input.now, capBase: capBaseFor(lines, item.serviceCatalogId),
    }, {
      findService: (tenantId, serviceId) => catalog.findById(tenantId, serviceId),
      resolveTariff: Object.assign((query: ResolveTariffInput) => resolveTariff(tariffs, (bucket) => resolvePublishedPriceTableIdsScoped(priceTables, bucket), query), {
        dailyBook: // LEIDIA:livro
          (tenantId: string, services: readonly string[], timezone: string) => loadDailyTariffBook(tx, tenantId, services, timezone),
      }),
      lockTariff: () => acquirePricingLock(tx, input.tenantId, "shared"),
    });
    postedIds.push((await charges.createChargeWithItem({ ...resolved, scopeActor: input.actor })).id);
  }
  return { ids: [...new Set([...stillOpen, ...answer.existingChargeIds, ...postedIds])], confirmations };
}

// Compara nomes lidos no banco sob a trava do processo, inclusive entre conferências.
async function assertNoMixedChargeDuplicates(
  tx: Prisma.TransactionClient,
  tenantId: string,
  answer: LegacyOtherChargesAnswer,
  standing: readonly ProcessCharge[],
  lines: readonly ProcessCharge[],
): Promise<ReadonlySet<LegacyTypedChargeItem>> {
  const manualNew = answer.newItems.filter((item): item is LegacyTypedChargeItem => !("serviceCatalogId" in item));
  const catalogNew = answer.newItems.flatMap((item) => "serviceCatalogId" in item ? [item.serviceCatalogId] : []);
  const catalogStanding = lines.filter((line) => {
    if (!line.serviceCatalogId || (line.kind !== "ADDITIONAL" && line.kind !== "REMOVAL")) return false;
    const net = dailyNetCents(line.id, lines);
    const reversed = lines.some((other) => other.kind === "ADJUSTMENT" && other.adjustmentOfChargeId === line.id && other.clientActionId === undefined);
    return net > 0 || (net === 0 && !reversed);
  });
  const manualStanding = standing.filter((line) => !line.serviceCatalogId);
  if ((manualNew.length === 0 || catalogNew.length + catalogStanding.length === 0) &&
      (catalogNew.length === 0 || manualStanding.length === 0)) return new Set();
  const ids = [...new Set([...catalogNew, ...catalogStanding.flatMap((line) => line.serviceCatalogId ? [line.serviceCatalogId] : [])])];
  await tx.$executeRaw`
    SELECT id FROM service_catalog
    WHERE tenant_id = ${tenantId}::uuid AND id = ANY(${ids}::uuid[])
    ORDER BY id FOR SHARE
  `;
  const services = await tx.serviceCatalog.findMany({ where: { tenant_id: tenantId, id: { in: ids } }, select: { id: true, name: true } });
  if (services.length !== ids.length) {
    throw new ReleaseError(404, "RELEASE_LEGACY_CHECK_NOT_FOUND", "service_not_found", "Serviço não encontrado.");
  }
  const names = new Map(services.map((service) => [service.id, service.name]));
  const newCatalogNames = new Set(catalogNew.map((id) => normalizeChargeDescription(names.get(id))));
  const allCatalogNames = new Set(services.map((service) => normalizeChargeDescription(service.name)));
  if (manualNew.some((item) => allCatalogNames.has(normalizeChargeDescription(item.description))) ||
      manualStanding.some((line) => newCatalogNames.has(normalizeChargeDescription(line.description)))) {
    throw invalid("legacy_mixed_charge_repeated", "Este serviço já aparece como cobrança manual ou do catálogo. Use a quantidade do serviço e corrija o item existente.");
  }
  const catalogServices = ids.map((id) => ({ id, name: names.get(id)! }));
  const pending = manualNew.find((item) => {
    const confirmed = item.confirmedCatalogServices;
    return item.distinctFromCatalog !== true || !confirmed || confirmed.length !== catalogServices.length ||
      catalogServices.some((service) => !confirmed.some((seen) => seen.id === service.id && seen.name === service.name));
  });
  if (pending) {
    throw new LegacyMixedChargeNeedsConfirmationError(pending.description, catalogServices,
      manualNew.map(({ kind, description, amount }) => ({ kind, description, amount })));
  }
  return new Set(manualNew);
}

function assertOtherChargesAreNew(answer: LegacyOtherChargesAnswer, standing: readonly ProcessCharge[], lines: readonly ProcessCharge[]): void {
  for (const item of answer.newItems) {
    if (!("serviceCatalogId" in item)) continue;
    const existing = lines.find((line) => {
      if ((line.kind !== "REMOVAL" && line.kind !== "ADDITIONAL") || line.serviceCatalogId !== item.serviceCatalogId) return false;
      const net = dailyNetCents(line.id, lines);
      const hasReversal = lines.some((other) => other.kind === "ADJUSTMENT" && other.adjustmentOfChargeId === line.id && other.clientActionId === undefined);
      return net > 0 || (net === 0 && !hasReversal);
    });
    if (existing) throw new LegacyCatalogChargeAlreadyPostedError(existing);
  }
  const standingIds = new Set(standing.map((line) => line.id));
  if (answer.existingChargeIds.some((id) => !standingIds.has(id))) {
    throw invalid("existing_charge_invalid", "Marque só cobranças deste processo que ainda estão valendo: reboque ou adicional, com valor maior que zero.");
  }
  const taken = new Set(standing.map((line) => (line.kind === "REMOVAL" ? "reboque" : normalizeChargeDescription(line.description))));
  if (answer.newItems.some((item) => !("serviceCatalogId" in item) && item.kind === "ADDITIONAL" && taken.has(normalizeChargeDescription(item.description)))) {
    throw conflict(
      "legacy_other_charge_already_posted",
      "Esta cobrança já está lançada no processo. Marque-a na lista das já lançadas; se for outra, use uma descrição diferente.",
    );
  }
}

function toManualCharge(item: LegacyTypedChargeItem, input: RegisterLegacyCheckInput): CreateManualChargeInput {
  return {
    tenantId: input.tenantId,
    processId: input.processId,
    kind: item.kind,
    description: item.description,
    quantity: "1.00",
    unitAmount: item.amount,
    totalAmount: item.amount,
    currency: "BRL",
    actorId: input.actor.userId,
    occurredAt: input.now,
  };
}

async function readProcessForCheck(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processId: string,
  options: { readonly forUpdate: boolean },
): Promise<ProcessForCheck> {
  const rows = await tx.$queryRaw<Array<{ status: string; entered_at: Date | null; yard_id: string | null; profile_id: string }>>`
    SELECT status, ${BILLING_ENTRY_SQL} AS entered_at, yard_id, profile_id FROM impound_processes
    WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid
    ${options.forUpdate ? Prisma.sql`FOR UPDATE` : Prisma.empty}
  `;
  const row = rows[0];
  if (!row) throw chargeProcessNotFoundError();
  return { status: row.status, enteredAt: row.entered_at, yard_id: row.yard_id, profile_id: row.profile_id };
}

type LegacyOrigin = { readonly legacyMapped: boolean; readonly promotedFromArchive: boolean };

async function readOrigin(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processId: string,
): Promise<{ readonly origin: LegacyOrigin; readonly status: LegacyBilledPeriodStatus }> {
  const basis = await readLegacyChargeBasisTx(tx, tenantId, processId);
  const period = await readLegacyBilledPeriodTx(tx, tenantId, processId);
  return { origin: { legacyMapped: basis !== null, promotedFromArchive: basis === null && period.applies }, status: period.status };
}

// Liberação padrão aberta congela a conta; a saída para reparo não encerra a custódia e não impede a conferência.
async function isReleaseActive(tx: Prisma.TransactionClient, tenantId: string, processId: string, status: string): Promise<boolean> {
  if (CLOSED_STATUSES.includes(status)) return true;
  return (await tx.impoundRelease.count({
    where: { tenant_id: tenantId, process_id: processId, status: { in: ACTIVE_RELEASE_STATUSES }, kind: { not: "FOR_REPAIR" } },
  })) > 0;
}

// Valor digitado só para quem vê a organização inteira. Relido aqui (só quando há item novo) porque a concessão pode
// ter mudado depois do portão.
async function assertOrganizationWideTx(tx: Prisma.TransactionClient, actor: ChargeActorContext): Promise<void> {
  const scope = await resolveActorAccessScope(
    { listByUserForTenant: (userId, tenantId) => resolveCanonicalUserAccessScopes(tx, userId, tenantId) },
    actor,
  );
  if (!scope.organizationWide) throw legacyFinancialScopeError();
}

async function canReadFinancialEvidenceTx(tx: Prisma.TransactionClient, actor: ChargeActorContext): Promise<boolean> {
  if (!actor.permissions.includes("legacy_archive:read_financial")) return false;
  const scope = await resolveActorAccessScope(
    { listByUserForTenant: (userId, tenantId) => resolveCanonicalUserAccessScopes(tx, userId, tenantId) }, actor,
  );
  return scope.organizationWide;
}

async function readReviewTx(tx: Prisma.TransactionClient, actor: ChargeActorContext, processId: string): Promise<LegacyCheckReviewSource> {
  const { tenantId } = actor;
  const process = await readProcessForCheck(tx, tenantId, processId, { forUpdate: false });
  await assertChargeProcessInScopeInTx(tx, actor, process);
  const { origin, status } = await readOrigin(tx, tenantId, processId);
  const charges = new PrismaChargeRepository(tx);
  const block: LegacyCheckBlock | null = !origin.legacyMapped
    ? origin.promotedFromArchive ? "legacy_billed_period_promoted_undecided" : "legacy_billed_period_not_applicable"
    : await isReleaseActive(tx, tenantId, processId, process.status)
      ? "legacy_billed_period_release_active"
      : process.enteredAt === null ? "legacy_billed_period_entry_missing" : null;
  const checks = await tx.legacyBilledPeriodCheck.findMany({
    where: { tenant_id: tenantId, impound_process_id: processId },
    orderBy: { seq: "desc" },
  });
  const users = await tx.user.findMany({
    where: { tenant_id: tenantId, id: { in: [...new Set(checks.map((check) => check.checked_by))] } },
    select: { id: true, name: true },
  });
  const names = new Map(users.map((user) => [user.id, user.name]));
  const history: LegacyCheckRecord[] = checks.map((check) => ({
    id: check.id,
    status: check.status,
    legacyBilledThrough: fromDbDay(check.legacy_billed_through),
    otherCharges: check.other_charges,
    note: check.note,
    checkedAt: check.checked_at,
    checkedByName: names.get(check.checked_by) ?? null,
  }));
  let evidence = null;
  let previousEvidenceSettledAmount: string | undefined;
  let largerProof: LegacyReceipt | null = null;
  if (await canReadFinancialEvidenceTx(tx, actor)) {
    const maps = await tx.legacyRecordMap.findMany({ where: { tenant_id: tenantId, source_system: "patio_legacy", source_table: "veiculos", target_model: "ImpoundProcess", target_id: processId }, select: { source_key: true } });
    if (maps.length === 1) {
      const [record] = await tx.$queryRaw<Array<{
        payload: Prisma.JsonValue; integrity_sha256: string | null; previous_amount: string | null;
      }>>`
        SELECT summary.payload, summary.integrity_sha256, check_row.previous_evidence_settled_amount::text AS previous_amount
        FROM historical_records summary
        LEFT JOIN legacy_billed_period_checks check_row ON check_row.tenant_id = summary.tenant_id
          AND check_row.impound_process_id = ${processId}::uuid AND check_row.id = ${checks[0]?.id ?? null}::uuid
        WHERE summary.tenant_id = ${tenantId}::uuid AND summary.source_system = 'patio_legacy'
          AND summary.source_table = 'conferencia_evidencia' AND summary.source_key = ${maps[0]!.source_key}
      `;
      evidence = projectReviewEvidence(record?.integrity_sha256 ?? null, record?.payload);
      previousEvidenceSettledAmount = record?.previous_amount ?? undefined;
      largerProof = largerLegacyReceipt(await readLegacyReceiptProofTx(tx, tenantId, processId));
    }
  }
  const context: AccrualContext | undefined = await charges.loadAccrualContext(tenantId, processId);
  return {
    status,
    block,
    history,
    evidence,
    previousEvidenceSettledAmount,
    largerProof,
    legacy: { paidOn: await readLegacyPaidOnTx(tx, tenantId, processId) },
    lines: await charges.listCharges({ tenantId, processId }),
    context,
  };
}

// A fila: processos que vieram do antigo e ainda estão no pátio, com a MESMA regra de situação do motor de diárias.
// O recorte entra na consulta-base (lista, totais, contadores e por-pátio saem todos daqui), com o critério do portão:
// pátio OU autoridade do processo. Sem nenhum acesso, fila vazia.
function queueBaseSql(tenantId: string, scope: EffectiveUserAccessScope): Prisma.Sql {
  const inReach = scope.organizationWide
    ? Prisma.sql`TRUE`
    : Prisma.sql`(ip.yard_id = ANY(${[...scope.yardIds]}::uuid[]) OR ip.profile_id = ANY(${[...scope.authorityIds]}::uuid[]))`; // QUEUE_IN_REACH
  return Prisma.sql`
    SELECT ip.id, ip.tenant_id, ip.vehicle_plate, NULLIF(concat_ws(' ', ip.vehicle_brand, ip.vehicle_model), '') AS vehicle,
           ip.yard_id, y.name AS yard_name, COALESCE(y.timezone, 'America/Sao_Paulo') AS timezone, ip.entered_at, chk.legacy_billed_through, chk.checked_at,
           chk.previous_evidence_settled_amount IS NOT NULL AS needs_evidence_review,
           CASE
             WHEN chk.status = 'divergent' THEN 'divergent'
             WHEN chk.status = 'confirmed' AND chk.other_charges IS NOT NULL THEN 'confirmed'
             ELSE 'pending'
           END AS conference
    FROM impound_processes ip
    LEFT JOIN yards y ON y.tenant_id = ip.tenant_id AND y.id = ip.yard_id
    LEFT JOIN LATERAL (
      SELECT 1 AS hit FROM legacy_record_maps lrm
      WHERE lrm.tenant_id = ip.tenant_id AND lrm.source_system = 'patio_legacy' AND lrm.source_table = 'veiculos'
        AND lrm.target_model = 'ImpoundProcess' AND lrm.target_id = ip.id
      LIMIT 1
    ) map ON true
    LEFT JOIN LATERAL (
      SELECT lbc.status, lbc.other_charges, lbc.legacy_billed_through, lbc.checked_at, lbc.previous_evidence_settled_amount
      FROM legacy_billed_period_checks lbc
      WHERE lbc.tenant_id = ip.tenant_id AND lbc.impound_process_id = ip.id
      ORDER BY lbc.seq DESC LIMIT 1
    ) chk ON true
    WHERE ip.tenant_id = ${tenantId}::uuid AND ip.status <> ALL(${CLOSED_STATUSES}::text[])
      AND (map.hit IS NOT NULL OR EXISTS (
        SELECT 1 FROM historical_links hl
        WHERE hl.tenant_id = ip.tenant_id AND hl.target_entity_type = ${PROMOTION_TARGET_ENTITY_TYPE}
          AND hl.relation = ${PROMOTION_LINK_RELATION} AND hl.target_entity_id = ip.id
      ))
      AND (${inReach})`;
}

type QueueSqlRow = {
  id: string;
  vehicle_plate: string | null;
  vehicle: string | null;
  yard_id: string | null;
  yard_name: string | null;
  timezone: string;
  entered_at: Date | null;
  legacy_billed_through: Date | null;
  checked_at: Date | null;
  needs_evidence_review: boolean;
  conference: LegacyCheckQueueStatus;
  paid_on: string | null;
};

async function readQueueTx(tx: Prisma.TransactionClient, actor: ChargeActorContext, filter: LegacyCheckQueueFilter, now: Date): Promise<LegacyCheckQueue> {
  const scope = await resolveActorAccessScope(
    { listByUserForTenant: (userId, tenantId) => resolveCanonicalUserAccessScopes(tx, userId, tenantId) },
    actor,
  );
  const base = queueBaseSql(actor.tenantId, scope);
  const term = filter.q ? `%${filter.q.replace(/[\\%_]/g, (char) => `\\${char}`)}%` : null;
  const where = Prisma.sql`
    (${filter.status ?? null}::text IS NULL OR q.conference = ${filter.status ?? null}::text)
    AND (${filter.yardId ?? null}::uuid IS NULL OR q.yard_id = ${filter.yardId ?? null}::uuid)
    AND (${term}::text IS NULL OR q.vehicle_plate ILIKE ${term}::text OR q.vehicle ILIKE ${term}::text)`;
  type QueueGroup = { conference: LegacyCheckQueueStatus; yard_id: string | null; yard_name: string | null; n: number };
  type QueueResult = (QueueSqlRow | { id: null }) & { total: number; summary: QueueGroup[] };

  // A mesma base alimenta cartões sem filtros, total filtrado e página. Uma única instrução mantém as três
  // leituras no mesmo retrato. O LEFT JOIN preserva os metadados até quando a página pedida está vazia.
  const result = await tx.$queryRaw<QueueResult[]>`
    WITH queue_rows AS MATERIALIZED (${base}),
    matching AS MATERIALIZED (SELECT * FROM queue_rows q WHERE ${where}),
    page AS MATERIALIZED (
      SELECT * FROM matching ORDER BY entered_at ASC NULLS FIRST, id LIMIT ${filter.limit} OFFSET ${filter.offset}
    )
    SELECT page.*, paid.paid_on, totals.total, summaries.summary
    FROM (SELECT count(*)::int AS total FROM matching) totals
    CROSS JOIN (
      SELECT COALESCE(jsonb_agg(by_yard), '[]'::jsonb) AS summary
      FROM (
        SELECT conference, yard_id, yard_name, count(*)::int AS n FROM queue_rows GROUP BY 1, 2, 3
      ) by_yard
    ) summaries
    LEFT JOIN page ON true
    LEFT JOIN (${legacyPaidOnOfPageSql()}) paid ON paid.process_id = page.id
    ORDER BY page.entered_at ASC NULLS FIRST, page.id
  `;
  const groups = result[0]?.summary ?? [];
  const rows = result.filter((row): row is QueueSqlRow & Pick<QueueResult, "total" | "summary"> => row.id !== null);
  const counts: Record<LegacyCheckQueueStatus, number> = { pending: 0, divergent: 0, confirmed: 0, promoted: 0 };
  for (const group of groups) counts[group.conference] += group.n;
  const wantsBatch = filter.batchAccess || filter.batchCandidates;
  const canReviewBatch = scope.organizationWide && actor.permissions.includes("legacy_archive:read_financial");
  const proofs = canReviewBatch ? await readLegacyReceiptProofsTx(tx, actor.tenantId, rows.map((row) => row.id)) : new Map<string, LegacyReceiptProof>();
  const hasLargerProof = (processId: string) => {
    const proof = proofs.get(processId);
    return proof !== undefined && largerLegacyReceipt(proof) !== null;
  };
  return {
    ...(wantsBatch ? { canReviewBatch } : {}),
    ...(filter.batchCandidates && canReviewBatch ? { batchCandidates: await previewBatchCandidates(tx, actor, rows, now) } : {}),
    rows: rows.map((row): LegacyCheckQueueRow => ({
      processId: row.id,
      plate: row.vehicle_plate,
      vehicle: row.vehicle,
      yardId: row.yard_id,
      yardName: row.yard_name,
      enteredAt: row.entered_at,
      status: row.conference,
      legacyBilledThrough: fromDbDay(row.legacy_billed_through),
      checkedAt: row.checked_at,
      ...(canReviewBatch && (row.needs_evidence_review || hasLargerProof(row.id)) ? { needsEvidenceReview: true } : {}),
      legacyPaidOn: checkLegacyPaidOn(row.paid_on, localDateStr(row.checked_at ?? now, row.timezone)).day,
    })),
    total: result[0]?.total ?? 0,
    counts,
    pendingByYard: groups
      .filter((group) => group.conference === "pending")
      .map((group) => ({ yardId: group.yard_id, yardName: group.yard_name, count: group.n }))
      .sort((left, right) => right.count - left.count || (left.yardName ?? "").localeCompare(right.yardName ?? "", "pt-BR")),
  };
}

// ── F4 · lote ─────────────────────────────────────────────────────────────────────────────────────────────────
// Cada item roda na própria transação: a trava do processo é a MESMA do registro individual, e um item recusado não
// derruba os outros. A classificação é pura em `classifyLegacyEvidence`; aqui só se monta a evidência na hora (sob a
// trava) e se chama o registro individual para gravar.

async function previewBatchCandidates(
  tx: Prisma.TransactionClient,
  actor: ChargeActorContext,
  rows: readonly QueueSqlRow[],
  now: Date,
): Promise<readonly LegacyBatchCandidate[]> {
  const charges = new PrismaChargeRepository(tx);
  const candidates: LegacyBatchCandidate[] = [];
  for (const row of rows) {
    if (row.conference !== "pending" || row.checked_at !== null) continue;
    const process = await readProcessForCheck(tx, actor.tenantId, row.id, { forUpdate: false });
    if (await isReleaseActive(tx, actor.tenantId, row.id, process.status)) continue;
    const context = await charges.loadAccrualContext(actor.tenantId, row.id);
    if (!context) continue;
    const evidence = await buildBatchEvidence(tx, actor.tenantId, row.id, { ...context, enteredAt: process.enteredAt ?? undefined }, now);
    if (evidence.hash === null) continue;
    const decision = decideBatchItem(evidence, { processId: row.id, evidenceHash: evidence.hash });
    if (!decision.accepted || (decision.otherCharges.newItems.length > 0 && !actor.permissions.includes("charging:create"))) continue;
    candidates.push({
      processId: row.id, evidenceHash: evidence.hash, verdict: decision.verdict,
      paidThrough: evidence.billedThrough, settledAmount: decision.settledAmount,
    });
  }
  return candidates;
}

async function buildBatchEvidence(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processId: string,
  context: AccrualContext,
  now: Date,
): Promise<LegacyBatchEvidence> {
  const empty: LegacyBatchEvidence = { loadComplete: false, hash: null, signals: [], frozenUnpaid: false, openCharge: false, items: [], receivedInFull: false, billedThrough: null };
  if (!context.enteredAt) return empty;
  const maps = await tx.legacyRecordMap.findMany({
    where: { tenant_id: tenantId, source_system: "patio_legacy", source_table: "veiculos", target_model: "ImpoundProcess", target_id: processId },
    select: { source_key: true },
  });
  if (maps.length !== 1) return empty;
  const record = await tx.historicalRecord.findFirst({
    where: { tenant_id: tenantId, source_system: "patio_legacy", source_table: "conferencia_evidencia", source_key: maps[0]!.source_key },
    select: { payload: true, integrity_sha256: true, payload_schema_version: true },
  });
  if (!record || record.payload_schema_version !== "conferencia_evidencia@1") return empty;
  const projected = projectReviewEvidence(record.integrity_sha256, record.payload);
  if (!projected) return empty;
  const payload = record.payload as Record<string, unknown>;
  if (projected.signals.length === 0 && payload.batchNothingBilled !== true) {
    return { ...empty, hash: record.integrity_sha256 };
  }
  const hasReceiptSignals = projected.signals.includes("paid_date") && projected.signals.includes("title_settled");
  const billedThrough = hasReceiptSignals ? verifiedBatchThrough(record.payload, context, now) : null;
  const settledAmount = readConferenceEvidenceAmount(record.payload);
  return {
    loadComplete: true,
    hash: record.integrity_sha256,
    signals: projected.signals,
    frozenUnpaid: projected.frozenUnpaid,
    openCharge: projected.openCharge,
    items: projected.items,
    receivedInFull: billedThrough !== null,
    billedThrough,
    ...(billedThrough !== null || settledAmount === "0.00" ? { settledAmount } : {}),
    largerReceipt: largerLegacyReceipt(await readLegacyReceiptProofTx(tx, tenantId, processId)),
  };
}

function toBatchRegisterInput(
  input: LegacyBatchRegisterInput,
  evidenceHash: string,
  evidence: LegacyBatchEvidence,
  decision: Extract<LegacyBatchItemDecision, { accepted: true }>,
  batchId: string,
): RegisterLegacyCheckInput {
  return {
    status: "confirmed",
    legacyBilledThrough: decision.verdict === "billed_and_received" ? evidence.billedThrough : null,
    prepaid: false,
    otherCharges: decision.otherCharges,
    note: null,
    expectedCheckId: null,
    evidenceHash,
    tenantId: input.tenantId,
    processId: decision.processId,
    actor: input.actor,
    now: input.now,
    batchId,
  };
}

async function registerBatchItemInTx(
  tx: Prisma.TransactionClient,
  input: LegacyBatchRegisterInput,
  item: { readonly processId: string; readonly evidenceHash: string },
  batchId: string,
): Promise<LegacyBatchItemResult> {
  const locked = await readProcessForCheck(tx, input.tenantId, item.processId, { forUpdate: true });
  await assertChargeProcessInScopeInTx(tx, input.actor, locked);
  const { origin } = await readOrigin(tx, input.tenantId, item.processId);
  if (!origin.legacyMapped) throw notMappedError(origin);
  const context = await new PrismaChargeRepository(tx).loadAccrualContext(input.tenantId, item.processId);
  if (!context) throw chargeProcessNotFoundError();
  const evidence = await buildBatchEvidence(tx, input.tenantId, item.processId, { ...context, enteredAt: locked.enteredAt ?? undefined }, input.now);
  const decision = decideBatchItem(evidence, { processId: item.processId, evidenceHash: item.evidenceHash });
  if (!decision.accepted) {
    if (decision.reason === "legacy_billed_period_evidence_changed") {
      if (!await canReadFinancialEvidenceTx(tx, input.actor)) {
        throw new ReleaseError(403, "FORBIDDEN", "financial_permission_required", "Acesso não permitido.");
      }
      throw new LegacyEvidenceChangedError(evidence.settledAmount);
    }
    return decision;
  }
  // G2 (permissão): "nada cobrado" com itens em aberto lança cobrança digitada — exige `charging:create` E organização
  // inteira, como no ato individual (service.canPostNewItems). Confere ANTES de qualquer escrita: sem a permissão o
  // item não grava nada.
  const postsTypedCharges = decision.otherCharges.newItems.length > 0; // LEGACY_BATCH_CREATE
  if (postsTypedCharges && !input.canPostNewItems) {
    return {
      processId: item.processId,
      accepted: false,
      reason: "charge_permission_required",
      message: "Acesso não permitido. Lançar a cobrança em aberto deste veículo no lote exige a permissão própria e a organização inteira; confira este processo um a um.",
    };
  }
  const registered = await registerLegacyCheckInTx(tx, toBatchRegisterInput(input, item.evidenceHash, evidence, decision, batchId));
  return { processId: item.processId, accepted: true, verdict: decision.verdict, checkId: registered.id, status: registered.status, legacyBilledThrough: registered.legacyBilledThrough };
}

function refuseFromError(error: unknown, processId: string): LegacyBatchItemResult {
  if (error instanceof LegacyEvidenceChangedError) {
    return { processId, accepted: false, reason: error.reason, message: error.message, statusCode: 409, currentSettledAmount: error.currentSettledAmount };
  }
  if (error instanceof ReleaseError) return { processId, accepted: false, reason: error.reason, message: error.message };
  if (error instanceof ChargeError) return { processId, accepted: false, reason: error.reason, message: error.message };
  return { processId, accepted: false, reason: "legacy_billed_period_batch_failed", message: "Não foi possível conferir este processo no lote." };
}

export class RlsPrismaLegacyCheckRepository implements LegacyCheckRepository {
  constructor(private readonly client: PrismaClient) {}

  // Uma correção pode estornar até 180 diárias, cada uma com o seu evento de custódia: não cabe nos 5 s padrão da
  // transação do Prisma.
  register(input: RegisterLegacyCheckInput): Promise<LegacyCheckRegistered> {
    return withTenantRlsBudget(this.client, input.tenantId, REGISTER_BUDGET, (tx) => registerLegacyCheckInTx(tx, input));
  }

  async registerBatch(input: LegacyBatchRegisterInput): Promise<LegacyBatchResult> {
    const batchId = randomUUID(); // número do lote gravado na auditoria de cada item
    const results: LegacyBatchItemResult[] = [];
    for (const item of input.items) {
      try {
        results.push(await withTenantRlsBudget(this.client, input.tenantId, REGISTER_BUDGET, (tx) => registerBatchItemInTx(tx, input, item, batchId)));
      } catch (error) {
        results.push(refuseFromError(error, item.processId));
      }
    }
    return { results };
  }

  review(actor: ChargeActorContext, processId: string): Promise<LegacyCheckReviewSource> {
    return withTenantRls(this.client, actor.tenantId, (tx) => readReviewTx(tx, actor, processId));
  }

  queue(actor: ChargeActorContext, filter: LegacyCheckQueueFilter, now: Date = new Date()): Promise<LegacyCheckQueue> {
    const read = (tx: Prisma.TransactionClient) => readQueueTx(tx, actor, filter, now);
    return filter.batchCandidates
      ? withTenantRlsBudget(this.client, actor.tenantId, REGISTER_BUDGET, read)
      : withTenantRls(this.client, actor.tenantId, read);
  }
}

function toDbDay(day: string | null): Date | null {
  return day === null ? null : new Date(`${day}T00:00:00.000Z`);
}

function fromDbDay(day: Date | null): string | null {
  return day?.toISOString().slice(0, 10) ?? null;
}

function conflict(reason: string, message: string): ReleaseError {
  return new ReleaseError(409, "RELEASE_LEGACY_CHECK_CONFLICT", reason, message);
}

export function legacyFinancialScopeError(): ReleaseError {
  return new ReleaseError(403, "FORBIDDEN", "organization_scope_required", "Acesso não permitido. Lançar cobrança nova com valor digitado exige acesso à organização inteira; marque uma cobrança já lançada ou peça a quem vê a empresa inteira.");
}

export function notMappedError(origin: { readonly promotedFromArchive: boolean }): ReleaseError {
  return origin.promotedFromArchive
    ? conflict("legacy_billed_period_promoted_undecided", "Veículo trazido do arquivo antigo: a conferência dele ainda aguarda decisão.")
    : conflict("legacy_billed_period_not_applicable", "Este veículo não veio do sistema antigo. Não há período a conferir.");
}

function releaseActiveError(): ReleaseError {
  return conflict("legacy_billed_period_release_active", "Há liberação aberta ou o processo já foi encerrado. Estorne a liberação antes de mudar a conferência.");
}

function entryMissingError(): ReleaseError {
  return conflict("legacy_billed_period_entry_missing", "O processo não tem data de entrada. Corrija a entrada antes de conferir.");
}

function checkChangedError(): ReleaseError {
  return conflict("legacy_billed_period_changed", "Outra pessoa registrou esta conferência agora. Veja o registro dela antes de continuar.");
}

function largerProofError(): ReleaseError {
  return conflict("legacy_billed_period_larger_proof", "Uma carga anterior do sistema antigo comprovava mais dias pagos. Confira o resumo atual e escreva o motivo.");
}

function otherChargesStillOpenError(): ReleaseError {
  return conflict("legacy_other_charges_still_open", "Há cobrança do sistema antigo já lançada neste processo. Estorne-a antes de responder que não ficou nada em aberto.");
}
