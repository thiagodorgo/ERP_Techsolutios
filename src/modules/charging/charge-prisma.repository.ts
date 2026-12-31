import { chargePayableCents, isExigibleCharge } from "./charge.repository.js";
import { randomUUID } from "node:crypto";
import { prepareAuctionPaymentCredits } from "./charge.payment-credit.js";
import { PrismaAuctionAccountingStore } from "../auction/auction-accounting.prisma.js";
import { observeCutover } from "../legacy-import/cutover-write-gate.js";
import { Prisma, type ImpoundSettlementReversal, type PrismaClient } from "@prisma/client";

import { PrismaOnlinePaymentStore } from "../impound-payments/impound-payment.online-store.prisma.js";
import { PrismaOnlineIngressStore } from "../impound-payments/impound-payment.online-money.prisma.js";
import { acquireNamedLockExclusive } from "../../database/financial-period-lock.js";
import { withTenantRls } from "../../database/rls.js";
import { createPrismaRemovalCatalogResolver } from "../authority/authority-removal.repository.js";
import { runLedgerWrite } from "../financial-entries/ledger-conflict-retry.js";
import { createFinancialUowContextForTx } from "../financial-uow/financial-uow-prisma.js";
import { BILLING_ENTRY_SQL, entryCorrectedNotice } from "../impound/impound-billing-entry.js";
import { ENTRY_YARD_ID_SQL, YardTransferReader } from "../impound/impound-yard-transfer.js";
import { computeEventHash, genesisHash } from "../impound/impound.hashchain.js";
import { OPEN_PROCESS_STATUSES, REPAIR_DAILY_SUSPENSION, type CanonicalValue, type CustodyEventType } from "../impound/impound.types.js";
import type { DailyCap, DailyModel, ProfileScope } from "../jurisdiction/jurisdiction.types.js";
import { PROMOTION_LINK_RELATION, PROMOTION_TARGET_ENTITY_TYPE } from "../legacy-archive/legacy-archive-promotion.types.js";
import { PrismaPriceTableRepository } from "../price-tables/price-table-prisma.repository.js";
import { resolvePublishedPriceTableIdsScoped } from "../price-tables/price-table-resolution.js";
import { mapTariffRecord, PrismaTariffRepository } from "../tariffs/tariff-prisma.repository.js";
import { pickApplicableTariff } from "../tariffs/tariff.repository.js";
import { PrismaYardRepository } from "../yard/yard-prisma.repository.js";
import { resolveTariff, type TariffResolver } from "../tariffs/tariff-resolution.js";
import { assertSettlementBeforeAuctionList } from "./charge.settlement-cutoff.js";
import { buildAccrualParams, computeDuePeriods, effectiveAsOf, summarizeAccrual, type AccrualSuspension, type DuePeriod } from "./charge.accrual.js";
import { centsToMoney, moneyToCents, moneyToExactCents, toMoneyString } from "./charge.validators.js";
import { applyItemTerms, capBaseFor } from "./charge.item-terms.js";
import { assertChargeProcessInScopeInTx, chargeProcessNotFoundError } from "./charge.process-access.js";
import { assertFiscalRitoInTx } from "../fiscal/fiscal-reversal.guard.js";
import { PrismaAttachmentRepository } from "../attachments/attachment-prisma.repository.js";
import { PrismaBranchRepository } from "../branches/branch-prisma.repository.js";
import { PrismaProcessPartyRoleRepository } from "../parties/process-party-prisma.repository.js";
import { readLegacyAuctionFacts, readLegacyChargeBasisTx, readLegacyRemovalStateTx } from "../release/release-legacy-billed-period.js";
import { assertEntryNotExempt, assertEntryStillInCustody, assertSameMissingRemoval, entryKeyReusedError, isMissingRemovalOnly, validateEntryComposition } from "./charge.entry.js";
import {
  assertManualAdjustment,
  assertSystemDailyReversalText,
  assertTransportDiscountWithinNet,
  buildChargeEventPayload,
  buildSettlementEventPayload,
  buildSettlementReversalEventPayload,
  carriedAdjustmentDescription,
  carriedDayAdjustmentCents,
  reversalReturnInProgressError,
  settlementStateChangedError,
  chargeEventType,
  dailyUncoveredPeriodSeqs,
  SETTLEMENT_DAILY_REVERSAL_TEXT,
  legacyAccrualFields,
  legacyHoldUnderLockError,
  removalAlreadyChargedError,
  settledLedgerCents,
  withReceiptEntryNotice,
  type ChargeRepository,
  type CheckpointRunInput,
  type ClaimRunInput,
  type ClaimRunResult,
  type ReconcileRemovalExitInput,
  type ReconcileRemovalExitResult,
  type RemovalExitTargetResolver,
} from "./charge.repository.js";
import {
  ChargeError,
  ManualSettlementDuplicateActionError,
  RemovalDuplicateActionError,
  type AccrualContext,
  type AccrueDailyChargeInput,
  type AccrueDailyChargeResult,
  type ChargeActorContext,
  type ChargeActorReadScope,
  type ChargeActorReadUnitRunner,
  type CreateChargeWithItemInput,
  type CreateManualChargeInput,
  type CreateRemovalChargeInput,
  type DueDailyChargeInput,
  type EntryCompositionReceipt,
  type InsertManualSettlementInput,
  type ListChargesInput,
  type ManualSettlementReceipt,
  type ManualSettlementStore,
  type PeekedManualSettlement,
  type ReopenSettledChargesInput,
  type ResumeDailiesAfterReversalInput,
  type StopDailiesPaidInFullInput,
  type SettlementReversalStore,
  type StoredSettlementReversal,
  SettlementReversalDuplicateError,
  type ProcessCharge,
  type RegisterEntryCompositionInput,
  type RegisterEntryCompositionResult,
  type RemovalUnitContext,
  type RemovalUnitRunner,
  type ReverseDailyChargesInput,
  type ChargeLockedYardScope,
  type SettlementProcessRef,
  type SettlementReceiptListItem,
  type SettlementReceiptSources,
  type SettlementUnitContext,
  type SettlementUnitRunner,
  type SettleProcessInput,
  type SettleResult,
  type StoredManualCharge,
  type StoredManualSettlement,
  type StoredManualSettlementLine,
} from "./charge.types.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

function dailyChargeData(input: AccrueDailyChargeInput, periodSeq: number): Prisma.ProcessChargeCreateManyInput {
  return {
    tenant_id: input.tenantId,
    process_id: input.processId,
    kind: "DAILY",
    period_seq: periodSeq,
    ref_date: refDateToDb(input.refDate),
    quantity: "1.00",
    unit_amount: input.unitAmount,
    total_amount: input.unitAmount,
    currency: input.currency,
    tariff_id: input.tariffId ?? null,
    service_catalog_id: input.serviceCatalogId ?? null,
    billing_mode: "DAILY",
    created_by: input.actorId ?? null,
    updated_by: input.actorId ?? null,
  };
}

function dailyNotDueUnderLockError(): ChargeError {
  return new ChargeError(409, "CHARGE_CONFLICT", "daily_not_due_under_lock", "The daily charge is not due under the process lock (auction period open).");
}

function assertDueDailyPeriod(periods: readonly DuePeriod[], duePeriodSeq: number, refDate: string, occurrence: number): void {
  const due = periods[duePeriodSeq - 1];
  const occurrenceUnderLock = periods.slice(0, duePeriodSeq).filter((period) => period.refDate === refDate).length;
  if (due?.refDate !== refDate || occurrenceUnderLock !== occurrence) throw dailyNotDueUnderLockError();
}

type ChargeEventDraft = {
  readonly type: CustodyEventType;
  readonly payload: CanonicalValue;
  readonly occurredAt: Date;
  readonly actorId?: string;
};

function chargeEventData(tenantId: string, processId: string, seq: number, prevHash: string, draft: ChargeEventDraft) {
  return {
    tenant_id: tenantId,
    process_id: processId,
    seq,
    type: draft.type,
    payload: draft.payload as Prisma.InputJsonValue,
    occurred_at: draft.occurredAt,
    actor_id: draft.actorId ?? null,
    prev_hash: prevHash,
    hash: computeEventHash({ ...draft, actorId: draft.actorId ?? null, prevHash, seq }),
  };
}

function chargeEventAuditData(event: ReturnType<typeof chargeEventData> & { id: string }): Prisma.AuditLogCreateManyInput {
  return {
    tenant_id: event.tenant_id,
    actor_user_id: event.actor_id,
    action: "impound.custody_event.appended",
    entity: "custody_event",
    entity_id: event.id,
    metadata: { processId: event.process_id, seq: event.seq, hash: event.hash },
  };
}

type TakenRunRow = {
  readonly id: string;
  readonly cursor_process_id: string | null;
  readonly processed_count: number;
  readonly accrued_count: number;
  readonly error_count: number;
};

// B-GRV-VARREDURA-DIARIA-500 — quem a volta de diárias visita. ÚNICO lugar do filtro: a página e a contagem do que falta
// usam este mesmo fragmento.
// Processos com t0 (entered_at) que ainda podem acumular diária: frozen_at NULL (ativa) OU congelado no ARREMATE
// (AUCTIONED) — o freeze no arremate (B-LEG-M06-04 §2.2) é um T_stop REVERSÍVEL (a inadimplência descongela e volta
// ao lote), então o processo permanece candidato; o frozen_at limita a varredura ao T_stop (RN-DIA-04). Congelamentos
// terminais (liberação/reciclagem/encerramento) saem do sweep. O(processos ativos) por tenant.
// B-GRV-ANULADO-GERA-DIARIA — o anulado nunca é candidato, nem o antigo sem `frozen_at`.
// B-LEG-M03-CONFERENCIA-PERIODO — o veículo do sistema antigo ainda não conferido também não entra, nem na lista nem na contagem.
function accrualCandidateWhere(tenantId: string): Prisma.Sql {
  return Prisma.sql`tenant_id = ${tenantId}::uuid AND entered_at IS NOT NULL AND (frozen_at IS NULL OR status = 'AUCTIONED') AND voided_at IS NULL AND NOT (${legacyHoldPredicate})`; // LEGACY_HOLD_SWEEP
}

// Só depois do cursor, na ordem do `id`, que nunca muda (a data de entrada pode ser corrigida no meio da volta).
function afterCursor(afterId: string | undefined): Prisma.Sql {
  return afterId ? Prisma.sql`AND id > ${afterId}::uuid` : Prisma.empty;
}

type LockedProcessRow = {
  readonly status: string;
  readonly custody_seq_head: number;
  readonly custody_hash_head: string | null;
  readonly entered_at: Date | null;
  // B-LEG-M03-03r — o pátio e a autoridade lidos SOB a trava: o recorte de pátio do ator decide sobre eles.
  readonly yard_id: string | null;
  readonly profile_id: string;
};

type AccrualSuspensionRow = { started_at: Date; ended_at: Date | null; reason: string };

function toAccrualSuspension(row: AccrualSuspensionRow): AccrualSuspension {
  return {
    from: row.started_at,
    to: row.ended_at ?? undefined,
    ...(row.reason === REPAIR_DAILY_SUSPENSION ? { restartOnReturn: true } : {}),
  };
}

// B-LEG-M03-03a (R-6) — termos congelados do retrato: DECIMAL(20,6) pode chegar como Prisma.Decimal, string
// ou number conforme o driver; a parte inteira é aplicada pelo motor (integerTerm). NULL ⇒ sem termo.
function toTermNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const asNumber = Number(String(value));
  return Number.isFinite(asNumber) ? asNumber : null;
}

// B-LEG-M03-CONFERENCIA-PERIODO — a MESMA regra de decideLegacyChargeBasis, em SQL, para a varredura: processo mapeado do
// sistema antigo cujo último registro não é "conferido" COM resposta. Processos comuns ficam de fora. A
// varredura lê uma página dos mais antigos; sem isto os parados ocupariam as vagas dela.
const legacyHoldPredicate = Prisma.sql`
  (EXISTS (
    SELECT 1 FROM legacy_record_maps lrm
    WHERE lrm.tenant_id = impound_processes.tenant_id AND lrm.source_system = 'patio_legacy'
      AND lrm.source_table = 'veiculos' AND lrm.target_model = 'ImpoundProcess' AND lrm.target_id = impound_processes.id
  ) OR EXISTS (
    SELECT 1 FROM historical_links hl WHERE hl.tenant_id = impound_processes.tenant_id
      AND hl.target_entity_type = ${PROMOTION_TARGET_ENTITY_TYPE} AND hl.relation = ${PROMOTION_LINK_RELATION}
      AND hl.target_entity_id = impound_processes.id
  ))
  AND NOT COALESCE((
    SELECT lbc.status = 'confirmed' AND lbc.other_charges IS NOT NULL
    FROM legacy_billed_period_checks lbc
    WHERE lbc.tenant_id = impound_processes.tenant_id AND lbc.impound_process_id = impound_processes.id
    ORDER BY lbc.seq DESC
    LIMIT 1
  ), false)`;

export async function assertLegacyRemovalAllowedTx(tx: Prisma.TransactionClient, tenantId: string, processId: string): Promise<void> {
  const state = await readLegacyRemovalStateTx(tx, tenantId, processId);
  switch (state) {
    case "not_applicable":
      return;
    case "unconfirmed":
      throw new ChargeError(409, "CHARGE_CONFLICT", "legacy_billed_period_unconfirmed", "Confira o período cobrado no sistema antigo antes de lançar a remoção.");
    case "already_charged":
      throw new ChargeError(409, "CHARGE_CONFLICT", "removal_already_charged", "A remoção já foi lançada para este processo.");
    case "needs_correction":
      throw new ChargeError(409, "CHARGE_CONFLICT", "legacy_removal_needs_check_correction", "A conferência informa que nada foi cobrado no sistema antigo e falta o reboque. Corrija a conferência.");
    case "settled_in_legacy":
      throw new ChargeError(409, "CHARGE_CONFLICT", "legacy_removal_settled_in_legacy", "O reboque já foi recebido no sistema antigo.");
  }
}

// Repositório de baixo nível sobre um executor de tx. As acumulações/lançamentos rodam FOR UPDATE do processo +
// INSERT do encargo + append do CustodyEvent (REPLICA FIEL de insertEventTx reusando só as PURAS computeEventHash/
// genesisHash — D-Ω5P-CHG-03: NÃO edita o código probatório mergeado do impound) — tudo na MESMA tx (RLS wrapper).
export class PrismaChargeRepository implements ChargeRepository {
  constructor(private readonly client: PrismaExecutor) {}

  async listCharges(input: ListChargesInput): Promise<readonly ProcessCharge[]> {
    const rows = await this.client.processCharge.findMany({
      where: { tenant_id: input.tenantId, process_id: input.processId },
      orderBy: [{ kind: "asc" }, { period_seq: "asc" }, { created_at: "asc" }],
    });
    return rows.map(mapCharge);
  }

  async maxDailyPeriodSeq(tenantId: string, processId: string): Promise<number> {
    const agg = await this.client.processCharge.aggregate({
      where: { tenant_id: tenantId, process_id: processId, kind: "DAILY" },
      _max: { period_seq: true },
    });
    return agg._max.period_seq ?? 0;
  }

  async getEntryComposition(tenantId: string, processId: string): Promise<EntryCompositionReceipt | undefined> {
    const row = await this.client.chargeEntryReceipt.findUnique({
      where: { tenant_id_process_id: { tenant_id: tenantId, process_id: processId } },
    });
    return row ? mapEntryReceipt(row) : undefined;
  }

  async registerEntryComposition(input: RegisterEntryCompositionInput): Promise<RegisterEntryCompositionResult> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    // B-LEG-M03-03r — o ÚNICO ponto que decide o recorte do ato de entrada: depois da trava, antes do replay e dos
    // itens (que entram por insertEntryChargeItemLocked, sem guarda própria).
    if (input.scopeActor) await assertChargeProcessInScopeInTx(this.client as Prisma.TransactionClient, input.scopeActor, locked); // recorte-patio-03r tx-entry
    const actorUserId = input.actorUserId;
    const clientActionId = input.clientActionId;
    const requestHash = input.requestHash;
    const identity = { actorUserId_clientActionId: { actorUserId, clientActionId } };
    // M03-03c receipt lookup under process lock
    const existingRow = await this.client.chargeEntryReceipt.findUnique({
      where: { tenant_id_actor_user_id_client_action_id: {
        tenant_id: input.tenantId,
        actor_user_id: identity.actorUserId_clientActionId.actorUserId,
        client_action_id: identity.actorUserId_clientActionId.clientActionId,
      } },
    });
    if (existingRow) {
      const existing = mapEntryReceipt(existingRow);
      if (existing.requestHash !== requestHash || existing.processId !== input.processId) {
        throw new ChargeError(409, "CHARGE_CONFLICT", "idempotency_key_reused", "The idempotency key was already used with another request.");
      }
      const charges = await this.client.processCharge.findMany({
        where: { tenant_id: input.tenantId, id: { in: [...existing.chargeIds] } },
        orderBy: [{ kind: "asc" }, { period_seq: "asc" }, { created_at: "asc" }],
      });
      return { receipt: existing, charges: charges.map(mapCharge), idempotentReplay: true };
    }
    // A remoção que faltou entra depois do recibo, sob a mesma trava: a chave fica na cobrança e o recibo não muda.
    const registered = await this.getEntryComposition(input.tenantId, input.processId);
    if (registered) {
      if (!isMissingRemovalOnly(input)) {
        throw new ChargeError(409, "CHARGE_CONFLICT", "entry_composition_already_registered", "Entry composition was already registered.");
      }
      const stored = await this.findManualChargeByAction(input.tenantId, clientActionId);
      if (stored) {
        assertSameMissingRemoval(stored, input);
        return { receipt: registered, charges: [stored.charge], idempotentReplay: true };
      }
    }
    assertEntryStillInCustody(locked.status);
    assertEntryNotExempt(registered);
    if (input.charges.some((charge) => charge.kind === "REMOVAL")) {
      await assertLegacyRemovalAllowedTx(this.client as Prisma.TransactionClient, input.tenantId, input.processId);
    }
    const revalidated: CreateChargeWithItemInput[] = [];
    const tariffDate = locked.entered_at ?? new Date();
    for (const draft of input.charges) {
      const catalog = await this.client.serviceCatalog.findFirst({ where: {
        tenant_id: input.tenantId, id: draft.serviceCatalogId, status: "active", is_active: true,
      } });
      const tariff = draft.tariffId ? await this.client.tariff.findFirst({ where: {
        tenant_id: input.tenantId,
        id: draft.tariffId,
        OR: [{ service_catalog_id: draft.serviceCatalogId }, { service_catalog_id: null, applies_to_all_services: true, legacy_all_services: false }],
        status: "active",
        is_active: true,
        AND: [
          { OR: [{ valid_from: null }, { valid_from: { lte: tariffDate } }] },
          { OR: [{ valid_to: null }, { valid_to: { gte: tariffDate } }] },
        ],
        price_table: { is: {
          tenant_id: input.tenantId,
          status: "published",
          is_active: true,
          AND: [
            { OR: [{ valid_from: null }, { valid_from: { lte: tariffDate } }] },
            { OR: [{ valid_to: null }, { valid_to: { gte: tariffDate } }] },
          ],
        } },
      } }) : undefined;
      if (!catalog || !tariff) throw new ChargeError(422, "CHARGE_INVALID", "no_current_tariff", "There is no current tariff for this service.");
      if (!tariff.billing_mode) throw new ChargeError(422, "CHARGE_INVALID", "billing_mode_unset", "The tariff of this service has no billing mode.");
      if (tariff.billing_mode === "DAILY") throw new ChargeError(422, "CHARGE_INVALID", "daily_item_is_engine_only", "Daily charges are produced by the accrual engine only.");
      revalidated.push({
        ...draft,
        billingMode: tariff.billing_mode as CreateChargeWithItemInput["billingMode"],
        franchise: catalog.free_allowance?.toString() ?? null,
        itemCap: catalog.quantity_cap?.toString() ?? null,
        unitAmount: tariff.billing_mode === "AMOUNT" ? draft.unitAmount : tariff.unit_price.toString(),
        currency: tariff.currency,
      });
    }
    // Revalida as regras R-4 com os termos relidos SOB a trava (tarifa/catálogo podem ter mudado desde o serviço).
    validateEntryComposition({
      items: revalidated.map((draft) => ({
        serviceCatalogId: draft.serviceCatalogId, kind: draft.kind, billingMode: draft.billingMode,
        informedQuantity: draft.informedQuantity, unitAmount: draft.unitAmount,
        freeAllowance: draft.franchise === null ? null : String(draft.franchise),
        quantityCap: draft.itemCap === null ? null : String(draft.itemCap),
      })),
      exemptionReason: input.exemptionReason,
    });
    if (registered) {
      const removal = await this.insertEntryChargeItemLocked({ ...revalidated[0]!, actorId: input.actorUserId, manualActionId: clientActionId, manualRequestHash: requestHash })
        .catch((error: unknown) => {
          // Mesma chave em OUTRO processo ao mesmo tempo: só o índice único decide, e a transação inteira volta.
          if (typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002") throw entryKeyReusedError();
          throw error;
        });
      return { receipt: registered, charges: [removal], idempotentReplay: false };
    }
    const charges: ProcessCharge[] = [];
    for (const draft of revalidated) charges.push(await this.insertEntryChargeItemLocked(draft));
    // M03-03c receipt last in same transaction
    const receipt = await this.client.chargeEntryReceipt.create({ data: {
      tenant_id: input.tenantId, actor_user_id: input.actorUserId, client_action_id: input.clientActionId,
      process_id: input.processId, request_hash: input.requestHash, exempt: input.exemptionReason !== undefined,
      exemption_reason: input.exemptionReason ?? null, result_charge_ids: charges.map((charge) => charge.id),
    } }).catch((error: unknown) => {
      // Corrida da mesma chave (ator + client_action_id) em OUTRO processo: a trava é por processo, então só a PK
      // decide. O P2002 aborta a transação inteira (nenhum encargo, evento ou recibo fica) e vira 409, nunca 500.
      if (typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002") {
        throw new ChargeError(409, "CHARGE_CONFLICT", "idempotency_key_reused", "The idempotency key was already used with another request.");
      }
      throw error;
    });
    return { receipt: mapEntryReceipt(receipt), charges, idempotentReplay: false };
  }

  async createManualCharge(input: CreateManualChargeInput): Promise<ProcessCharge> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (input.scopeActor) await assertChargeProcessInScopeInTx(this.client as Prisma.TransactionClient, input.scopeActor, locked); // recorte-patio-03r tx-manual
    if (input.kind === "ADJUSTMENT") {
      const amountCents = moneyToExactCents(input.totalAmount);
      if (amountCents !== 0n) {
        await assertFiscalRitoInTx(this.client, input.tenantId, input.processId); // D7_MANUAL_NEGATIVE_ADJUSTMENT
        // A leitura e o append compartilham a trava do processo.
        const lines = await this.listCharges(input);
        if (amountCents < 0n) assertTransportDiscountWithinNet(input, lines);
        assertManualAdjustment(input, lines);
      }
    }
    // REMOVAL: pré-checa sob o lock (evita o 23505 do partial-unique poluir a tx do append).
    if (input.kind === "REMOVAL") {
      const clash = await this.client.$queryRaw<Array<{ reversed: boolean }>>`
        SELECT r.total_amount <> 0 AND r.total_amount + COALESCE((
          SELECT SUM(a.total_amount) FROM process_charges a
          WHERE a.tenant_id = r.tenant_id AND a.process_id = r.process_id
            AND a.kind = 'ADJUSTMENT' AND a.client_action_id IS NULL AND a.adjustment_of_charge_id = r.id
        ), 0) = 0 AS reversed
        FROM process_charges r
        WHERE r.tenant_id = ${input.tenantId}::uuid AND r.process_id = ${input.processId}::uuid AND r.kind = 'REMOVAL'
        LIMIT 1
      `;
      if (clash.length > 0) {
        throw removalAlreadyChargedError(clash[0]?.reversed === true);
      }
    }
    const chargeRow = await this.client.processCharge.create({
      data: {
        tenant_id: input.tenantId,
        process_id: input.processId,
        kind: input.kind,
        ref_date: refDateToDb(input.refDate),
        description: input.description ?? null,
        quantity: input.quantity,
        unit_amount: input.unitAmount,
        total_amount: input.totalAmount,
        currency: input.currency,
        adjustment_of_charge_id: input.adjustmentOfChargeId ?? null,
        // B-GRV-COBRANCA-MANUAL-REENVIO: coluna PRÓPRIA; client_action_id em ajuste é a marca do reajuste de saída.
        manual_action_id: input.manualActionId ?? null, // ajuste e adicional
        manual_request_hash: input.manualRequestHash ?? null,
        created_by: input.actorId ?? null,
        updated_by: input.actorId ?? null,
      },
    });
    const charge = mapCharge(chargeRow);
    await this.appendChargeEventTx(input.tenantId, input.processId, locked, {
      type: chargeEventType(charge.kind),
      payload: buildChargeEventPayload(charge),
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    return charge;
  }

  async findManualChargeByAction(tenantId: string, manualActionId: string): Promise<StoredManualCharge | undefined> {
    const row = await this.client.processCharge.findFirst({ where: { tenant_id: tenantId, manual_action_id: manualActionId } });
    if (!row || row.manual_request_hash === null) return undefined;
    return { charge: mapCharge(row), createdBy: row.created_by ?? undefined, manualRequestHash: row.manual_request_hash };
  }

  async findRemovalByClientAction(tenantId: string, clientActionId: string): Promise<ProcessCharge | undefined> {
    const row = await this.client.processCharge.findFirst({
      where: { tenant_id: tenantId, client_action_id: clientActionId, kind: "REMOVAL" },
    });
    return row ? mapCharge(row as unknown as ChargeRecord) : undefined;
  }

  async createRemovalCharge(input: CreateRemovalChargeInput): Promise<ProcessCharge> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const existingAction = await this.findRemovalByClientAction(input.tenantId, input.clientActionId);
    if (existingAction) {
      if (existingAction.processId === input.processId) return existingAction;
      throw new ChargeError(409, "CHARGE_CONFLICT", "client_action_id_reused", "A chave de ação já foi usada em outro processo.");
    }
    const existingRemoval = await this.client.processCharge.findFirst({
      where: { tenant_id: input.tenantId, process_id: input.processId, kind: "REMOVAL" },
    });
    if (existingRemoval) {
      throw new ChargeError(409, "CHARGE_CONFLICT", "removal_already_charged", "A removal charge already exists for this process.");
    }
    assertEntryStillInCustody(locked.status);
    assertEntryNotExempt(await this.getEntryComposition(input.tenantId, input.processId));
    try {
      const row = await this.client.processCharge.create({
        data: {
          tenant_id: input.tenantId,
          process_id: input.processId,
          kind: "REMOVAL",
          quantity: "1.00",
          unit_amount: input.unitAmount,
          total_amount: input.unitAmount,
          currency: input.currency,
          tariff_id: input.tariffId,
          service_catalog_id: input.serviceCatalogId,
          client_action_id: input.clientActionId,
          created_by: input.actorId,
          updated_by: input.actorId,
        },
      });
      const charge = mapCharge(row as unknown as ChargeRecord);
      await this.appendChargeEventTx(input.tenantId, input.processId, locked, {
        type: chargeEventType(charge.kind),
        payload: buildChargeEventPayload(charge),
        occurredAt: input.occurredAt,
        actorId: input.actorId,
      });
      await this.client.auditLog.create({
        data: {
          tenant_id: input.tenantId,
          actor_user_id: input.actorId,
          action: "charging.removal.created",
          entity: "process_charge",
          entity_id: charge.id,
          metadata: {
            actor_user_id: input.actorId,
            tariff_id: input.tariffId,
            unit_amount: input.unitAmount,
            total_amount: input.unitAmount,
            currency: input.currency,
            tariffResolved: true,
            clientActionPresent: true,
          },
        },
      });
      return charge;
    } catch (error) {
      if (typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002") {
        throw new RemovalDuplicateActionError();
      }
      throw error;
    }
  }

  async reconcileRemovalExit(
    input: ReconcileRemovalExitInput,
    resolveTarget: RemovalExitTargetResolver,
  ): Promise<ReconcileRemovalExitResult> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const removalRow = await this.client.processCharge.findFirst({
      where: { tenant_id: input.tenantId, process_id: input.processId, kind: "REMOVAL" },
    });
    if (!removalRow) return { deltaCents: 0 };
    const removal = mapCharge(removalRow as unknown as ChargeRecord);
    const context = await this.loadAccrualContext(input.tenantId, input.processId);
    if (!context) return { deltaCents: 0 };
    const target = await resolveTarget(removal, context);
    if (!target) return { deltaCents: 0 };
    const totals = await this.client.$queryRaw<Array<{ total: string }>>`
      SELECT COALESCE(SUM(total_amount), 0)::text AS total
      FROM process_charges
      WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ${input.processId}::uuid
        AND (id = ${removal.id}::uuid OR (kind = 'ADJUSTMENT' AND adjustment_of_charge_id = ${removal.id}::uuid AND client_action_id IS NOT NULL))
    `;
    const deltaCents = Math.max(0, moneyToCents(target.amount) - moneyToCents(totals[0]?.total ?? "0"));
    if (deltaCents === 0 || input.readOnly) return { deltaCents };
    const row = await this.client.processCharge.create({
      data: {
        tenant_id: input.tenantId,
        process_id: input.processId,
        kind: "ADJUSTMENT",
        description: "Reajuste de remoção pela tarifa vigente na saída",
        quantity: "1.00",
        unit_amount: centsToMoney(deltaCents),
        total_amount: centsToMoney(deltaCents),
        currency: target.currency,
        tariff_id: target.tariffId,
        service_catalog_id: removal.serviceCatalogId,
        client_action_id: input.releaseId,
        adjustment_of_charge_id: removal.id,
        created_by: input.actorId ?? null,
        updated_by: input.actorId ?? null,
      },
    });
    const charge = mapCharge(row as unknown as ChargeRecord);
    const head = await this.lockProcess(input.tenantId, input.processId);
    await this.appendChargeEventTx(input.tenantId, input.processId, head!, {
      type: "ADJUSTMENT",
      payload: buildChargeEventPayload(charge),
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    await this.client.auditLog.create({
      data: {
        tenant_id: input.tenantId,
        actor_user_id: input.actorId ?? null,
        action: "charging.removal.exit_adjustment.created",
        entity: "process_charge",
        entity_id: charge.id,
        metadata: {
          release_id: input.releaseId,
          removal_charge_id: removal.id,
          tariff_id: target.tariffId,
          delta_amount: charge.totalAmount,
          currency: charge.currency,
        },
      },
    });
    return { deltaCents, charge };
  }


  // B-LEG-M03-03b — createChargeWithItem: lançamento COM item do catálogo. A ORDEM é a prova de R-2 sob corrida:
  // (1) trava o processo (FOR UPDATE); (2) SÓ ENTÃO lê o ledger do processo e calcula a base do teto (capBaseFor);
  // (3) aplica R-1 a R-3 (applyItemTerms) e grava a linha + o CustodyEvent — tudo na MESMA transação (withTenantRls).
  // Dois lançamentos simultâneos do mesmo item serializam na trava: o segundo lê a base JÁ com a linha do primeiro.
  async createChargeWithItem(input: CreateChargeWithItemInput): Promise<ProcessCharge> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const tx = this.client as Prisma.TransactionClient;
    if (input.scopeActor) await assertChargeProcessInScopeInTx(tx, input.scopeActor, locked); // recorte-patio-03r tx-item
    if (input.checkLegacyRemoval && input.kind === "REMOVAL") {
      assertEntryStillInCustody(locked.status);
      assertEntryNotExempt(await this.getEntryComposition(input.tenantId, input.processId));
      await assertLegacyRemovalAllowedTx(tx, input.tenantId, input.processId);
    }
    return this.insertChargeWithItemUnderLock(input, locked);
  }

  // B-LEG-M03-03r (E-3) — item da ENTRADA: a trava do processo e a guarda de pátio já foram tomadas UMA vez por
  // registerEntryComposition (tx-entry). Aqui só relê o head (o append anterior o moveu) e insere; nenhuma trava ou
  // guarda própria, para a guarda da entrada ser o único ponto autoritativo do ato.
  private async insertEntryChargeItemLocked(input: CreateChargeWithItemInput): Promise<ProcessCharge> {
    const rows = await this.client.$queryRaw<LockedProcessRow[]>`
      SELECT status, custody_seq_head, custody_hash_head, entered_at, yard_id, profile_id
      FROM impound_processes
      WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.processId}::uuid
    `;
    const head = rows[0];
    if (!head) {
      throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    return this.insertChargeWithItemUnderLock(input, head);
  }

  // O núcleo do lançamento com item, sob a trava já tomada pelo chamador (lê a base do teto, aplica R-1 a R-3,
  // grava a linha e o CustodyEvent). Corpo idêntico ao de antes da fatia 03r.
  private async insertChargeWithItemUnderLock(input: CreateChargeWithItemInput, locked: LockedProcessRow): Promise<ProcessCharge> {
    const processLines = await this.listCharges({ tenantId: input.tenantId, processId: input.processId });
    if (input.kind === "REMOVAL" && processLines.some((line) => line.kind === "REMOVAL")) {
      throw new ChargeError(409, "CHARGE_CONFLICT", "removal_already_charged", "A removal charge already exists for this process.");
    }
    const terms = applyItemTerms({
      billingMode: input.billingMode,
      informedQuantity: input.informedQuantity,
      franchise: input.franchise,
      itemCap: input.itemCap,
      unitAmount: input.unitAmount,
      capBase: capBaseFor(processLines, input.serviceCatalogId),
    });
    const chargeRow = await this.client.processCharge.create({
      data: {
        tenant_id: input.tenantId,
        process_id: input.processId,
        kind: input.kind,
        ref_date: refDateToDb(input.refDate),
        description: input.description ?? null,
        quantity: terms.chargedQuantity,
        unit_amount: input.unitAmount,
        total_amount: terms.totalAmount,
        currency: input.currency,
        tariff_id: input.tariffId ?? null,
        service_catalog_id: input.serviceCatalogId,
        billing_mode: input.billingMode,
        informed_quantity: input.informedQuantity,
        franchise_applied: terms.franchiseApplied,
        cap_applied: terms.capApplied,
        cap_base_quantity: terms.capBaseQuantity,
        manual_action_id: input.manualActionId ?? null, // item do catálogo
        manual_request_hash: input.manualRequestHash ?? null,
        created_by: input.actorId ?? null,
        updated_by: input.actorId ?? null,
      },
    });
    const charge = mapCharge(chargeRow);
    await this.appendChargeEventTx(input.tenantId, input.processId, locked, {
      type: chargeEventType(charge.kind),
      payload: buildChargeEventPayload(charge),
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    return { ...charge, capReached: terms.capReached };
  }

  // Ω5P PR-10a (charging:settle) — QUITAÇÃO + reconciliação ATÔMICA sob FOR UPDATE (fecha TOCTOU do invariante
  // financeiro): (1) estorna as DAILYs sobre-acumuladas (ADJUSTMENT negativo append-only, idempotente por
  // adjustment_of_charge_id) + append ADJUSTMENT na cadeia; (2) carimba settled_* nas exigíveis não quitadas (UPDATE
  // restrito a settled_*/updated_* — NUNCA amount; process_charges não tem trigger append-only); (3) emite 1
  // SETTLEMENT na cadeia. Cada append re-lê o head sob o MESMO lock (reentrante) — serializa a cadeia.
  async settleProcess(input: SettleProcessInput): Promise<SettleResult> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (input.origin !== "auctioneer") assertSettlementBeforeAuctionList(locked.status);
    const creditBook = await this.listCharges({ tenantId: input.tenantId, processId: input.processId });
    const paymentUpdates = prepareAuctionPaymentCredits(input, creditBook, locked.status, (row) => isExigibleCharge(row) ? chargePayableCents(row, creditBook) : 0);
    for (const update of paymentUpdates) {
      const rows = await this.client.$queryRaw<Array<{ id: string }>>`
        UPDATE process_charges SET paid_amount=${update.after}::numeric, updated_at=clock_timestamp(), updated_by=${input.actorId ?? null}::uuid
        WHERE tenant_id=${input.tenantId}::uuid AND process_id=${input.processId}::uuid AND id=${update.chargeId}::uuid
          AND paid_amount=${update.before}::numeric AND settled_at IS NULL RETURNING id`;
      if (rows.length !== 1) throw new ChargeError(409, "CHARGE_CONFLICT", "accounting_credit_invalid", "A cobranca mudou durante o recebimento.");
    }
    let estornoCount = 0;
    for (const estorno of input.estornos) {
      // M1: LÍQUIDO da DAILY = total_da_DAILY + Σ(ADJUSTMENTs que a apontam), somado em Decimal EXATO no Postgres
      // (SUM de DECIMAL(12,2)). O estorno a postar é o RESÍDUO −líquido (o que falta p/ zerar). Idempotente POR
      // VALOR sob o MESMO lock: líquido já 0 ⇒ não posta (nunca estorna 2×); −0,01 pré-existente ⇒ posta o resíduo.
      const netRows = await this.client.$queryRaw<Array<{ net: string }>>`
        SELECT COALESCE(SUM(total_amount), 0)::text AS net FROM process_charges
        WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ${input.processId}::uuid
          AND (id = ${estorno.dailyChargeId}::uuid OR (kind = 'ADJUSTMENT' AND adjustment_of_charge_id = ${estorno.dailyChargeId}::uuid))
      `;
      const residualCents = -moneyToCents(netRows[0]?.net ?? "0");
      if (residualCents === 0) continue;
      assertSystemDailyReversalText(SETTLEMENT_DAILY_REVERSAL_TEXT);
      const chargeRow = await this.client.processCharge.create({
        data: {
          tenant_id: input.tenantId,
          process_id: input.processId,
          kind: "ADJUSTMENT",
          description: SETTLEMENT_DAILY_REVERSAL_TEXT,
          quantity: "1.00",
          unit_amount: centsToMoney(Math.abs(residualCents)),
          total_amount: centsToMoney(residualCents),
          currency: estorno.currency,
          adjustment_of_charge_id: estorno.dailyChargeId,
          created_by: input.actorId ?? null,
          updated_by: input.actorId ?? null,
        },
      });
      const charge = mapCharge(chargeRow);
      const head = await this.lockProcess(input.tenantId, input.processId); // head atual sob o MESMO lock
      await this.appendChargeEventTx(input.tenantId, input.processId, head!, {
        type: "ADJUSTMENT",
        payload: buildChargeEventPayload(charge),
        occurredAt: input.occurredAt,
        actorId: input.actorId,
      });
      estornoCount += 1;
    }
    // QUITAÇÃO: settled_* nas EXIGÍVEIS não quitadas — UPDATE restrito a settled_*/updated_* (NUNCA amount).
    // B-LEG-M03-04a — onlyChargeIds (alocação parcial EXPLÍCITA) entra como linha ADICIONAL do WHERE:
    // NULL ⇒ quitação total (comportamento de hoje); lista ⇒ carimba SOMENTE as linhas que o serviço
    // validou sob o lock. A linha do predicado exigível acima permanece intocada.
    const onlyIdsLiteral = input.onlyChargeIds ? `{${input.onlyChargeIds.join(",")}}` : null;
    const settled = await this.client.$queryRaw<Array<{ id: string }>>`
      UPDATE process_charges
      SET settled_at = ${input.occurredAt}, settlement_note = ${input.note ?? null}, updated_by = ${input.actorId ?? null}::uuid, updated_at = clock_timestamp()
      WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ${input.processId}::uuid
        AND (kind <> 'ADJUSTMENT' OR client_action_id IS NOT NULL) AND settled_at IS NULL
        AND (${onlyIdsLiteral}::uuid[] IS NULL OR id = ANY(${onlyIdsLiteral}::uuid[]))
      RETURNING id
    `;
    const chargeIds = settled.map((row) => row.id);
    // Mesma conta do repositório em memória, no livro já com os estornos desta transação (SETTLED_TOTAL_NO_EXCESS).
    const book = await this.listCharges({ tenantId: input.tenantId, processId: input.processId });
    const settledTotal = centsToMoney(settledLedgerCents(book));
    if (chargeIds.length > 0 || estornoCount > 0 || paymentUpdates.length > 0) {
      const head = await this.lockProcess(input.tenantId, input.processId);
      await this.appendChargeEventTx(input.tenantId, input.processId, head!, {
        type: "SETTLEMENT",
        payload: buildSettlementEventPayload(settledTotal, chargeIds, input.origin, input.accountingReceiptId),
        occurredAt: input.occurredAt,
        actorId: input.actorId,
      });
    }
    return { settledTotal, settledCount: chargeIds.length, estornoCount, chargeIds };
  }

  // B-LEG-M03-08a — reabre as cobranças do ato estornado, sob a trava do processo: UPDATE restrito a settled_*/updated_*
  // (NUNCA amount), só nos ids do recibo e só com o carimbo DAQUELE ato. Contagem diferente desfaz a unidade inteira.
  async reopenSettledCharges(input: ReopenSettledChargesInput): Promise<number> {
    const idsLiteral = `{${input.chargeIds.join(",")}}`;
    const reopened = await this.client.$queryRaw<Array<{ id: string }>>`
      UPDATE process_charges
      SET settled_at = NULL, settlement_note = NULL, updated_by = ${input.actorId ?? null}::uuid, updated_at = now()
      WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ${input.processId}::uuid
        AND id = ANY(${idsLiteral}::uuid[]) AND settled_at = ${input.settledAt}
      RETURNING id
    `;
    if (reopened.length !== input.chargeIds.length) throw settlementStateChangedError(); // REVERSAL_REOPEN_COUNT
    const head = await this.lockProcess(input.tenantId, input.processId); // head atual sob o MESMO lock
    await this.appendChargeEventTx(input.tenantId, input.processId, head!, {
      type: "SETTLEMENT_REVERSAL",
      payload: buildSettlementReversalEventPayload(input.settlementId, input.chargeIds),
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    return reopened.length;
  }

  // B-PAGOU-PARA-DIARIA — só dentro da unidade do ato, com o processo já travado. A primeira parada vale: pagar depois uma
  // taxa nova não a empurra. Zero linha não é erro.
  async stopDailiesPaidInFull(input: StopDailiesPaidInFullInput): Promise<void> {
    await this.client.$executeRaw`
      UPDATE impound_processes
      SET daily_paid_stop_at = ${input.stoppedAt}, daily_paid_stop_recorded_at = ${input.recordedAt}, updated_at = now()
      WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.processId}::uuid
        AND daily_paid_stop_at IS NULL -- FIRST_STOP_WINS
    `;
  }

  // B-PAGOU-PARA-DIARIA — recibo gravado DEPOIS da parada (a taxa paga depois) não a sustenta: estorná-lo não religa a conta.
  async resumeDailiesAfterReversal(input: ResumeDailiesAfterReversalInput): Promise<void> {
    await this.client.$executeRaw`
      UPDATE impound_processes
      SET daily_paid_stop_at = NULL, daily_paid_stop_recorded_at = NULL, updated_at = now()
      WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.processId}::uuid
        AND daily_paid_stop_recorded_at >= ${input.reversedActRecordedAt} -- STOP_SUPPORTED_BY_ACT
    `;
  }

  // B-LEG-M03-08a — o requisito de quitação da liberação EM ANDAMENTO volta a pendente. A nota e o anexo ficam; a
  // autorização da autoridade não é tocada.
  async resetDebtsSettledRequirement(tenantId: string, processId: string): Promise<void> {
    await this.client.$executeRaw`
      UPDATE release_requirement_checks c
      SET satisfied = false, checked_at = NULL, checked_by = NULL, updated_at = now()
      FROM impound_releases r
      WHERE r.tenant_id = ${tenantId}::uuid AND r.process_id = ${processId}::uuid
        AND r.status IN ('IN_PROGRESS', 'AUTHORIZED')
        AND c.tenant_id = r.tenant_id AND c.release_id = r.id AND c.code = 'DEBTS_SETTLED'
    `;
  }

  // B-LEG-M01-03 (conserto SEG-7-12-01) — estorno de DAILYs sobre-acumuladas (ADJUSTMENT negativo append-only),
  // reusado pela reconciliação da correção da data de entrada. Idempotente por valor sob FOR UPDATE do processo.
  async reverseDailyCharges(input: ReverseDailyChargesInput): Promise<number> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    let reversed = 0;
    for (const estorno of input.estornos) {
      const netRows = await this.client.$queryRaw<Array<{ net: string }>>`
        SELECT COALESCE(SUM(total_amount), 0)::text AS net FROM process_charges
        WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ${input.processId}::uuid
          AND (id = ${estorno.dailyChargeId}::uuid OR (kind = 'ADJUSTMENT' AND adjustment_of_charge_id = ${estorno.dailyChargeId}::uuid))
      `;
      const residualCents = -moneyToCents(netRows[0]?.net ?? "0");
      if (residualCents !== 0 && reversed === 0) await assertFiscalRitoInTx(this.client, input.tenantId, input.processId); // D7_ENTRY_CORRECTION
      if (residualCents === 0) continue;
      assertSystemDailyReversalText(input.description);
      const chargeRow = await this.client.processCharge.create({
        data: {
          tenant_id: input.tenantId,
          process_id: input.processId,
          kind: "ADJUSTMENT",
          description: input.description,
          quantity: "1.00",
          unit_amount: centsToMoney(Math.abs(residualCents)),
          total_amount: centsToMoney(residualCents),
          currency: estorno.currency,
          adjustment_of_charge_id: estorno.dailyChargeId,
          created_by: input.actorId ?? null,
          updated_by: input.actorId ?? null,
        },
      });
      const charge = mapCharge(chargeRow);
      const head = await this.lockProcess(input.tenantId, input.processId);
      await this.appendChargeEventTx(input.tenantId, input.processId, head!, {
        type: "ADJUSTMENT",
        payload: buildChargeEventPayload(charge),
        occurredAt: input.occurredAt,
        actorId: input.actorId,
      });
      reversed += 1;
    }
    return reversed;
  }

  // B-LEG-M03-CONFERENCIA-PERIODO — a liberação exige quitação em TODA linha exigível; a diária que a correção da
  // conferência zerou não tem o que pagar. Carimba só diária NÃO quitada, com ajuste apontando para ela e líquido zero.
  async stampReversedDailies(tenantId: string, processId: string, chargeIds: readonly string[], note: string, occurredAt: Date, actorId?: string): Promise<number> {
    if (chargeIds.length === 0) return 0;
    const locked = await this.lockProcess(tenantId, processId);
    if (!locked) {
      throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    return this.client.$executeRaw`
      UPDATE process_charges d
      SET settled_at = ${occurredAt}, settlement_note = ${note}, updated_by = ${actorId ?? null}::uuid, updated_at = now()
      WHERE d.tenant_id = ${tenantId}::uuid AND d.process_id = ${processId}::uuid
        AND d.id = ANY(${[...chargeIds]}::uuid[]) AND d.kind = 'DAILY' AND d.settled_at IS NULL
        AND d.total_amount + (
          SELECT SUM(a.total_amount) FROM process_charges a
          WHERE a.tenant_id = d.tenant_id AND a.process_id = d.process_id
            AND a.kind = 'ADJUSTMENT' AND a.client_action_id IS NULL AND a.adjustment_of_charge_id = d.id
        ) = 0
    `;
  }

  async accrueDailyCharge(input: AccrueDailyChargeInput): Promise<AccrueDailyChargeResult> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    // B-GRV-ANULADO-GERA-DIARIA — anulado não recebe diária por porta nenhuma; decidido SOB a trava, vale também para a corrida.
    if (locked.status === "CANCELLED") return { created: false };
    const periodSeq =
      input.duePeriodSeq === undefined
        ? await this.legacyDailyPeriodSeq(input.tenantId, input.processId, input.periodSeq, input.occurredAt)
        : await this.dueDailyPeriodSeq(input.tenantId, input.processId, input.duePeriodSeq, input.refDate, input.refDateOccurrence, input.occurredAt, input.excludedDailyIds);
    if (periodSeq === undefined) return { created: false };
    // B-GRV-DESCONTO-PARCIAL — lido sob a trava e ANTES de gravar a linha nova: depois dela, a última linha do dia seria ela mesma.
    const lines = await this.listCharges({ tenantId: input.tenantId, processId: input.processId });
    const unitCents = moneyToCents(input.unitAmount);
    const carriedCents = carriedDayAdjustmentCents(lines, input.refDate, unitCents); // ADJUSTMENT_FOLLOWS_DAY
    const chargeRow = await this.client.processCharge.create({ data: dailyChargeData(input, periodSeq) });
    const charge = mapCharge(chargeRow);
    await this.appendChargeEventTx(input.tenantId, input.processId, locked, {
      type: "CHARGE_ACCRUAL",
      payload: buildChargeEventPayload(charge),
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    if (carriedCents !== 0) {
      await this.createManualCharge({
        tenantId: input.tenantId,
        processId: input.processId,
        kind: "ADJUSTMENT",
        description: carriedAdjustmentDescription(input.refDate),
        quantity: "1.00",
        unitAmount: centsToMoney(Math.abs(carriedCents)),
        totalAmount: centsToMoney(carriedCents),
        currency: input.currency,
        adjustmentOfChargeId: charge.id,
        actorId: input.actorId,
        occurredAt: input.occurredAt,
      });
    }
    return { created: true, charge };
  }

  // As leituras, os lançamentos e a cadeia ficam na transação do ato que fecha as diárias.
  async accrueDailyChargesInTransaction(days: readonly DueDailyChargeInput[]): Promise<number> {
    const first = days[0];
    if (!first) return 0;
    const { tenantId, processId, occurredAt, actorId, excludedDailyIds } = first;
    const head = await this.lockProcess(tenantId, processId);
    if (!head) throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    if (head.status === "CANCELLED") return 0;
    const ctx = await this.loadAccrualContext(tenantId, processId);
    if (!ctx?.enteredAt) throw dailyNotDueUnderLockError();
    if (ctx.legacyHold) throw legacyHoldUnderLockError();
    const periods = computeDuePeriods(buildAccrualParams(ctx, effectiveAsOf(ctx.frozenAt, occurredAt)));
    const lines = [...await this.listCharges({ tenantId, processId })];
    let periodSeq = lines.reduce((max, line) => line.kind === "DAILY" ? Math.max(max, line.periodSeq ?? 0) : max, 0);
    const dailies: Prisma.ProcessChargeCreateManyInput[] = [];
    const adjustments: Prisma.ProcessChargeCreateManyInput[] = [];
    const booked: ProcessCharge[] = [];
    for (const day of days) {
      assertDueDailyPeriod(periods, day.duePeriodSeq, day.refDate, day.refDateOccurrence);
      if (!dailyUncoveredPeriodSeqs(lines, periods, excludedDailyIds).has(day.duePeriodSeq)) continue;
      const carriedCents = carriedDayAdjustmentCents(lines, day.refDate, moneyToCents(day.unitAmount));
      const daily: ProcessCharge = {
        id: randomUUID(), tenantId, processId, kind: "DAILY", periodSeq: ++periodSeq, refDate: day.refDate,
        quantity: "1.00", unitAmount: day.unitAmount, totalAmount: day.unitAmount, currency: day.currency,
        createdAt: occurredAt, updatedAt: occurredAt,
      };
      dailies.push({ id: daily.id, ...dailyChargeData(day, periodSeq) });
      booked.push(daily);
      lines.push(daily);
      if (carriedCents === 0) continue;
      const adjustment: ProcessCharge = {
        id: randomUUID(), tenantId, processId, kind: "ADJUSTMENT",
        description: carriedAdjustmentDescription(day.refDate), adjustmentOfChargeId: daily.id,
        quantity: "1.00", unitAmount: centsToMoney(Math.abs(carriedCents)), totalAmount: centsToMoney(carriedCents),
        currency: day.currency, createdAt: occurredAt, updatedAt: occurredAt,
      };
      adjustments.push({
        id: adjustment.id, tenant_id: tenantId, process_id: processId, kind: adjustment.kind,
        description: adjustment.description, adjustment_of_charge_id: daily.id, quantity: adjustment.quantity,
        unit_amount: adjustment.unitAmount, total_amount: adjustment.totalAmount, currency: adjustment.currency,
        created_by: actorId ?? null, updated_by: actorId ?? null,
      });
      booked.push(adjustment);
      lines.push(adjustment);
    }
    if (dailies.length === 0) return 0;
    if (adjustments.length > 0) await assertFiscalRitoInTx(this.client, tenantId, processId);
    await this.client.processCharge.createMany({ data: dailies });
    if (adjustments.length > 0) await this.client.processCharge.createMany({ data: adjustments });
    await this.appendBookedChargesTx(tenantId, processId, head, booked, occurredAt, actorId);
    return dailies.length;
  }

  // Via histórica (chamada direta ao repo): sob o lock do processo, re-checa a existência da diária (period_seq).
  // O partial-unique process_charges_daily_idem_key é o backstop de DB (raw-only) — nunca é ALCANÇADO sob o lock.
  private async legacyDailyPeriodSeq(tenantId: string, processId: string, periodSeq: number, occurredAt: Date): Promise<number | undefined> {
    const existing = await this.client.$queryRaw<Array<{ one: number }>>`
      SELECT 1 AS one FROM process_charges
      WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid
        AND kind = 'DAILY' AND period_seq = ${periodSeq}
      LIMIT 1
    `;
    if (existing.length > 0) return undefined;
    const lockedCtx = await this.loadAccrualContext(tenantId, processId);
    if (lockedCtx?.legacyHold) throw legacyHoldUnderLockError();
    if (lockedCtx?.enteredAt) {
      const lockedAsOf = effectiveAsOf(lockedCtx.frozenAt, occurredAt);
      const lockedDueCount = summarizeAccrual(buildAccrualParams(lockedCtx, lockedAsOf)).nAccrue;
      if (periodSeq > lockedDueCount) {
        throw new ChargeError(409, "CHARGE_CONFLICT", "daily_not_due_under_lock", "The daily charge is not due under the process lock (auction period open).");
      }
    }
    return periodSeq;
  }

  // A-01 — autoridade da idempotência, na MESMA tx do FOR UPDATE: reconfirma o horizonte vigente, confirma que a
  // ocorrência da refDate ainda não tem cobertura líquida positiva e aloca o próximo period_seq FÍSICO (max+1).
  private async dueDailyPeriodSeq(
    tenantId: string,
    processId: string,
    duePeriodSeq: number,
    refDate: string,
    refDateOccurrence: number,
    occurredAt: Date,
    excludedDailyIds?: ReadonlySet<string>,
  ): Promise<number | undefined> {
    const lockedCtx = await this.loadAccrualContext(tenantId, processId);
    if (!lockedCtx?.enteredAt) {
      throw dailyNotDueUnderLockError();
    }
    if (lockedCtx.legacyHold) throw legacyHoldUnderLockError(); // LEGACY_HOLD_LOCK
    const lockedAsOf = effectiveAsOf(lockedCtx.frozenAt, occurredAt);
    const periods = computeDuePeriods(buildAccrualParams(lockedCtx, lockedAsOf));
    assertDueDailyPeriod(periods, duePeriodSeq, refDate, refDateOccurrence);
    const lines = await this.listCharges({ tenantId, processId });
    if (!dailyUncoveredPeriodSeqs(lines, periods, excludedDailyIds).has(duePeriodSeq)) return undefined;
    return (await this.maxDailyPeriodSeq(tenantId, processId)) + 1;
  }

  // B-GRV-ANULADO-GERA-DIARIA — anulado antigo, sem `frozen_at`, conta como congelado na data da anulação.
  private listAccrualBases(tenantId: string, processIds: readonly string[]) {
    return this.client.$queryRaw<
      Array<{
        id: string;
        status: string;
        entered_at: Date | null;
        frozen_at: Date | null;
        timezone: string;
        scope: string;
        daily_model: string;
        daily_cap: string;
        daily_service_catalog_id: string | null;
        branch_id: string | null;
        entry_branch_id: string | null;
        vehicle_category: string | null;
        regime_daily_date_midnight_rule: boolean;
        regime_daily_date_overnight_rule: boolean;
        regime_daily_free_allowance: unknown;
        regime_daily_quantity_cap: unknown;
        daily_paid_stop_at: Date | null;
      }>
    >`
      SELECT ip.id, ${BILLING_ENTRY_SQL} AS entered_at, COALESCE(ip.frozen_at, ip.voided_at) AS frozen_at, COALESCE(entry_y.timezone, 'America/Sao_Paulo') AS timezone,
             ip.regime_scope AS scope, ip.regime_daily_model AS daily_model, ip.regime_daily_cap AS daily_cap,
             COALESCE(ip.regime_daily_service_catalog_id, jp.daily_service_catalog_id) AS daily_service_catalog_id,
             y.branch_id, entry_y.branch_id AS entry_branch_id, ip.vehicle_category,
             ip.regime_daily_date_midnight_rule, ip.regime_daily_date_overnight_rule,
             ip.regime_daily_free_allowance, ip.regime_daily_quantity_cap, ip.status, ip.daily_paid_stop_at
      FROM impound_processes ip
      JOIN jurisdiction_profiles jp ON jp.tenant_id = ip.tenant_id AND jp.id = ip.profile_id
      LEFT JOIN yards y ON y.tenant_id = ip.tenant_id AND y.id = ip.yard_id
      LEFT JOIN yards entry_y ON entry_y.tenant_id = ip.tenant_id AND entry_y.id = ${ENTRY_YARD_ID_SQL}
      WHERE ip.tenant_id = ${tenantId}::uuid AND ip.id = ANY(${processIds}::uuid[])
    `;
  }

  async loadAccrualContext(tenantId: string, processId: string): Promise<AccrualContext | undefined> {
    const [row] = await this.listAccrualBases(tenantId, [processId]);
    if (!row) return undefined;
    const suspensionRows = await this.client.$queryRaw<AccrualSuspensionRow[]>`
      SELECT started_at, ended_at, reason
      FROM impound_daily_suspensions
      WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid
      ORDER BY started_at ASC
    `;
    const legacyBasis = await readLegacyChargeBasisTx(this.client as Prisma.TransactionClient, tenantId, processId);
    const ledger = legacyBasis?.paidStopCandidate ? await this.listCharges({ tenantId, processId }) : []; // só quem pagou tudo no antigo
    return this.mapAccrualContext(tenantId, row, suspensionRows, legacyBasis, ledger);
  }

  async projectAuctionStatements<T>(
    actor: ChargeActorContext,
    processIds: readonly string[],
    project: (context: AccrualContext, lines: readonly ProcessCharge[], resolve: TariffResolver) => Promise<T>,
  ): Promise<ReadonlyMap<string, T>> {
    if (processIds.length === 0) return new Map();
    const tx = this.client as Prisma.TransactionClient;
    const { tenantId } = actor;
    const locked = await tx.$queryRaw<Array<{ id: string; yard_id: string | null; profile_id: string }>>`
      SELECT id, yard_id, profile_id FROM impound_processes
      WHERE tenant_id = ${tenantId}::uuid AND id = ANY(${processIds}::uuid[])
      ORDER BY id FOR SHARE
    `;
    if (locked.length !== processIds.length) throw chargeProcessNotFoundError();
    await assertChargeProcessInScopeInTx(tx, actor, locked, chargeProcessNotFoundError);
    const [bases, suspensions, chargeRows, legacy] = await Promise.all([
      this.listAccrualBases(tenantId, processIds),
      tx.impoundDailySuspension.findMany({
        where: { tenant_id: tenantId, process_id: { in: [...processIds] } },
        orderBy: { started_at: "asc" },
      }),
      tx.processCharge.findMany({
        where: { tenant_id: tenantId, process_id: { in: [...processIds] } },
        orderBy: [{ kind: "asc" }, { period_seq: "asc" }, { created_at: "asc" }],
      }),
      readLegacyAuctionFacts(tx, tenantId, processIds, true),
    ]);
    if (bases.length !== processIds.length) throw chargeProcessNotFoundError();
    const suspensionByProcess = groupChargeRows(suspensions);
    const chargesByProcess = groupChargeRows(chargeRows);
    const resolve = await loadAuctionTariffResolver(tx, tenantId, bases.flatMap((row) =>
      row.daily_service_catalog_id === null ? [] : [row.daily_service_catalog_id]));
    return new Map(await Promise.all(bases.map(async (row) => {
      const lines = (chargesByProcess.get(row.id) ?? []).map(mapCharge);
      const context = this.mapAccrualContext(tenantId, row, suspensionByProcess.get(row.id) ?? [],
        legacy.get(row.id)?.basis ?? null, lines);
      return [row.id, await project(context, lines, resolve)] as const;
    })));
  }

  private mapAccrualContext(
    tenantId: string,
    row: Awaited<ReturnType<PrismaChargeRepository["listAccrualBases"]>>[number],
    suspensionRows: readonly AccrualSuspensionRow[],
    legacyBasis: Awaited<ReturnType<typeof readLegacyChargeBasisTx>>,
    ledger: readonly ProcessCharge[],
  ): AccrualContext {
    return {
      tenantId,
      processId: row.id,
      ...legacyAccrualFields(legacyBasis, ledger, row.timezone),
      processStatus: row.status,
      enteredAt: row.entered_at ?? undefined,
      frozenAt: row.frozen_at ?? undefined,
      dailyPaidStopAt: row.daily_paid_stop_at ?? undefined,
      timezone: row.timezone,
      scope: row.scope as ProfileScope,
      model: row.daily_model as DailyModel,
      cap: row.daily_cap as DailyCap,
      dailyServiceCatalogId: row.daily_service_catalog_id ?? undefined,
      dailyDateMidnightRule: row.regime_daily_date_midnight_rule === true,
      dailyDateOvernightRule: row.regime_daily_date_overnight_rule === true,
      dailyFreeAllowance: toTermNumber(row.regime_daily_free_allowance),
      dailyItemCap: toTermNumber(row.regime_daily_quantity_cap),
      branchId: row.branch_id ?? undefined,
      entryBranchId: row.entry_branch_id,
      vehicleCategory: row.vehicle_category ?? undefined,
      suspensions: suspensionRows.map(toAccrualSuspension),
    };
  }

  async listAccrualCandidates(tenantId: string, limit: number, afterId?: string): Promise<readonly string[]> {
    const rows = await this.client.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM impound_processes
      WHERE ${accrualCandidateWhere(tenantId)} ${afterCursor(afterId)}
      ORDER BY id ASC
      LIMIT ${limit}
    `;
    return rows.map((row) => row.id);
  }

  async countAccrualCandidatesAfter(tenantId: string, afterId?: string): Promise<number> {
    const [row] = await this.client.$queryRaw<Array<{ total: number }>>`
      SELECT count(*)::int AS total FROM impound_processes
      WHERE ${accrualCandidateWhere(tenantId)} ${afterCursor(afterId)}
    `;
    return row?.total ?? 0;
  }

  // Toma a volta da organização sob trava nominada (só esta transação curta). Prazos no relógio do BANCO:
  // clock_timestamp(), porque now() é a hora do início da transação e a trava pode ter feito esperar.
  async claimRun(input: ClaimRunInput): Promise<ClaimRunResult> {
    await acquireNamedLockExclusive(this.client as Prisma.TransactionClient, `daily_accrual_run:${input.tenantId}`);
    // `running` sem reserva é resto da versão anterior, que não gravava o ponto: fecha e começa outra.
    await this.client.$executeRaw`
      UPDATE daily_accrual_runs SET status = 'failed', finished_at = clock_timestamp()
      WHERE tenant_id = ${input.tenantId}::uuid AND status = 'running' AND lease_token IS NULL
    `;
    // Tomada numa sentença só, com a situação e a reserva vencida no filtro: o ponto atrasado de quem estava com a volta
    // (que não passa pela trava da organização) ou grava antes, e o filtro é reavaliado sobre a linha nova, ou não grava.
    // A volta nunca recua. O RETURNING devolve o ponto da linha efetivamente tomada.
    const [taken] = await this.client.$queryRaw<TakenRunRow[]>`
      UPDATE daily_accrual_runs
      SET status = 'running', lease_token = ${input.token}::uuid,
          lease_until = clock_timestamp() + make_interval(secs => ${input.leaseMs / 1000}::double precision),
          last_progress_at = clock_timestamp(), remaining_count = NULL, slice_count = slice_count + 1
      WHERE tenant_id = ${input.tenantId}::uuid
        AND id = (
          SELECT id FROM daily_accrual_runs
          WHERE tenant_id = ${input.tenantId}::uuid AND status IN ('running', 'partial')
          ORDER BY started_at DESC, id DESC
          LIMIT 1
        )
        AND status IN ('running', 'partial')
        AND (lease_until IS NULL OR lease_until <= clock_timestamp())
      RETURNING id, cursor_process_id, processed_count, accrued_count, error_count
    `;
    if (taken) {
      return {
        kind: "claimed",
        runId: taken.id,
        cursorProcessId: taken.cursor_process_id ?? undefined,
        processedCount: taken.processed_count,
        accruedCount: taken.accrued_count,
        errorCount: taken.error_count,
      };
    }
    // Zero linha tomada: ou alguém está com a volta aberta, ou não há volta aberta.
    const [open] = await this.client.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM daily_accrual_runs
      WHERE tenant_id = ${input.tenantId}::uuid AND status IN ('running', 'partial')
      LIMIT 1
    `;
    if (open) return { kind: "busy" };
    const [lastCompleted] = await this.client.$queryRaw<Array<{ too_recent: boolean }>>`
      SELECT finished_at > clock_timestamp() - make_interval(secs => ${input.minIntervalMs / 1000}::double precision) AS too_recent
      FROM daily_accrual_runs
      WHERE tenant_id = ${input.tenantId}::uuid AND status = 'completed' AND finished_at IS NOT NULL
      ORDER BY finished_at DESC
      LIMIT 1
    `;
    if (lastCompleted?.too_recent) return { kind: "not_due" };
    const [created] = await this.client.$queryRaw<Array<{ id: string }>>`
      INSERT INTO daily_accrual_runs (tenant_id, run_date, status, lease_token, lease_until, last_progress_at, slice_count)
      VALUES (${input.tenantId}::uuid, ${input.runDate}::date, 'running', ${input.token}::uuid,
              clock_timestamp() + make_interval(secs => ${input.leaseMs / 1000}::double precision), clock_timestamp(), 1)
      RETURNING id
    `;
    return { kind: "claimed", runId: created.id, processedCount: 0, accruedCount: 0, errorCount: 0 };
  }

  // O token no filtro é a prova de posse: outra passada tomou a volta ⇒ zero linha ⇒ `false`, sem gravar nada.
  async checkpointRun(input: CheckpointRunInput): Promise<boolean> {
    const open = input.status === "running";
    const completed = input.status === "completed";
    const affected = await this.client.$executeRaw`
      UPDATE daily_accrual_runs
      SET status = ${input.status},
          cursor_process_id = ${input.cursorProcessId ?? null}::uuid,
          processed_count = ${input.processedCount}::int,
          accrued_count = ${input.accruedCount}::int,
          error_count = ${input.errorCount}::int,
          remaining_count = ${input.remainingCount ?? null}::int,
          last_progress_at = clock_timestamp(),
          lease_token = CASE WHEN ${open}::boolean THEN lease_token END,
          lease_until = CASE WHEN ${open}::boolean
            THEN clock_timestamp() + make_interval(secs => ${input.leaseMs / 1000}::double precision) END,
          finished_at = CASE WHEN ${completed}::boolean THEN clock_timestamp() END
      WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.runId}::uuid AND lease_token = ${input.token}::uuid
    `;
    return affected === 1;
  }

  async lastAccrualProgressAt(tenantId: string): Promise<Date | undefined> {
    const [row] = await this.client.$queryRaw<Array<{ at: Date | null }>>`
      SELECT max(last_progress_at) AS at FROM daily_accrual_runs WHERE tenant_id = ${tenantId}::uuid
    `;
    return row?.at ?? undefined;
  }

  // SELECT ... FOR UPDATE do processo — serializa appends concorrentes no MESMO processo (anti-corrida da cadeia).
  // B-LEG-M03-04a — variante PÚBLICA para o ato de quitação: além de travar, devolve o recorte que o ato
  // precisa (status do corte de leilão + identificação do pagador para o recibo). A ordem global de locks é
  // advisory de período → processo (aqui) → título (na unidade financeira).
  async findProcessForUpdate(tenantId: string, processId: string): Promise<SettlementProcessRef | undefined> {
    const rows = await this.client.$queryRaw<
      Array<{
        status: string;
        owner_name: string | null;
        driver_name: string | null;
        vehicle_plate: string | null;
        yard_id: string | null;
        profile_id: string;
      }>
    >`
      SELECT status, owner_name, driver_name, vehicle_plate, yard_id, profile_id
      FROM impound_processes
      WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid
      FOR UPDATE
    `;
    const row = rows[0];
    if (!row) return undefined;
    return {
      status: row.status,
      ownerName: row.owner_name ?? undefined,
      driverName: row.driver_name ?? undefined,
      vehiclePlate: row.vehicle_plate ?? undefined,
      yardId: row.yard_id,
      profileId: row.profile_id,
    };
  }

  async undoReleasedInYard(input: { tenantId: string; processId: string; spotId: string; yardId: string | null; actorId: string; occurredAt: Date }): Promise<void> {
    const head = await this.lockProcess(input.tenantId, input.processId);
    if (!head || head.status !== "RELEASED") throw settlementStateChangedError();
    // A reentrada e a revogação pós-saída também travam a origem antes de criar o retorno.
    const openReturn = await this.client.impoundProcess.findFirst({
      where: { tenant_id: input.tenantId, origin_process_id: input.processId, voided_at: null, status: { in: [...OPEN_PROCESS_STATUSES] } },
      select: { id: true },
    });
    if (openReturn) throw reversalReturnInProgressError();
    const spot = await this.client.yardSpot.findFirst({ where: { tenant_id: input.tenantId, id: input.spotId }, include: { area: true } });
    if (!spot || spot.status !== "FREE" || !input.yardId || spot.area.yard_id !== input.yardId) throw new ChargeError(409, "CHARGE_CONFLICT", "spot_not_available", "The spot is not available in this yard.");
    await this.client.impoundProcess.update({ where: { id: input.processId }, data: { status: "ACTIVE_CUSTODY", frozen_at: null, billing_entry_locked_at: null, billing_entered_at: null, updated_by: input.actorId } });
    await this.appendChargeEventTx(input.tenantId, input.processId, head, { type: "STATUS_CHANGE", payload: { from: "RELEASED", to: "ACTIVE_CUSTODY", reason: "settlement_reversal" }, occurredAt: input.occurredAt, actorId: input.actorId });
    const { PrismaYardRepository } = await import("../yard/yard-prisma.repository.js");
    await new PrismaYardRepository(this.client).allocate({ tenantId: input.tenantId, spotId: input.spotId, processId: input.processId, actorId: input.actorId });
    const current = await this.lockProcess(input.tenantId, input.processId);
    await this.appendChargeEventTx(input.tenantId, input.processId, current!, { type: "SPOT_ASSIGNED", payload: { spotId: input.spotId }, occurredAt: input.occurredAt, actorId: input.actorId });
  }

  // B-LEG-M03-03r — recorte de pátio do ator decidido NESTA transação sobre o processo já travado pelo chamador.
  async assertActorScopeOnLockedProcess(actor: ChargeActorContext, process: SettlementProcessRef): Promise<ChargeLockedYardScope> {
    return assertChargeProcessInScopeInTx(this.client as Prisma.TransactionClient, actor, {
      yard_id: process.yardId ?? null,
      profile_id: process.profileId ?? "",
    });
  }

  // B-LEG-M03-03r — a unidade de remoção trava o processo e decide o recorte do ator ANTES do replay e de qualquer
  // escrita; as travas seguem até o fim da unidade (createRemovalCharge retoma a mesma trava, reentrante).
  async lockProcessAndAssertScope(actor: ChargeActorContext, processId: string): Promise<void> {
    const locked = await this.lockProcess(actor.tenantId, processId);
    if (!locked) {
      throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    await assertChargeProcessInScopeInTx(this.client as Prisma.TransactionClient, actor, locked);
  }

  // B-LEG-M03-03r — unidade de leitura de dinheiro: processo FOR SHARE (estável contra a troca de pátio, que trava o
  // processo FOR UPDATE) → a guarda trava pátio e ator FOR SHARE e relê as concessões. Processo ausente = 404.
  async lockProcessForActorRead(tenantId: string, processId: string): Promise<{ yard_id: string | null; profile_id: string } | undefined> {
    const rows = await this.client.$queryRaw<Array<{ yard_id: string | null; profile_id: string }>>`
      SELECT yard_id, profile_id
      FROM impound_processes
      WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid
      FOR SHARE
    `;
    return rows[0];
  }

  private async lockProcess(tenantId: string, processId: string): Promise<LockedProcessRow | undefined> {
    const rows = await this.client.$queryRaw<LockedProcessRow[]>`
      SELECT status, custody_seq_head, custody_hash_head, entered_at, yard_id, profile_id
      FROM impound_processes
      WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid
      FOR UPDATE
    `;
    return rows[0];
  }

  // REPLICA FIEL de impound-prisma.repository.ts:insertEventTx (reusando as PURAS): computa seq/prev/hash, INSERE
  // o custody_event, atualiza a âncora custody_seq_head/custody_hash_head e grava o cross-anchor em audit_logs
  // (MESMA action/entity/metadata do impound → o verifyChain reconcilia e continua `valid` após CHARGE_ACCRUAL).
  private async appendChargeEventTx(
    tenantId: string,
    processId: string,
    head: LockedProcessRow,
    draft: ChargeEventDraft,
  ): Promise<void> {
    const seq = head.custody_seq_head + 1;
    const prevHash = head.custody_hash_head ?? genesisHash(tenantId, processId);
    const data = chargeEventData(tenantId, processId, seq, prevHash, draft);
    const eventRow = await this.client.custodyEvent.create({ data });
    await this.client.impoundProcess.update({
      where: { id: processId },
      data: { custody_seq_head: seq, custody_hash_head: data.hash },
    });
    await this.client.auditLog.create({ data: chargeEventAuditData({ ...data, id: eventRow.id }) });
  }

  private async appendBookedChargesTx(
    tenantId: string, processId: string, head: LockedProcessRow, charges: readonly ProcessCharge[],
    occurredAt: Date, actorId?: string,
  ): Promise<void> {
    let seq = head.custody_seq_head;
    let prevHash = head.custody_hash_head ?? genesisHash(tenantId, processId);
    const events = charges.map((charge) => {
      const event = chargeEventData(tenantId, processId, ++seq, prevHash, {
        type: chargeEventType(charge.kind), payload: buildChargeEventPayload(charge), occurredAt, actorId,
      });
      prevHash = event.hash;
      return { id: randomUUID(), ...event };
    });
    await this.client.custodyEvent.createMany({ data: events });
    await this.client.impoundProcess.update({
      where: { id: processId },
      data: { custody_seq_head: seq, custody_hash_head: prevHash },
    });
    await this.client.auditLog.createMany({ data: events.map(chargeEventAuditData) });
  }
}

function groupChargeRows<T extends { process_id: string }>(rows: readonly T[]): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const group = grouped.get(row.process_id);
    if (group) group.push(row);
    else grouped.set(row.process_id, [row]);
  }
  return grouped;
}

async function loadAuctionTariffResolver(
  tx: Prisma.TransactionClient, tenantId: string, serviceIds: readonly string[],
): Promise<TariffResolver> {
  const tables = await tx.priceTable.findMany({
    where: { tenant_id: tenantId, status: "published", is_active: true },
    select: { id: true, scope: true, vehicle_category: true, branch_id: true, valid_from: true, valid_to: true },
  });
  const tariffs = (await tx.tariff.findMany({
    where: {
      tenant_id: tenantId, is_active: true, billing_mode: "DAILY", customer_id: null,
      price_table_id: { in: tables.map((table) => table.id) },
      service_catalog_id: { in: [...new Set(serviceIds)] },
    },
  })).map(mapTariffRecord);
  return (input) => resolveTariff({
    findApplicable: async (_tenantId, serviceId, customerId, tableIds, date = input.date) =>
      pickApplicableTariff(tariffs.filter((tariff) => tariff.serviceCatalogId === serviceId
        && tariff.priceTableId !== undefined && tableIds.has(tariff.priceTableId)
        && (!tariff.validFrom || tariff.validFrom <= date) && (!tariff.validTo || tariff.validTo >= date)), customerId),
  }, async ({ branchId, scope, vehicleCategory, date }) => new Set(tables.filter((table) =>
    table.branch_id === branchId && table.scope === scope && table.vehicle_category === vehicleCategory
    && (!table.valid_from || table.valid_from <= date) && (!table.valid_to || table.valid_to >= date))
    .map((table) => table.id)), input);
}

// Wrapper RLS: cada método abre uma tx com app.current_tenant_id. Os appends rodam TODO o fluxo (FOR UPDATE +
// insert + head + cross-anchor) numa só tx.
export class RlsPrismaChargeRepository implements ChargeRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  // B-LEG-M03-03r — unidade de leitura de dinheiro de um ator: UMA transação RLS, processo/pátio/ator travados até a
  // última leitura; a guarda de pátio é chamada pelo serviço (assertActorInScope) antes da consulta ao ledger.
  readonly actorReadUnit: ChargeActorReadUnitRunner = {
    run: <T>(actor: ChargeActorContext, processId: string, notFound: () => ChargeError, work: (scope: ChargeActorReadScope) => Promise<T>) =>
      withTenantRls(this.prismaClient, actor.tenantId, async (tx) => {
        const charges = new PrismaChargeRepository(tx);
        const locked = await charges.lockProcessForActorRead(actor.tenantId, processId);
        if (!locked) throw notFound();
        // B-GRV-PATIO-INTEGRACOES — a leitura de dinheiro não usa a conta do pátio: aguarda a guarda e descarta o retorno.
        return work({
          charges,
          yard: { id: locked.yard_id, spots: new PrismaYardRepository(tx) },
          settlements: new PrismaManualSettlementStore(tx),
          readLegacyRemovalState: () => readLegacyRemovalStateTx(tx, actor.tenantId, processId),
          assertActorInScope: async () => {
            await assertChargeProcessInScopeInTx(tx, actor, locked, notFound);
          },
          resolveProjectionTariff: (input) => resolveTariff(
            new PrismaTariffRepository(tx),
            (bucket) => resolvePublishedPriceTableIdsScoped(new PrismaPriceTableRepository(tx), bucket),
            input,
          ),
          countStuckNfse: async (now) => {
            if (!locked.yard_id) return 0;
            const { countStuckNfseInTx } = await import("../fiscal/fiscal-document-prisma.repository.js");
            return countStuckNfseInTx(tx, actor.tenantId, locked.yard_id, now);
          },
        });
      }),
  };

  listCharges(input: ListChargesInput): Promise<readonly ProcessCharge[]> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaChargeRepository(tx).listCharges(input));
  }

  maxDailyPeriodSeq(tenantId: string, processId: string): Promise<number> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaChargeRepository(tx).maxDailyPeriodSeq(tenantId, processId));
  }

  createManualCharge(input: CreateManualChargeInput): Promise<ProcessCharge> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaChargeRepository(tx).createManualCharge(input));
  }

  findManualChargeByAction(tenantId: string, manualActionId: string): Promise<StoredManualCharge | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaChargeRepository(tx).findManualChargeByAction(tenantId, manualActionId));
  }

  findRemovalByClientAction(tenantId: string, clientActionId: string): Promise<ProcessCharge | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaChargeRepository(tx).findRemovalByClientAction(tenantId, clientActionId),
    );
  }

  createRemovalCharge(input: CreateRemovalChargeInput): Promise<ProcessCharge> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaChargeRepository(tx).createRemovalCharge(input));
  }

  reconcileRemovalExit(
    input: ReconcileRemovalExitInput,
    resolveTarget: RemovalExitTargetResolver,
  ): Promise<ReconcileRemovalExitResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) =>
      new PrismaChargeRepository(tx).reconcileRemovalExit(input, resolveTarget),
    );
  }

  createChargeWithItem(input: CreateChargeWithItemInput): Promise<ProcessCharge> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaChargeRepository(tx).createChargeWithItem(input));
  }

  registerEntryComposition(input: RegisterEntryCompositionInput): Promise<RegisterEntryCompositionResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaChargeRepository(tx).registerEntryComposition(input));
  }

  getEntryComposition(tenantId: string, processId: string): Promise<EntryCompositionReceipt | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaChargeRepository(tx).getEntryComposition(tenantId, processId));
  }

  settleProcess(input: SettleProcessInput): Promise<SettleResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaChargeRepository(tx).settleProcess(input));
  }

  reverseDailyCharges(input: ReverseDailyChargesInput): Promise<number> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaChargeRepository(tx).reverseDailyCharges(input));
  }

  accrueDailyCharge(input: AccrueDailyChargeInput): Promise<AccrueDailyChargeResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaChargeRepository(tx).accrueDailyCharge(input));
  }

  loadAccrualContext(tenantId: string, processId: string): Promise<AccrualContext | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaChargeRepository(tx).loadAccrualContext(tenantId, processId));
  }

  listAccrualCandidates(tenantId: string, limit: number, afterId?: string): Promise<readonly string[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaChargeRepository(tx).listAccrualCandidates(tenantId, limit, afterId));
  }

  countAccrualCandidatesAfter(tenantId: string, afterId?: string): Promise<number> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaChargeRepository(tx).countAccrualCandidatesAfter(tenantId, afterId));
  }

  claimRun(input: ClaimRunInput): Promise<ClaimRunResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaChargeRepository(tx).claimRun(input));
  }

  checkpointRun(input: CheckpointRunInput): Promise<boolean> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaChargeRepository(tx).checkpointRun(input));
  }

  lastAccrualProgressAt(tenantId: string): Promise<Date | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaChargeRepository(tx).lastAccrualProgressAt(tenantId));
  }
}

export async function createPrismaChargeRepository(): Promise<RlsPrismaChargeRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaChargeRepository(prisma);
}

export class PrismaRemovalUnitRunner implements RemovalUnitRunner {
  constructor(private readonly prismaClient: PrismaClient) {}

  run<T>(tenantId: string, work: (context: RemovalUnitContext) => Promise<T>): Promise<T> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const tariffRepo = new PrismaTariffRepository(tx);
      const priceRepo = new PrismaPriceTableRepository(tx);
      const txFacade = {
        $transaction: async <R>(callback: (inner: Prisma.TransactionClient) => Promise<R>) => callback(tx),
      } as unknown as PrismaClient;
      const charges = new PrismaChargeRepository(tx);
      return work({
        charges,
        lockProcessAndAssertScope: (actor, processId) => charges.lockProcessAndAssertScope(actor, processId),
        assertLegacyRemovalAllowed: (orgId, processId) => assertLegacyRemovalAllowedTx(tx, orgId, processId),
        resolveCatalog: createPrismaRemovalCatalogResolver(txFacade),
        tariffRepo,
        scopedResolver: (input) => resolvePublishedPriceTableIdsScoped(priceRepo, input),
        recordTieBreak: async (trace, actorUserId) => {
          await tx.auditLog.create({
            data: {
              tenant_id: tenantId,
              actor_user_id: actorUserId ?? null,
              action: "charging.removal_tariff.tie_break",
              entity: "process_charge",
              metadata: {
                winnerId: trace.winnerId,
                candidateIds: [...trace.candidateIds],
                inputs: trace.inputs,
                criterion: "customer_valid_from_created_at_id",
              },
            },
          });
        },
      });
    });
  }

  peekRemoval(tenantId: string, clientActionId: string): Promise<ProcessCharge | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaChargeRepository(tx).findRemovalByClientAction(tenantId, clientActionId),
    );
  }
}

export async function createPrismaRemovalUnitRunner(): Promise<PrismaRemovalUnitRunner> {
  const { prisma } = await import("../../database/prisma.js");
  return new PrismaRemovalUnitRunner(prisma);
}

// ── mappers ─────────────────────────────────────────────────────────────────────────────────────────────────
function mapEntryReceipt(row: {
  tenant_id: string; actor_user_id: string; client_action_id: string; process_id: string;
  request_hash: string; exempt: boolean; exemption_reason: string | null; result_charge_ids: Prisma.JsonValue; created_at: Date;
}): EntryCompositionReceipt {
  const chargeIds = Array.isArray(row.result_charge_ids)
    ? row.result_charge_ids.filter((value): value is string => typeof value === "string")
    : [];
  return {
    tenantId: row.tenant_id, actorUserId: row.actor_user_id, clientActionId: row.client_action_id,
    processId: row.process_id, requestHash: row.request_hash, exempt: row.exempt,
    exemptionReason: row.exemption_reason ?? undefined, chargeIds, createdAt: row.created_at,
  };
}

type ChargeRecord = {
  readonly id: string;
  readonly tenant_id: string;
  readonly process_id: string;
  readonly kind: string;
  readonly period_seq: number | null;
  readonly ref_date: Date | null;
  readonly description: string | null;
  readonly quantity: Prisma.Decimal;
  readonly unit_amount: Prisma.Decimal;
  readonly total_amount: Prisma.Decimal;
  readonly paid_amount: Prisma.Decimal;
  readonly currency: string;
  readonly tariff_id: string | null;
  readonly service_catalog_id: string | null;
  readonly billing_mode: string | null;
  readonly informed_quantity: Prisma.Decimal | null;
  readonly franchise_applied: Prisma.Decimal | null;
  readonly cap_applied: Prisma.Decimal | null;
  readonly cap_base_quantity: Prisma.Decimal | null;
  readonly client_action_id: string | null;
  readonly adjustment_of_charge_id: string | null;
  readonly settled_at: Date | null;
  readonly settlement_note: string | null;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
};

function mapCharge(record: ChargeRecord): ProcessCharge {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    processId: record.process_id,
    kind: record.kind as ProcessCharge["kind"],
    periodSeq: record.period_seq ?? undefined,
    refDate: record.ref_date ? dbDateToStr(record.ref_date) : undefined,
    description: record.description ?? undefined,
    quantity: toMoneyString(Number(record.quantity)),
    unitAmount: toMoneyString(Number(record.unit_amount)),
    totalAmount: record.total_amount.toFixed(2),
    ...(record.paid_amount && Number(record.paid_amount) > 0 ? { paidAmount: record.paid_amount.toFixed(2) } : {}),
    currency: record.currency,
    tariffId: record.tariff_id ?? undefined,
    serviceCatalogId: record.service_catalog_id ?? undefined,
    billingMode: record.billing_mode ?? undefined,
    informedQuantity: record.informed_quantity !== null ? toMoneyString(Number(record.informed_quantity)) : undefined,
    franchiseApplied: record.franchise_applied !== null ? toMoneyString(Number(record.franchise_applied)) : undefined,
    capApplied: record.cap_applied !== null ? toMoneyString(Number(record.cap_applied)) : undefined,
    capBaseQuantity: record.cap_base_quantity !== null ? toMoneyString(Number(record.cap_base_quantity)) : undefined,
    clientActionId: record.client_action_id ?? undefined,
    adjustmentOfChargeId: record.adjustment_of_charge_id ?? undefined,
    settledAt: record.settled_at ?? undefined,
    settlementNote: record.settlement_note ?? undefined,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

// @db.Date ↔ "YYYY-MM-DD" (armazenado como UTC midnight).
function refDateToDb(refDate: string | undefined): Date | null {
  return refDate ? new Date(`${refDate}T00:00:00.000Z`) : null;
}

function dbDateToStr(value: Date): string {
  return value.toISOString().slice(0, 10);
}

// ── B-LEG-M03-04a — ATO de quitação manual no balcão (Prisma, ligado à transação do ato) ──────────────────

const onlineAllocationSelect = {
  orderBy: [{ money_event: { occurred_at: "asc" } }, { money_event_id: "asc" }],
  select: { money_event_id: true, service_cents: true, money_event: { select: {
    entry_id: true, occurred_at: true, posting_date: true,
  } } },
} satisfies Prisma.ImpoundManualSettlement$online_allocationsArgs;

type OnlineAllocationRecord = {
  money_event_id: string;
  service_cents: bigint;
  money_event: { entry_id: string | null; occurred_at: Date; posting_date: Date | null };
};

type SettlementRecord = {
  readonly online_allocations?: readonly OnlineAllocationRecord[];
  readonly online_unlinks?: readonly Prisma.ImpoundOnlineSettlementUnlinkGetPayload<Record<never, never>>[];
  readonly id: string;
  readonly origin: string;
  readonly payment_intent_id: string | null;
  readonly receipt_id: string | null;
  readonly act_n: number | null;
  readonly posting_date: Date | null;
  readonly tenant_id: string;
  readonly process_id: string;
  readonly actor_user_id: string | null;
  readonly public_principal_id: string | null;
  readonly client_action_id: string;
  readonly request_fingerprint: string;
  readonly title_id: string;
  readonly entry_id: string;
  readonly account_id: string;
  readonly payment_method: string;
  readonly amount: Prisma.Decimal;
  readonly paid_at: Date;
  readonly receipt_snapshot: Prisma.JsonValue;
  readonly created_at: Date;
};

function mapOnlineUnlink(row: Prisma.ImpoundOnlineSettlementUnlinkGetPayload<Record<never, never>>): import("./charge.types.js").OnlineSettlementUnlink {
  const fields = {
    tenantId: row.tenant_id, receiptId: row.receipt_id, settlementId: row.settlement_id,
    occurredAt: row.occurred_at, postingDate: dbDateToStr(row.posting_date),
  };
  return row.reason === "refund"
    ? { ...fields, reason: "refund", triggerMoneyEventId: row.trigger_money_event_id! }
    : { ...fields, reason: "dispute", disputeId: row.dispute_id! };
}

function mapStoredSettlement(record: SettlementRecord, lines: readonly StoredManualSettlementLine[]): StoredManualSettlement {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    processId: record.process_id,
    actorUserId: record.actor_user_id ?? undefined,
    ...(record.public_principal_id ? { publicPrincipalId: record.public_principal_id } : {}),
    clientActionId: record.client_action_id,
    requestFingerprint: record.request_fingerprint,
    titleId: record.title_id,
    entryId: record.entry_id,
    accountId: record.account_id,
    paymentMethod: record.payment_method,
    amount: toMoneyString(Number(record.amount)),
    paidAt: record.paid_at,
    receipt: record.receipt_snapshot as unknown as ManualSettlementReceipt,
    origin: record.origin === "online" ? "online" : "counter",
    paymentIntentId: record.payment_intent_id,
    receiptId: record.receipt_id,
    actNumber: record.act_n,
    ...(record.online_unlinks?.length ? { onlineUnlinked: true, onlineUnlink: mapOnlineUnlink(record.online_unlinks[0]!) } : {}),
    postingDate: record.posting_date ? dbDateToStr(record.posting_date) : null,
    ...(record.origin === "online" && record.online_allocations?.length ? {
      allocations: record.online_allocations.map(({ money_event_id, service_cents, money_event }) => {
        if (!money_event.entry_id || !money_event.posting_date) throw new Error("Settlement source is missing its posting.");
        return {
          moneyEventId: money_event_id, serviceCents: Number(service_cents), entryId: money_event.entry_id,
          occurredAt: money_event.occurred_at.toISOString(), postingDate: dbDateToStr(money_event.posting_date),
        };
      }),
    } : {}),
    lines,
    createdAt: record.created_at,
  };
}

/** Depósito do ato ligado à tx corrente. P2002 (ação/recebimento/linha) vira o erro-marcador: a tx já foi
 * abortada pelo próprio Postgres e o serviço decide replay × 409 relendo o vencedor FORA dela. */
export class PrismaManualSettlementStore implements ManualSettlementStore {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  async insert(input: InsertManualSettlementInput): Promise<StoredManualSettlement> {
    try {
      const record = await this.tx.impoundManualSettlement.create({
        data: {
          id: input.id,
          tenant_id: input.tenantId,
          process_id: input.processId,
          actor_user_id: input.actorUserId ?? null,
          public_principal_id: input.publicPrincipalId ?? null,
          client_action_id: input.clientActionId,
          request_fingerprint: input.requestFingerprint,
          title_id: input.titleId,
          entry_id: input.entryId,
          account_id: input.accountId,
          payment_method: input.paymentMethod,
          amount: input.amount,
          paid_at: input.paidAt,
          receipt_snapshot: input.receipt as unknown as Prisma.InputJsonValue,
          origin: input.origin ?? "counter",
          ...(input.origin === "online" ? {
            payment_intent_id: input.paymentIntentId,
            receipt_id: input.receiptId,
            act_n: input.actNumber,
            posting_date: new Date(input.postingDate + "T00:00:00.000Z"),
            ...(input.allocations?.length ? { online_allocations: {
              create: input.allocations.map((item) => ({ money_event_id: item.moneyEventId, service_cents: item.serviceCents })),
            } } : {}),
          } : {}),
          created_by: input.createdBy ?? null,
          // F2b — o instante do ato é o MESMO copiado para `issuedAt` do recibo v2.
          ...(input.createdAt ? { created_at: input.createdAt } : {}),
          // tenant_id/settlement_id da linha vêm da relação composta (não são setáveis no create aninhado).
          lines: {
            create: input.lines.map((line) => ({
              charge_id: line.chargeId,
              amount: line.amount,
            })),
          },
        },
        include: { online_allocations: onlineAllocationSelect },
      });
      return mapStoredSettlement(record, input.lines);
    } catch (error) {
      if (typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002") {
        const target = (error as { meta?: { target?: unknown } }).meta?.target;
        throw new ManualSettlementDuplicateActionError(typeof target === "string" ? target : "impound_manual_settlements");
      }
      throw error;
    }
  }

  async findByAction(tenantId: string, actorUserId: string, clientActionId: string): Promise<StoredManualSettlement | undefined> {
    const record = await this.tx.impoundManualSettlement.findFirst({
      where: { tenant_id: tenantId, actor_user_id: actorUserId, client_action_id: clientActionId },
      include: {
        lines: true, online_allocations: { ...onlineAllocationSelect, where: { tenant_id: tenantId } },
        online_unlinks: { where: { tenant_id: tenantId }, take: 1 },
      },
    });
    if (!record) return undefined;
    const lines = (record as unknown as { lines: Array<{ charge_id: string; amount: Prisma.Decimal }> }).lines.map((line) => ({
      chargeId: line.charge_id,
      amount: toMoneyString(Number(line.amount)),
    }));
    return mapStoredSettlement(record as unknown as SettlementRecord, lines);
  }

  async findById(tenantId: string, settlementId: string): Promise<StoredManualSettlement | undefined> {
    const record = await this.tx.impoundManualSettlement.findFirst({
      where: { tenant_id: tenantId, id: settlementId },
      include: {
        lines: true, online_allocations: { ...onlineAllocationSelect, where: { tenant_id: tenantId } },
        online_unlinks: { where: { tenant_id: tenantId }, take: 1 },
      },
    });
    if (!record) return undefined;
    const lines = (record as unknown as { lines: Array<{ charge_id: string; amount: Prisma.Decimal }> }).lines.map((line) => ({
      chargeId: line.charge_id,
      amount: toMoneyString(Number(line.amount)),
    }));
    return mapStoredSettlement(record as unknown as SettlementRecord, lines);
  }

  async listByProcess(tenantId: string, processId: string): Promise<readonly SettlementReceiptListItem[]> {
    const rows = await this.tx.impoundManualSettlement.findMany({
      where: { tenant_id: tenantId, process_id: processId }, // SETTLEMENT_LIST_BY_PROCESS
      orderBy: [{ paid_at: "desc" }, { id: "desc" }],
      select: { id: true, paid_at: true, amount: true, payment_method: true, receipt_snapshot: true, online_unlinks: { where: { tenant_id: tenantId }, select: { occurred_at: true } }, reversal: { select: { occurred_at: true } } },
    });
    return rows.map((row) => ({
      id: row.id,
      paidAt: row.paid_at,
      amount: row.amount.toFixed(2),
      currency: (row.receipt_snapshot as unknown as ManualSettlementReceipt).currency,
      paymentMethod: row.payment_method,
      reversedAt: row.online_unlinks[0]?.occurred_at ?? row.reversal?.occurred_at ?? null,
    }));
  }
}

/** B-LEG-M03-08a — depósito do estorno ligado à tx corrente. P2002 (recibo ou chave de ação) vira o erro-marcador. */
export class PrismaSettlementReversalStore implements SettlementReversalStore {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  async insert(record: StoredSettlementReversal): Promise<StoredSettlementReversal> {
    try {
      await this.tx.impoundSettlementReversal.create({
        data: {
          id: record.id,
          tenant_id: record.tenantId,
          process_id: record.processId,
          settlement_id: record.settlementId,
          title_id: record.titleId,
          original_entry_id: record.originalEntryId,
          counter_entry_id: record.counterEntryId,
          actor_user_id: record.actorUserId,
          client_action_id: record.clientActionId,
          request_fingerprint: record.requestFingerprint,
          reason: record.reason,
          reopened_charge_count: record.reopenedChargeCount,
          occurred_at: record.occurredAt,
        },
      });
      return record;
    } catch (error) {
      if (typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002") {
        throw new SettlementReversalDuplicateError("impound_settlement_reversals");
      }
      throw error;
    }
  }

  async findBySettlement(tenantId: string, settlementId: string): Promise<StoredSettlementReversal | undefined> {
    const row = await this.tx.impoundSettlementReversal.findFirst({ where: { tenant_id: tenantId, settlement_id: settlementId } });
    return row ? mapSettlementReversal(row) : undefined;
  }

  async findByAction(tenantId: string, actorUserId: string, clientActionId: string): Promise<StoredSettlementReversal | undefined> {
    const row = await this.tx.impoundSettlementReversal.findFirst({
      where: { tenant_id: tenantId, actor_user_id: actorUserId, client_action_id: clientActionId },
    });
    return row ? mapSettlementReversal(row) : undefined;
  }
}

function mapSettlementReversal(row: ImpoundSettlementReversal): StoredSettlementReversal {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    processId: row.process_id,
    settlementId: row.settlement_id,
    titleId: row.title_id,
    originalEntryId: row.original_entry_id,
    counterEntryId: row.counter_entry_id,
    actorUserId: row.actor_user_id,
    clientActionId: row.client_action_id,
    requestFingerprint: row.request_fingerprint,
    reason: row.reason,
    reopenedChargeCount: row.reopened_charge_count,
    occurredAt: row.occurred_at,
  };
}

/** Uma transação por tentativa, com financeiro e depósito do ato ligados ao mesmo tx.
 * Um conflito que o banco desfez repete a unidade inteira, inclusive o ingresso on-line. */
export class PrismaSettlementUnitRunner implements SettlementUnitRunner {
  constructor(private readonly prismaClient: PrismaClient) {}

  run<T>(tenantId: string, work: (ctx: SettlementUnitContext) => Promise<T>): Promise<T> {
    return runLedgerWrite(() => withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const charges = new PrismaChargeRepository(tx);
      return work({
        observeManualCutover: () => observeCutover(tx, tenantId),
        fin: createFinancialUowContextForTx(tx, tenantId),
        charges,
        async assertAuctionAccountingScope(actor, process) { return this.assertActorScopeAfterProcessLock(actor, process); },
        auctionAccounting: new PrismaAuctionAccountingStore(tx),
        reversals: new PrismaSettlementReversalStore(tx),
        lockReturnSpot: async (tenant, spotId) => { await tx.$queryRaw`SELECT id FROM yard_spots WHERE tenant_id = ${tenant}::uuid AND id = ${spotId}::uuid FOR UPDATE`; },
        undoReleasedInYard: (input) => charges.undoReleasedInYard(input),
        postDueDailies: async (tenant, processId, now, actorId) => {
          const { closeDailiesInReleaseTransaction } = await import("./charge.accrual.service.js");
          return closeDailiesInReleaseTransaction({ tenantId: tenant, processId, occurredAt: now, actorId }, tx, undefined, true);
        },
        resetDebtsSettledRequirement: (tenant, processId) => charges.resetDebtsSettledRequirement(tenant, processId),
        // B-FECHA-BALCAO-QUITACAO-TELA (C1c) — só leitura, sem travar o caixa: quem recebe em dinheiro trava e confere de novo.
        hasOpenCashSession: async (tenant, yardId, accountId) =>
          (await tx.financialCashSession.count({
            where: { tenant_id: tenant, yard_id: yardId, account_id: accountId, status: "open" }, // YARD_ACCOUNT_CASH
          })) > 0,
        onlineMoney: new PrismaOnlineIngressStore(tx),
        onlinePayments: new PrismaOnlinePaymentStore(tx, tenantId),
        async lockProcessYard(process) {
          if (!process.yardId) return { yardFinancialAccountId: null };
          const rows = await tx.$queryRaw<Array<{ financial_account_id: string | null }>>`
            SELECT financial_account_id FROM yards
            WHERE tenant_id = ${tenantId}::uuid AND id = ${process.yardId}::uuid FOR SHARE
          `;
          return { yardFinancialAccountId: rows[0]?.financial_account_id ?? null };
        },
        captureOnlineSettlement: () => undefined,
        async onlineSavepoint() {
          await tx.$executeRaw`SAVEPOINT online_reversal`;
          return async () => { await tx.$executeRaw`ROLLBACK TO SAVEPOINT online_reversal`; };
        },
        async unlinkOnlineSettlement(unlink) {
          if (unlink.tenantId !== tenantId) throw settlementStateChangedError();
          await tx.impoundOnlineSettlementUnlink.create({ data: {
            tenant_id: tenantId, receipt_id: unlink.receiptId, settlement_id: unlink.settlementId,
            occurred_at: unlink.occurredAt, posting_date: new Date(unlink.postingDate + "T00:00:00Z"),
            reason: unlink.reason,
            ...(unlink.reason === "refund" ? { trigger_money_event_id: unlink.triggerMoneyEventId } : { dispute_id: unlink.disputeId }),
          } });
        },
        findProcessForUpdate: (tenant, processId) => charges.findProcessForUpdate(tenant, processId),
        assertActorScopeAfterProcessLock: (actor, process) => charges.assertActorScopeOnLockedProcess(actor, process),
        async countStuckNfse(tenant, yardId, now) {
          const { countStuckNfseInTx } = await import("../fiscal/fiscal-document-prisma.repository.js");
          return countStuckNfseInTx(tx, tenant, yardId, now);
        },
        assertFiscalRitoBeforeReversal: (tenant, process) => assertFiscalRitoInTx(tx, tenant, process),
        ...withReceiptEntryNotice(new PrismaManualSettlementStore(tx), async (tenant, processId, catalogIds) =>
          loadSettlementReceiptSourcesInTx(tx, tenant, processId, catalogIds, await new YardTransferReader(tx).entryTimezone(tenant, processId))),
        retainReceiptLogo: (tenant, attachmentId) =>
          new PrismaAttachmentRepository(tx).markRetainedForManualSettlementReceipt(tenant, attachmentId),
        // B-LEI-RETIRADA-QUITADO — mesmo tx da quitação; NUNCA uma segunda transação (como postDueDailies).
        withdrawFromAuctionAfterFullSettlement: async ({ tenantId, processId, actorId, occurredAt }) => {
          const { PrismaAuctionSettledWithdrawal } = await import("../auction/auction-settled-withdrawal-prisma.js");
          return new PrismaAuctionSettledWithdrawal(tx).withdrawAfterFullSettlementAtomic({ tenantId, processId, actorId, occurredAt });
        },
      });
    }));
  }

  peekSettlement(tenantId: string, actorUserId: string, clientActionId: string): Promise<PeekedManualSettlement | undefined> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const stored = await new PrismaManualSettlementStore(tx).findByAction(tenantId, actorUserId, clientActionId);
      if (!stored) return undefined;
      return { ...stored, reversed: !!stored.onlineUnlinked || (await new PrismaSettlementReversalStore(tx).findBySettlement(tenantId, stored.id)) !== undefined };
    });
  }

  findSettlementById(tenantId: string, settlementId: string): Promise<StoredManualSettlement | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaManualSettlementStore(tx).findById(tenantId, settlementId),
    );
  }

  peekReversal(tenantId: string, actorUserId: string, clientActionId: string): Promise<StoredSettlementReversal | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaSettlementReversalStore(tx).findByAction(tenantId, actorUserId, clientActionId),
    );
  }

  findReversalBySettlement(tenantId: string, settlementId: string): Promise<StoredSettlementReversal | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaSettlementReversalStore(tx).findBySettlement(tenantId, settlementId),
    );
  }

  listSettlementsByProcess(tenantId: string, processId: string): Promise<readonly SettlementReceiptListItem[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaManualSettlementStore(tx).listByProcess(tenantId, processId),
    );
  }
}

// B-LEG-M03-04b (F2b) — fotografia do recibo v2 lida NA transação do ato (mesmo tx, RLS do ator; filtro explícito
// por tenant_id mantido). Timbre = processo → pátio → filial (Yard.branch_id), uma resolução só; sem pátio ou sem
// filial ⇒ branch null e o ato SEGUE (EM-F2B-SEM-FILIAL). Pagador: PAYER ativo, senão OWNER ativo (somente-leitura,
// pelo repositório de papéis ligado ao MESMO tx — nenhum serviço de escrita de partes).
export async function loadSettlementReceiptSourcesInTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processId: string,
  catalogIds: readonly string[],
  // Fuso do pátio de ENTRADA (`YardTransferReader.entryTimezone`). O timbre continua sendo o do pátio atual.
  entryTimezone: string | null,
): Promise<SettlementReceiptSources> {
  const process = await tx.impoundProcess.findFirst({
    where: { tenant_id: tenantId, id: processId },
    select: {
      entered_at: true,
      billing_entry_locked_at: true,
      billing_entered_at: true,
      origin_authority: true,
      removal_document_number: true,
      vehicle_category: true,
      vehicle_plate: true,
      vehicle_brand: true,
      vehicle_model: true,
      vehicle_color: true,
      vehicle_chassis: true,
      vehicle_renavam: true,
      yard_id: true,
      vehicle_type: { select: { name: true } },
    },
  });
  if (!process) {
    throw new ChargeError(404, "CHARGE_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
  }
  const yard = process.yard_id
    ? await tx.yard.findFirst({ where: { tenant_id: tenantId, id: process.yard_id }, select: { branch_id: true } })
    : null;
  const branch = yard?.branch_id ? await new PrismaBranchRepository(tx).findById(tenantId, yard.branch_id) : undefined;
  const parties = new PrismaProcessPartyRoleRepository(tx);
  const payerRole = (await parties.findActiveByRole(tenantId, processId, "PAYER"))[0];
  const ownerRole = (await parties.findActiveByRole(tenantId, processId, "OWNER"))[0];
  const chosen = payerRole ?? ownerRole;
  const catalogs = catalogIds.length
    ? await tx.serviceCatalog.findMany({
        where: { tenant_id: tenantId, id: { in: [...catalogIds] } },
        select: { id: true, quantity_cap: true },
      })
    : [];
  return {
    process: {
      enteredAt: process.entered_at,
      entryNotice: entryCorrectedNotice({
        enteredAt: process.entered_at ?? undefined,
        billingEntryLockedAt: process.billing_entry_locked_at ?? undefined,
        billingEnteredAt: process.billing_entered_at ?? undefined,
      }),
      originAuthority: process.origin_authority,
      removalDocumentNumber: process.removal_document_number,
      vehicleTypeName: process.vehicle_type?.name ?? null,
      vehicleCategory: process.vehicle_category,
      vehiclePlate: process.vehicle_plate,
      vehicleBrand: process.vehicle_brand,
      vehicleModel: process.vehicle_model,
      vehicleColor: process.vehicle_color,
      vehicleChassis: process.vehicle_chassis,
      vehicleRenavam: process.vehicle_renavam,
    },
    yardTimezone: entryTimezone,
    branch: branch
      ? {
          branchId: branch.id,
          logoAttachmentId: branch.logoAttachmentId,
          legalName: branch.name,
          street: branch.street,
          number: branch.number,
          district: branch.district,
          city: branch.city,
          state: branch.state,
          phone: branch.phone,
          email: branch.companyEmail,
          cnpj: branch.cnpj,
        }
      : null,
    ...(ownerRole ? { ownerName: ownerRole.snapshot.displayName } : {}),
    payer: chosen ? { role: chosen.role === "PAYER" ? "PAYER" : "OWNER", snapshot: chosen.snapshot } : null,
    catalogQuantityCaps: Object.fromEntries(
      catalogs.map((catalog) => [catalog.id, catalog.quantity_cap === null ? null : catalog.quantity_cap.toString()]),
    ),
  };
}

export async function createPrismaSettlementUnitRunner(): Promise<SettlementUnitRunner> {
  const { prisma } = await import("../../database/prisma.js");
  return new PrismaSettlementUnitRunner(prisma);
}
