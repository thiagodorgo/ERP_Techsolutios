import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { MonthlyAuthorityService, PrismaMonthlyAuthoritySource } from "../src/modules/reports/monthly-authority.service.js";
import { withTenantRls } from "../src/database/rls.js";
import {
  PROMOTION_LINK_RELATION,
  PROMOTION_TARGET_ENTITY_TYPE,
} from "../src/modules/legacy-archive/legacy-archive-promotion.types.js";
import {
  PrismaMonthlyAuthorityRepository,
  type MonthlyAuthorityAccess,
} from "../src/modules/reports/monthly-authority.repository.js";
import {
  readMonthlyAuthorityMoney,
  type MonthlyAuthorityMoney,
  type MonthlyMoneyReadRequest,
} from "../src/modules/reports/monthly-authority.money.js";
import type { MonthlyAuthorityFilters } from "../src/modules/reports/monthly-authority.validators.js";
import type { ReportActor } from "../src/modules/reports/report.types.js";
import { resolveActorAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { resolveCanonicalUserAccessScopes } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { seedPaymentProviderConnection } from "./helpers/referenced-payment-intent-seed.js";

const zone = "America/Sao_Paulo";
const date = (iso: string) => new Date(iso);
const nov10 = date("2026-11-10T15:00:00.000Z");
const nov15 = date("2026-11-15T15:00:00.000Z");
const nov18 = date("2026-11-18T15:00:00.000Z");
const nov20 = date("2026-11-20T15:00:00.000Z");
const nov25 = date("2026-11-25T15:00:00.000Z");
const dec02 = date("2026-12-02T15:00:00.000Z");
const dec03 = date("2026-12-03T15:00:00.000Z");
const dec04 = date("2026-12-04T15:00:00.000Z");
const dec05 = date("2026-12-05T15:00:00.000Z");
const jan08 = date("2027-01-08T15:00:00.000Z");
// 31/01 23:59:59,999 de São Paulo: dentro de janeiro pela data factual.
const jan31Late = date("2027-02-01T02:59:59.999Z");
const feb15 = date("2027-02-15T15:00:00.000Z");
// R8: a virada de competência segue paid_at em São Paulo.
const r8Before = date("2026-12-01T02:59:59.999Z");
const r8At = date("2026-12-01T03:00:00.000Z");

const decimal = (cents: bigint) => `${cents / 100n}.${(cents < 0n ? -cents % 100n : cents % 100n).toString().padStart(2, "0")}`;
const utcDay = (at: Date) => new Date(at.toISOString().slice(0, 10));
const monthKey = (at: Date) => at.toISOString().slice(0, 7);

async function seedOrganization(db: PrismaClient, label: string) {
  const tenantId = randomUUID();
  await db.tenant.create({ data: { id: tenantId, slug: `money-${tenantId}`, name: `Organização sintética ${label}` } });
  const tenant_id = tenantId;
  return withTenantRls(db, tenantId, async (tx) => {
    const account = await tx.financialAccount.create({ data: { tenant_id, name: "Conta sintética" } });
    const connection = await tx.paymentConnection.create({ data: {
      tenant_id, provider: "stripe", scope: "organization", methods: ["pix"],
    } });
    await seedPaymentProviderConnection(tx, tenantId, "stripe", connection.id);
    const branch = await tx.branch.create({ data: { tenant_id, code: "F1", name: "Filial sintética" } });
    const yardA = await tx.yard.create({ data: { tenant_id, branch_id: branch.id, name: "A", address: "Rua A" } });
    const yardB = await tx.yard.create({ data: { tenant_id, branch_id: branch.id, name: "B", address: "Rua B" } });
    const profile = await tx.jurisdictionProfile.create({ data: { tenant_id, name: "Perfil sintético", scope: "PUBLIC_AGREEMENT" } });
    const type = await tx.vehicleType.create({ data: { tenant_id, name: "Passeio", category: "CAR" } });
    const root = await tx.authorityUnit.create({ data: { tenant_id, kind: "ORGAO", name: "Autoridade sintética" } });
    const unit = await tx.authorityUnit.create({ data: { tenant_id, kind: "DELEGACIA", name: "Unidade sintética", parent_unit_id: root.id } });
    const user = await tx.user.create({ data: { tenant_id, name: "Leitor", email: `${tenantId}@example.test`, status: "active" } });
    const restricted = await tx.user.create({ data: { tenant_id, name: "Leitor A", email: `a-${tenantId}@example.test`, status: "active" } });
    await tx.userAccessScope.createMany({ data: [
      { tenant_id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id },
      { tenant_id, user_id: restricted.id, scope_type: "YARD", yard_id: yardA.id, created_by: restricted.id, updated_by: restricted.id },
    ] });
    const batch = await tx.legacyImportBatch.create({ data: {
      tenant_id, source_snapshot: label, extractor_version: "1", transformer_version: "1",
      dictionary_version: "1", scope: "organization", state: "done",
    } });
    function actor(account: typeof user): ReportActor {
      // Forma canônica do ReportActor (core-saas): o caminho de leitura usa só tenantId/userId.
      return { tenantId, userId: account.id, roles: [], permissions: [], explicitPermissions: false };
    }
    return {
      tenantId, batchId: batch.id, account, connection, branch, yardA, yardB, profile, type, root, unit,
      actor: actor(user), restricted: actor(restricted),
    };
  });
}

type Organization = Awaited<ReturnType<typeof seedOrganization>>;

async function seedProcess(
  tx: Prisma.TransactionClient,
  org: Organization,
  name: string,
  options: { yardId?: string; enteredAt?: Date; unit?: boolean } = {},
) {
  const tenant_id = org.tenantId;
  const yard_id = options.yardId ?? org.yardA.id;
  const enteredAt = options.enteredAt ?? date("2026-11-03T15:00:00.000Z");
  const order = options.unit === false ? null : await tx.workOrder.create({ data: {
    tenant_id, code: name, title: name, authority_unit_id: org.unit.id, yard_id,
  } });
  const process = await tx.impoundProcess.create({ data: {
    tenant_id, profile_id: org.profile.id, yard_id, branch_id: org.branch.id, vehicle_type_id: org.type.id,
    service_order_id: order?.id, origin_authority: name, status: "ACTIVE_CUSTODY",
    entered_at: enteredAt, vehicle_unidentified: true, unidentified_reason: "Veículo sintético",
    regime_scope: org.profile.scope,
    regime_owner_notif_days: org.profile.owner_notif_days,
    regime_notice_edict_day: org.profile.notice_edict_day,
    regime_auction_eligible_day: org.profile.auction_eligible_day,
    regime_auction_edict_business_days: org.profile.auction_edict_business_days,
    regime_daily_model: org.profile.daily_model,
    regime_daily_cap: org.profile.daily_cap,
    regime_release_requirements: [],
  } });
  return process.id;
}

async function seedTitle(tx: Prisma.TransactionClient, org: Organization, amountCents: bigint, at: Date, yardId: string) {
  return tx.financialTitle.create({ data: {
    tenant_id: org.tenantId, direction: "receivable", party_type: "other", party_name: "Pagador sintético",
    amount: decimal(amountCents), currency: "BRL", issue_date: at, due_date: at, status: "paid",
    competencia: monthKey(at), yard_id: yardId,
  } });
}

async function seedEntry(
  tx: Prisma.TransactionClient,
  org: Organization,
  spec: { amountCents: bigint; occurredAt: Date; yardId: string | null; direction?: "in" | "out"; titleId?: string; reversalOf?: string },
) {
  return tx.financialEntry.create({ data: {
    tenant_id: org.tenantId, account_id: org.account.id, title_id: spec.titleId ?? null,
    yard_id: spec.yardId, direction: spec.direction ?? "in", amount: decimal(spec.amountCents),
    currency: "BRL", payment_method: "pix", occurred_at: spec.occurredAt,
    competencia: monthKey(spec.occurredAt), ...(spec.reversalOf ? { reversal_of: spec.reversalOf } : {}),
  } });
}

/** Baixa de balcão gravada na forma do produto (charge.settlement-core.ts). */
async function seedCounter(
  tx: Prisma.TransactionClient,
  org: Organization,
  spec: { processId: string; paidAt: Date; amountCents: bigint; yardId?: string; entryAt?: Date; reversalAt?: Date },
) {
  const yardId = spec.yardId ?? org.yardA.id;
  const title = await seedTitle(tx, org, spec.amountCents, spec.paidAt, yardId);
  const entry = await seedEntry(tx, org, {
    amountCents: spec.amountCents, occurredAt: spec.entryAt ?? spec.paidAt, yardId, titleId: title.id,
  });
  const act = await tx.impoundManualSettlement.create({ data: {
    tenant_id: org.tenantId, process_id: spec.processId, actor_user_id: org.actor.userId,
    client_action_id: `counter:${randomUUID()}`, request_fingerprint: "f".repeat(64),
    title_id: title.id, entry_id: entry.id, account_id: org.account.id, payment_method: "pix",
    amount: decimal(spec.amountCents), paid_at: spec.paidAt, receipt_snapshot: {},
    // A emissão registrada é posterior ao fato: paid_at data a baixa.
    created_by: org.actor.userId, created_at: new Date(spec.paidAt.getTime() + 300_000), origin: "counter",
  } });
  if (spec.reversalAt !== undefined) {
    const counterEntry = await seedEntry(tx, org, {
      amountCents: spec.amountCents, occurredAt: spec.reversalAt, yardId,
      direction: "out", reversalOf: entry.id,
    });
    await tx.impoundSettlementReversal.create({ data: {
      tenant_id: org.tenantId, process_id: spec.processId, settlement_id: act.id, title_id: title.id,
      original_entry_id: entry.id, counter_entry_id: counterEntry.id, actor_user_id: org.actor.userId,
      client_action_id: `reversal:${randomUUID()}`, request_fingerprint: "e".repeat(64),
      reason: "Estorno sintético", reopened_charge_count: 1, occurred_at: spec.reversalAt,
    } });
  }
  return act.id;
}

type EventSeed = {
  label: string;
  kind: "capture" | "refund" | "dispute_debit" | "dispute_credit";
  occurredAt: Date;
  /** null = fato apenas observado (efetivação pendente). */
  serviceCents: bigint | null;
  grossCents: bigint;
  effectiveAt?: Date | null;
  yardId?: string | null;
  debitLabel?: string;
};
type ActSeed = {
  actNumber: number;
  paidAt: Date;
  createdAt?: Date;
  held?: boolean;
  allocations: { label: string; serviceCents: bigint }[];
};
type UnlinkSeed = { actNumber: number; reason: "refund" | "dispute"; triggerLabel?: string; occurredAt: Date };
type ReceiptSeed = {
  appliedCents: bigint;
  heldCents?: bigint;
  heldReason?: string;
  pendingCode?: string;
  isDuplicate?: boolean;
  disputeId?: string;
  events: EventSeed[];
  acts?: ActSeed[];
  unlinks?: UnlinkSeed[];
};

/** Recibo on-line gravado na forma do produto (online-store/online-money.prisma). */
async function seedOnline(
  tx: Prisma.TransactionClient,
  org: Organization,
  processId: string,
  seed: ReceiptSeed,
): Promise<{ receiptId: string; actIds: Map<number, string> }> {
  const tenant_id = org.tenantId;
  const first = seed.events[0];
  assert.ok(first);
  const captures = seed.events.filter((event) => event.kind === "capture");
  const grossCents = captures.reduce((sum, event) => sum + event.grossCents, 0n);
  const serviceCents = captures.reduce((sum, event) => sum + (event.serviceCents ?? 0n), 0n);
  const refunds = seed.events.filter((event) => event.kind === "refund");
  const refundedObservedCents = refunds.reduce((sum, event) => sum + event.grossCents, 0n);
  const refundedCents = refunds.reduce(
    (sum, event) => sum + (event.serviceCents === null ? 0n : event.grossCents), 0n,
  );
  // O débito da disputa reduz o saldo do serviço e o crédito vinculado o recompõe.
  const refundedServiceCents = seed.events.reduce((sum, event) => {
    if (event.kind === "refund" || event.kind === "dispute_debit") return sum + (event.serviceCents ?? 0n);
    if (event.kind === "dispute_credit") return sum - (event.serviceCents ?? 0n);
    return sum;
  }, 0n);
  const heldCents = seed.heldCents ?? 0n;
  const heldReason = heldCents > 0n ? (seed.heldReason ?? "overpayment") : null;
  const intent = await tx.impoundPaymentIntent.create({ data: {
    tenant_id, process_id: processId, amount: decimal(serviceCents),
    methods: ["pix"], payer_name: "Pagador sintético", payer_document: "00000000000", provider: "stripe",
    payment_connection_id: org.connection.id, settled_charge_ids: [],
    status: seed.appliedCents > 0n ? "settled" : "funds_held",
    paid_amount: decimal(serviceCents), applied_amount: decimal(seed.appliedCents),
    held_amount: decimal(heldCents), refunded_amount: decimal(refundedServiceCents), held_reason: heldReason,
    expires_at: new Date(first.occurredAt.getTime() + 3_600_000),
  } });
  const receipt = await tx.impoundPaymentReceipt.create({ data: {
    tenant_id, intent_id: intent.id, provider: "stripe",
    external_charge_id: `ch_${randomUUID()}`, provider_payment_intent_id: `pi_${randomUUID()}`,
    gross_cents: grossCents, service_cents: serviceCents,
    provider_paid_at: first.occurredAt, origin_account_id: org.account.id,
    refunded_observed_cents: refundedObservedCents, refunded_cents: refundedCents,
    applied_service_cents: seed.appliedCents, held_service_cents: heldCents,
    refunded_service_cents: refundedServiceCents, held_reason: heldReason,
    ...(seed.pendingCode ? { pending_code: seed.pendingCode } : {}),
    ...(seed.isDuplicate ? { is_duplicate: true } : {}),
    ...(seed.disputeId ? { dispute_id: seed.disputeId, disputed_at: dec05, dispute_result: "won" } : {}),
    next_act_n: (seed.acts?.length ?? 0) + 1,
  } });
  const eventIds = new Map<string, string>();
  const entryIds = new Map<string, string>();
  for (const spec of seed.events) {
    const posted = spec.serviceCents !== null && (spec.effectiveAt === undefined || spec.effectiveAt !== null);
    let entryId: string | null = null;
    if (posted) {
      const entry = await seedEntry(tx, org, {
        amountCents: spec.grossCents, occurredAt: spec.occurredAt,
        yardId: spec.yardId === undefined ? org.yardA.id : spec.yardId,
        direction: spec.kind === "capture" || spec.kind === "dispute_credit" ? "in" : "out",
      });
      entryId = entry.id;
    }
    const debitId = spec.debitLabel === undefined ? undefined : eventIds.get(spec.debitLabel);
    assert.ok(spec.debitLabel === undefined || debitId, `débito anterior ausente para ${spec.label}`);
    const event = await tx.impoundPaymentMoneyEvent.create({ data: {
      tenant_id, receipt_id: receipt.id, kind: spec.kind,
      provider_fact_key: `${spec.kind}-${spec.label}`, provider_movement_id: `txn_${spec.label}_${randomUUID()}`,
      gross_cents: spec.grossCents, service_cents: spec.serviceCents, occurred_at: spec.occurredAt,
      ...(posted ? {
        account_id: org.account.id, entry_id: entryId, posting_date: utcDay(spec.occurredAt),
        effective_at: spec.effectiveAt ?? spec.occurredAt,
      } : { effective_at: null }),
      ...(debitId ? { dispute_debit_event_id: debitId } : {}),
    } });
    eventIds.set(spec.label, event.id);
    if (entryId !== null) entryIds.set(spec.label, entryId);
  }
  const actIds = new Map<number, string>();
  for (const spec of seed.acts ?? []) {
    const total = spec.allocations.reduce((sum, row) => sum + row.serviceCents, 0n);
    const firstLabel = spec.allocations[0]?.label;
    // O ato on-line liga ao primeiro ingresso: entry_id do lançamento da primeira alocação.
    const entryId = firstLabel === undefined ? null : entryIds.get(firstLabel) ?? null;
    assert.ok(entryId, `ingresso sem lançamento para o ato ${spec.actNumber}`);
    const title = await seedTitle(tx, org, total, spec.paidAt, org.yardA.id);
    const act = await tx.impoundManualSettlement.create({ data: {
      tenant_id, process_id: processId, actor_user_id: org.actor.userId,
      client_action_id: `${spec.held ? "held" : "online:receipt"}:${randomUUID()}`,
      request_fingerprint: "c".repeat(64), title_id: title.id, entry_id: entryId,
      account_id: org.account.id, payment_method: "pix", amount: decimal(total),
      paid_at: spec.paidAt, receipt_snapshot: {}, created_by: org.actor.userId,
      created_at: spec.createdAt ?? new Date(spec.paidAt.getTime() + 300_000), origin: "online",
      payment_intent_id: intent.id, receipt_id: receipt.id, act_n: spec.actNumber,
      posting_date: utcDay(spec.paidAt),
    } });
    actIds.set(spec.actNumber, act.id);
    for (const allocation of spec.allocations) {
      const eventId = eventIds.get(allocation.label);
      assert.ok(eventId, `evento ausente para alocação ${allocation.label}`);
      await tx.impoundOnlineSettlementAllocation.create({ data: {
        tenant_id, receipt_id: receipt.id, settlement_id: act.id,
        money_event_id: eventId, service_cents: allocation.serviceCents,
      } });
    }
  }
  for (const spec of seed.unlinks ?? []) {
    const settlementId = actIds.get(spec.actNumber);
    assert.ok(settlementId, `ato ausente para desvinculação ${spec.actNumber}`);
    await tx.impoundOnlineSettlementUnlink.create({ data: {
      tenant_id, receipt_id: receipt.id, settlement_id: settlementId,
      occurred_at: spec.occurredAt, posting_date: utcDay(spec.occurredAt), reason: spec.reason,
      ...(spec.reason === "refund" ? { trigger_money_event_id: eventIds.get(spec.triggerLabel ?? "") } : {}),
      ...(spec.reason === "dispute" ? { dispute_id: seed.disputeId } : {}),
    } });
  }
  return { receiptId: receipt.id, actIds };
}

type ArchiveSeed = {
  vehicleKey: string;
  companyKey: string;
  yardId: string;
  paidOn?: string;
  extraPayload?: Record<string, string>;
  promotedTo?: string;
  items?: {
    key: string;
    valtotal: string;
    valunit: string;
    quant: string;
    descricao?: string | null;
    selecionado?: "S" | "N";
    mapToSettlementId?: string;
    mapToEntryId?: string;
  }[];
};

/** Ficha veiculos@2 + itens veiculos_itens@1 no acervo, com mapa de pátio/unidade. */
async function seedArchive(tx: Prisma.TransactionClient, org: Organization, seed: ArchiveSeed) {
  const tenant_id = org.tenantId;
  const source_system = "synthetic";
  await tx.legacyRecordMap.createMany({ data: ([
    ["patios", "Yard", seed.yardId, "1"], ["uop", "AuthorityUnit", org.unit.id, "1"],
  ] as const).map(([source_table, target_model, target_id, source_key]) => ({
    tenant_id, source_system, source_table, source_key, source_key_normalized: source_key.replace(/^0+/, "") || "0",
    target_model, target_id, relation_type: "1:1", import_batch_id: org.batchId,
  })), skipDuplicates: true });
  const record = await tx.historicalRecord.create({ data: {
    tenant_id, source_system, source_table: "veiculos", source_key: seed.vehicleKey,
    record_class: "historical", period_state: "historical", payload_schema_version: "veiculos@2",
    payload: {
      ve_apagado: "N", ve_confirmado: "S", ve_empresa: seed.companyKey, ve_id: seed.vehicleKey,
      ve_patio: "1", ve_uop: "1",
      ...(seed.paidOn ? { ve_data_pagto: seed.paidOn } : {}),
      ...seed.extraPayload,
    },
  } });
  if (seed.promotedTo !== undefined) {
    await tx.historicalLink.create({ data: {
      tenant_id, historical_record_id: record.id, target_entity_type: PROMOTION_TARGET_ENTITY_TYPE,
      target_entity_id: seed.promotedTo, relation: PROMOTION_LINK_RELATION, match_confidence: "exact",
    } });
  }
  const itemIds: string[] = [];
  for (const item of seed.items ?? []) {
    const row = await tx.historicalRecord.create({ data: {
      tenant_id, source_system, source_table: "veiculos_itens", source_key: item.key,
      record_class: "historical", period_state: "historical", payload_schema_version: "veiculos_itens@1",
      payload: {
        vei_id: item.key, vei_id_veic: seed.vehicleKey, vei_empresa: seed.companyKey, vei_apagado: "N",
        vei_quant_cobrada: item.quant, vei_valunit: item.valunit, vei_valtotal: item.valtotal,
        vei_descricao: item.descricao === undefined ? "Diária de pátio" : item.descricao,
        vei_tipo_cobranca: "D", vei_selecionado: item.selecionado ?? "S",
      },
    } });
    itemIds.push(row.id);
    if (item.mapToSettlementId !== undefined) {
      await tx.legacyRecordMap.create({ data: {
        tenant_id, source_system, source_table: "veiculos_itens", source_key: item.key,
        source_key_normalized: item.key.replace(/^0+/, "") || "0",
        target_model: "ImpoundManualSettlement", target_id: item.mapToSettlementId,
        relation_type: "1:1", import_batch_id: org.batchId,
      } });
    }
    if (item.mapToEntryId !== undefined) {
      await tx.legacyRecordMap.create({ data: {
        tenant_id, source_system, source_table: "veiculos_itens", source_key: item.key,
        source_key_normalized: item.key.replace(/^0+/, "") || "0",
        target_model: "FinancialEntry", target_id: item.mapToEntryId,
        relation_type: "1:1", import_batch_id: org.batchId,
      } });
    }
  }
  return { recordId: record.id, itemIds };
}

test("G2-mem · T-MO-07: uma decisão de acervo alimenta linha, rodapé e cobertura", async (t) => {
  const processId = "processo";
  const yardId = "patio";
  const request: MonthlyMoneyReadRequest = {
    tenantId: "org",
    window: { from: date("2026-11-01T03:00:00Z"), toExclusive: r8At },
    timeZone: zone,
    allowedYardIds: [yardId],
    unitIds: undefined,
    filters: {},
  };
  const entry = (id: string, cents: bigint) => ({ id, yard_id: yardId, amount: { toFixed: () => decimal(cents) } });
  const counter = (id: string, cents: bigint, paidAt = nov10, reversed = false) => ({
    id, process_id: processId, paid_at: paidAt, amount: entry(id, cents).amount,
    entry: entry(`entry-${id}`, cents), reversal: reversed ? { occurred_at: nov15 } : null,
  });
  type Fixture = {
    name: string; cents: bigint; live: bigint; partial: boolean;
    map?: string[]; later?: boolean; counted?: bigint; allocations?: bigint[]; noDate?: boolean;
    noIdentity?: boolean; reversed?: boolean; otherDocument?: boolean; secondCounter?: boolean;
    repeatedAllocation?: boolean; inconsistentAct?: boolean;
    otherRelation?: "1:1" | "1:N"; otherOnlineDocuments?: "act" | "allocations";
  };
  const cases: Fixture[] = [
    { name: "mesma baixa por de-para em outra competência", cents: 10_000n, map: ["entry-balcao"], live: 0n, partial: false },
    { name: "candidato de outra competência sem de-para", cents: 10_000n, later: true, live: 0n, partial: true },
    { name: "distinta comprovada, de mesmo valor", cents: 10_000n, live: 10_000n, counted: 10_000n, partial: false, otherDocument: true },
    { name: "distinta por vínculos de todas as alocações, mesmo com valor coincidente",
      cents: 4_000n, allocations: [4_000n, 6_000n], live: 10_000n, counted: 4_000n, partial: false,
      otherOnlineDocuments: "allocations" },
    { name: "de-para do ato inteiro não identifica suas parcelas",
      cents: 4_000n, allocations: [4_000n, 6_000n], live: 10_000n, partial: true,
      otherOnlineDocuments: "act" },
    { name: "um de-para não prova distinção perante outra baixa viva", cents: 3_000n, live: 20_000n, partial: true, otherDocument: true, secondCounter: true },
    { name: "sem de-para, valor diferente também é ambíguo", cents: 3_000n, live: 10_000n, partial: true },
    { name: "mapa 1:N não prova outra baixa", cents: 3_000n, live: 10_000n, partial: true,
      otherDocument: true, otherRelation: "1:N" },
    { name: "mesma identidade de alocação repetida", cents: 3_000n, allocations: [4_000n, 6_000n],
      live: 0n, partial: true, repeatedAllocation: true },
    { name: "alocações não fecham o valor da baixa", cents: 3_000n, allocations: [4_000n, 6_000n],
      live: 0n, partial: true, inconsistentAct: true },
    { name: "igual ao total do ato", cents: 10_000n, allocations: [4_000n, 6_000n], live: 10_000n, partial: true },
    { name: "igual a uma alocação", cents: 4_000n, allocations: [4_000n, 6_000n], live: 10_000n, partial: true },
    { name: "igual à soma de duas alocações de um ato maior", cents: 10_000n, allocations: [4_000n, 6_000n, 8_000n], live: 18_000n, partial: true },
    { name: "igual a um recibo", cents: 13_000n, allocations: [4_000n, 6_000n], live: 10_000n, partial: true },
    { name: "igual a um lançamento", cents: 7_000n, allocations: [4_000n, 6_000n], live: 10_000n, partial: true },
    { name: "sem data histórica", cents: 3_000n, noDate: true, live: 10_000n, partial: true },
    { name: "sem identidade histórica", cents: 3_000n, noIdentity: true, live: 10_000n, partial: true },
    { name: "estornada e refeita", cents: 10_000n, reversed: true, live: 8_000n, partial: true },
    { name: "G2 do voto: 8.000 no acervo e 19.000 no livro, com subconjunto de três alocações", cents: 8_000n,
      allocations: [2_000n, 2_500n, 3_500n, 11_000n], live: 19_000n, partial: true },
  ];
  // O oráculo soma as baixas pelo ID e subtrai o estorno. Alterar o rateio
  // do mesmo valor entre ingressos, inclusive valores iguais, não altera o total.
  for (const allocations of [[], [9_000n], [4_500n, 4_500n], [3_000n, 3_000n, 3_000n]]) {
    for (const reversed of [false, true]) {
      const counterNet = reversed ? 8_000n : allocations.length === 0 ? 10_000n : 0n;
      const onlineNet = allocations.length === 0 ? 0n : 9_000n;
      for (const linked of [false, true]) {
        cases.push({
          name: `propriedade: ${allocations.length} alocações, estorno ${reversed}, de-para ${linked}`,
          cents: 1_234n, allocations, reversed, live: counterNet + onlineNet, partial: !linked,
          ...(linked ? { map: [allocations.length === 0 ? "balcao" : "ato"] } : {}),
        });
      }
    }
  }
  for (const fixture of cases) {
    await t.test(fixture.name, async () => {
      const allocations = fixture.allocations ?? [];
      const events = allocations.map((serviceCents, i) => ({
        id: `capture-${i}`, kind: "capture", occurred_at: i === 0 ? nov10 : nov15, effective_at: i === 0 ? nov10 : nov15,
        service_cents: serviceCents + 1_500n, gross_cents: serviceCents + 1_500n,
        dispute_debit_event_id: null, entry: entry(`entry-${i}`, i === 0 ? 7_000n : serviceCents + 1_500n),
      }));
      const serviceCents = events.reduce((sum, event) => sum + event.service_cents, 0n);
      const actCents = allocations.reduce((sum, amount) => sum + amount, 0n);
      const receiptRows = allocations.length === 0 ? [] : [{
        id: "recibo", applied_service_cents: actCents, service_cents: serviceCents,
        gross_cents: serviceCents, provider_paid_at: nov10,
        is_duplicate: false, pending_code: null, intent: { tenant_id: request.tenantId, process_id: processId }, events,
      }];
      const actRows = allocations.length === 0 ? [] : [{
        id: "ato", receipt_id: "recibo", act_n: 1, client_action_id: "online:receipt:ato",
        paid_at: nov18, created_at: nov18,
        amount: entry("ato", actCents + (fixture.inconsistentAct ? 1n : 0n)).amount, entry: events[0]?.entry,
        online_allocations: allocations.map((service_cents, i) => ({
          money_event_id: events[fixture.repeatedAllocation ? 0 : i]?.id, service_cents,
        })),
      }];
      const counterRows = fixture.reversed
        ? [counter("balcao", 10_000n, nov10, true), counter("novo", 8_000n, nov18)]
        : allocations.length === 0
          ? [counter("balcao", 10_000n, fixture.later || fixture.map?.includes("entry-balcao") ? dec02 : nov10)]
          : [];
      if (fixture.secondCounter) {
        counterRows.push(counter("outro", allocations.length > 0 ? 11_000n : 10_000n));
      }
      const archiveRow = {
        item_id: "item", item_key: "101", item_system: "synthetic", item_schema: "veiculos_itens@1",
        item_class: "historical", item_period: "historical",
        item_payload: {
          ...(fixture.noIdentity ? {} : { vei_id: "101" }), vei_id_veic: "10", vei_empresa: "2", vei_apagado: "N",
          vei_quant_cobrada: "1", vei_valunit: decimal(fixture.cents), vei_valtotal: decimal(fixture.cents),
          vei_descricao: "Diária", vei_tipo_cobranca: "D", vei_selecionado: "S",
        },
        vehicle_id: "ficha", vehicle_schema: "veiculos@2", vehicle_class: "historical", vehicle_period: "historical",
        vehicle_payload: { ve_id: "10", ve_empresa: "2", ve_apagado: "N", ...(fixture.noDate ? {} : { ve_data_pagto: "2026-11-20" }) },
        mapped_ids: fixture.map ?? [],
        one_to_one_ids: fixture.map ?? [],
      };
      const siblingDocument = (index: number, target: string, cents: bigint) => {
        const id = String(102 + index);
        return {
          ...archiveRow, item_id: `documento-${id}`, item_key: id,
          item_payload: { ...archiveRow.item_payload, vei_id: id, vei_valunit: decimal(cents), vei_valtotal: decimal(cents) },
          mapped_ids: [target], one_to_one_ids: fixture.otherRelation === "1:N" ? [] : [target],
        };
      };
      const siblings = fixture.otherDocument ? [siblingDocument(0, "balcao", 10_000n)]
        : fixture.otherOnlineDocuments === "act" ? [siblingDocument(0, "ato", actCents)]
          : fixture.otherOnlineDocuments === "allocations"
            ? allocations.map((amount, i) => siblingDocument(i, `entry-${i}`, amount))
            : [];
      const tx = {
        impoundManualSettlement: { findMany: async ({ where }: { where: { origin?: string } }) =>
          where.origin === "counter" ? counterRows : actRows },
        impoundPaymentReceipt: { findMany: async () => receiptRows },
        impoundOnlineSettlementUnlink: { findMany: async () => [] },
        $queryRaw: async () => [archiveRow, ...siblings],
      } as unknown as Prisma.TransactionClient;
      const history: Parameters<typeof readMonthlyAuthorityMoney>[2] = [{
        identity: {
          tenantId: request.tenantId, recordId: "ficha", sourceSystem: "synthetic", sourceTable: "veiculos",
          sourceKey: "10", companyKey: "2", yardId,
        },
        promotedProcessId: processId,
        authorityUnitId: null, vehicleTypeId: null,
        yardName: "Pátio", authorityUnitName: null, vehicleTypeName: null,
        transferredFromPreviousAgreement: null,
        position: { entry: null, exit: null, inYardId: null, recolhido: false, liberado: false, coverage: [] },
        vehicle: {
          plate: null, brand: null, model: null, drv: null, chassis: null, status: null,
          calledTime: null, arrivalTime: null, traveledKm: null,
        },
      }];
      const money = await readMonthlyAuthorityMoney(tx, request, history);
      const expected = fixture.live + (fixture.counted ?? 0n);
      const expectedLine = fixture.repeatedAllocation || fixture.inconsistentAct ? undefined : expected;
      assert.deepEqual(
        { line: money.lines.find(({ key }) => key === processId)?.amountCents, total: money.totalCents, partial: money.coverage.partial },
        { line: expectedLine, total: expected, partial: fixture.partial },
      );
      if (fixture.map?.includes("entry-balcao")) {
        const december = await readMonthlyAuthorityMoney(tx, {
          ...request, window: { from: r8At, toExclusive: date("2027-01-01T03:00:00Z") },
        }, history);
        assert.equal(december.lines.find(({ key }) => key === processId)?.amountCents, 10_000n);
        assert.equal(money.totalCents + december.totalCents, 10_000n);
        assert.equal(december.coverage.partial, false);
      }
    });
  }
});

test("T-MO-07 acervo com movimento sem documento deixa o recebimento em aberto", async () => {
  const yardId = "patio";
  const request: MonthlyMoneyReadRequest = {
    tenantId: "org",
    window: { from: date("2026-11-01T03:00:00Z"), toExclusive: r8At },
    timeZone: zone,
    allowedYardIds: [yardId],
    unitIds: undefined,
    filters: {},
  };
  const tx = {
    impoundManualSettlement: { findMany: async () => [] },
    impoundPaymentReceipt: { findMany: async () => [] },
    $queryRaw: async () => [],
  } as unknown as Prisma.TransactionClient;
  const record: Parameters<typeof readMonthlyAuthorityMoney>[2][number] = {
    identity: {
      tenantId: request.tenantId, recordId: "ficha-sem-baixa", sourceSystem: "synthetic",
      sourceTable: "veiculos", sourceKey: "10", companyKey: "2", yardId,
    },
    promotedProcessId: null,
    authorityUnitId: null, vehicleTypeId: null,
    yardName: "Pátio", authorityUnitName: null, vehicleTypeName: null,
    transferredFromPreviousAgreement: null,
    position: { entry: { at: nov10, yardId }, exit: null, inYardId: yardId, recolhido: true, liberado: false, coverage: [] },
    vehicle: { plate: null, brand: null, model: null, drv: null, chassis: null, status: null, calledTime: null, arrivalTime: null, traveledKm: null },
  };
  const empty = await readMonthlyAuthorityMoney(tx, request, []);
  assert.equal(empty.coverage.archive.unproven, 0);

  const money = await readMonthlyAuthorityMoney(tx, request, [
    record,
    { ...record, identity: { ...record.identity, recordId: "ficha-fora-do-corte" },
      position: { ...record.position, entry: null, inYardId: null, recolhido: false } },
  ]);
  assert.equal(money.totalCents, 0n);
  assert.deepEqual(money.lines, []);
  assert.equal(money.coverage.archive.unproven, 1);
});

test("T-MO-14, T-MO-04/07/09 e M-MO-08: leitura real do dinheiro por competência, pátio e acervo", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL do Postgres descartável migrado é obrigatória");
  const db = createPrismaClient(url);
  t.after(() => db.$disconnect());
  const repository = new PrismaMonthlyAuthorityRepository(db, async () => zone);

  const a = await seedOrganization(db, "A");
  const b = await seedOrganization(db, "B");
  const c = await seedOrganization(db, "C");
  const d = await seedOrganization(db, "D");

  const ids = await withTenantRls(db, a.tenantId, async (tx) => {
    const value = new Map<string, string>();
    const process = async (name: string, options?: Parameters<typeof seedProcess>[3]) => {
      value.set(name, await seedProcess(tx, a, name, options));
      return value.get(name)!;
    };

    // R1: ingresso 15.000 (bruto 15.500), ato aplica 10.000; 5.000 retidos.
    const r1 = await process("M-R1");
    await seedOnline(tx, a, r1, {
      appliedCents: 10_000n, heldCents: 5_000n,
      events: [{ label: "cap", kind: "capture", occurredAt: nov10, serviceCents: 15_000n, grossCents: 15_500n }],
      acts: [{ actNumber: 1, paidAt: nov10, allocations: [{ label: "cap", serviceCents: 10_000n }] }],
    });

    // R2: duas capturas do MESMO recibo; devolução de dezembro consome só o retido.
    const r2 = await process("M-R2");
    await seedOnline(tx, a, r2, {
      appliedCents: 10_000n,
      events: [
        { label: "cap1", kind: "capture", occurredAt: nov10, serviceCents: 10_000n, grossCents: 10_300n },
        { label: "cap2", kind: "capture", occurredAt: nov10, serviceCents: 5_000n, grossCents: 5_150n },
        { label: "ref", kind: "refund", occurredAt: dec05, serviceCents: 5_000n, grossCents: 5_000n },
      ],
      acts: [{ actNumber: 1, paidAt: nov10, allocations: [{ label: "cap1", serviceCents: 10_000n }] }],
    });

    // R2b (ORQ-3): dois recibos distintos; o retido de um não absorve a devolução do outro.
    const r2b = await process("M-R2B");
    await seedOnline(tx, a, r2b, {
      appliedCents: 5_000n,
      events: [
        { label: "cap", kind: "capture", occurredAt: nov10, serviceCents: 10_000n, grossCents: 10_000n },
        { label: "ref", kind: "refund", occurredAt: dec05, serviceCents: 5_000n, grossCents: 5_000n },
      ],
      acts: [{ actNumber: 1, paidAt: nov10, allocations: [{ label: "cap", serviceCents: 10_000n }] }],
    });
    await seedOnline(tx, a, r2b, {
      appliedCents: 0n, heldCents: 5_000n, heldReason: "overpayment",
      events: [{ label: "cap", kind: "capture", occurredAt: nov10, serviceCents: 5_000n, grossCents: 5_000n }],
    });

    // R3: captura retida em novembro; ato held: criado em 02/12 com paid_at de novembro.
    const r3 = await process("M-R3");
    await seedOnline(tx, a, r3, {
      appliedCents: 10_000n,
      events: [{ label: "cap", kind: "capture", occurredAt: nov10, serviceCents: 10_000n, grossCents: 10_000n }],
      acts: [{ actNumber: 1, paidAt: nov10, createdAt: dec02, held: true, allocations: [{ label: "cap", serviceCents: 10_000n }] }],
    });

    // R4: devolução de 7.000 dispara desvinculação no mesmo instante; −10.000 em dezembro.
    const r4 = await process("M-R4");
    await seedOnline(tx, a, r4, {
      appliedCents: 0n, heldCents: 8_000n, heldReason: "reversal_remainder",
      events: [
        { label: "cap", kind: "capture", occurredAt: nov10, serviceCents: 15_000n, grossCents: 15_000n },
        { label: "ref", kind: "refund", occurredAt: dec05, serviceCents: 7_000n, grossCents: 7_000n },
      ],
      acts: [{ actNumber: 1, paidAt: nov10, allocations: [{ label: "cap", serviceCents: 10_000n }] }],
      unlinks: [{ actNumber: 1, reason: "refund", triggerLabel: "ref", occurredAt: dec05 }],
    });

    // R5: devolução passa do retido sem desvincular; bruto ≠ serviço prova M-MO-04.
    const r5 = await process("M-R5");
    await seedOnline(tx, a, r5, {
      appliedCents: 8_000n,
      events: [
        { label: "cap", kind: "capture", occurredAt: nov10, serviceCents: 15_000n, grossCents: 15_500n },
        { label: "ref", kind: "refund", occurredAt: dec05, serviceCents: 7_000n, grossCents: 7_200n },
      ],
      acts: [{ actNumber: 1, paidAt: nov10, allocations: [{ label: "cap", serviceCents: 10_000n }] }],
    });

    // R6: disputa perde em dezembro (desvincula e debita) e é ganha em janeiro (crédito + novo ato).
    const r6 = await process("M-R6");
    await seedOnline(tx, a, r6, {
      appliedCents: 10_000n, disputeId: "dp-r6",
      events: [
        { label: "cap", kind: "capture", occurredAt: nov10, serviceCents: 10_000n, grossCents: 10_000n },
        { label: "deb", kind: "dispute_debit", occurredAt: dec05, serviceCents: 10_000n, grossCents: 10_000n },
        { label: "cre", kind: "dispute_credit", occurredAt: jan08, serviceCents: 10_000n, grossCents: 10_000n, debitLabel: "deb" },
      ],
      acts: [
        { actNumber: 1, paidAt: nov10, allocations: [{ label: "cap", serviceCents: 10_000n }] },
        { actNumber: 2, paidAt: jan08, allocations: [{ label: "cre", serviceCents: 10_000n }] },
      ],
      unlinks: [{ actNumber: 1, reason: "dispute", occurredAt: dec05 }],
    });

    // R7: balcão 10.000 em novembro, estorno em 03/12, nova baixa 8.000 em 04/12.
    const r7 = await process("M-R7");
    await seedCounter(tx, a, { processId: r7, paidAt: nov25, amountCents: 10_000n, reversalAt: dec03 });
    await seedCounter(tx, a, { processId: r7, paidAt: dec04, amountCents: 8_000n });

    // R8: paid_at decide a competência, mesmo com o lançamento no mês oposto.
    const r8 = await process("M-R8");
    await seedCounter(tx, a, { processId: r8, paidAt: r8Before, amountCents: 1_000n, entryAt: dec03 });
    await seedCounter(tx, a, { processId: r8, paidAt: r8At, amountCents: 2_000n, entryAt: nov25 });

    // R9 balcão: baixa lançada no pátio A; veículo recebido no pátio B em 20/11.
    const r9c = await process("M-R9C", { yardId: a.yardB.id });
    await seedCounter(tx, a, { processId: r9c, paidAt: nov15, amountCents: 4_000n, yardId: a.yardA.id });

    // R9 on-line (ORQ-3): o ato liga ao primeiro ingresso (pátio A), veículo recebido em B.
    const r9o = await process("M-R9O", { yardId: a.yardB.id });
    await seedOnline(tx, a, r9o, {
      appliedCents: 4_000n, heldCents: 1_000n,
      events: [
        { label: "first", kind: "capture", occurredAt: nov15, serviceCents: 4_000n, grossCents: 4_000n, yardId: a.yardA.id },
        { label: "later", kind: "capture", occurredAt: nov20, serviceCents: 1_000n, grossCents: 1_000n, yardId: a.yardA.id },
      ],
      acts: [{ actNumber: 1, paidAt: nov15, allocations: [{ label: "first", serviceCents: 4_000n }] }],
    });

    // R10: saldo reconstituído (10.000) diverge do gravado (9.000): fora da soma, cobertura parcial.
    const r10 = await process("M-R10");
    await seedOnline(tx, a, r10, {
      appliedCents: 9_000n, heldCents: 6_000n,
      events: [{ label: "cap", kind: "capture", occurredAt: nov10, serviceCents: 15_000n, grossCents: 15_000n }],
      acts: [{ actNumber: 1, paidAt: nov10, allocations: [{ label: "cap", serviceCents: 10_000n }] }],
    });

    // ORQ-1: baixa aplicada em 31/01 (SP); devolução de 150 pendente só sinaliza fevereiro.
    const orq1 = await process("M-ORQ1", { enteredAt: date("2027-01-05T15:00:00.000Z") });
    await seedOnline(tx, a, orq1, {
      appliedCents: 1_000n, pendingCode: "settlement_title_changed",
      events: [
        { label: "cap", kind: "capture", occurredAt: jan31Late, serviceCents: 1_000n, grossCents: 1_000n },
        { label: "pend", kind: "refund", occurredAt: feb15, serviceCents: null, grossCents: 150n, effectiveAt: null },
      ],
      acts: [{ actNumber: 1, paidAt: jan31Late, allocations: [{ label: "cap", serviceCents: 1_000n }] }],
    });

    // ORQ-2: débito 800 e crédito vinculado 400 no mesmo instante.
    const orq2a = await process("M-ORQ2A");
    await seedOnline(tx, a, orq2a, {
      appliedCents: 200n, heldCents: 400n, disputeId: "dp-orq2a",
      events: [
        { label: "cap", kind: "capture", occurredAt: nov10, serviceCents: 1_000n, grossCents: 1_000n },
        { label: "deb", kind: "dispute_debit", occurredAt: dec05, serviceCents: 800n, grossCents: 800n },
        { label: "cre", kind: "dispute_credit", occurredAt: dec05, serviceCents: 400n, grossCents: 400n, debitLabel: "deb" },
      ],
      acts: [{ actNumber: 1, paidAt: nov10, allocations: [{ label: "cap", serviceCents: 1_000n }] }],
    });

    // ORQ-2 R6: desvinculação empatada com o novo ato no mesmo instante de dezembro.
    const orq2b = await process("M-ORQ2B");
    await seedOnline(tx, a, orq2b, {
      appliedCents: 10_000n, disputeId: "dp-orq2b",
      events: [
        { label: "cap", kind: "capture", occurredAt: nov10, serviceCents: 10_000n, grossCents: 10_000n },
        { label: "deb", kind: "dispute_debit", occurredAt: dec05, serviceCents: 10_000n, grossCents: 10_000n },
        { label: "cre", kind: "dispute_credit", occurredAt: dec05, serviceCents: 10_000n, grossCents: 10_000n, debitLabel: "deb" },
      ],
      acts: [
        { actNumber: 1, paidAt: nov10, allocations: [{ label: "cap", serviceCents: 10_000n }] },
        { actNumber: 2, paidAt: dec05, allocations: [{ label: "cre", serviceCents: 10_000n }] },
      ],
      unlinks: [{ actNumber: 1, reason: "dispute", occurredAt: dec05 }],
    });

    // Acervo 14.000: livro 10.000 + baixa histórica de-para (deduzida) + baixa distinta 4.000.
    const arch14 = await process("M-ARCH14");
    const arch14Settlement = await seedCounter(tx, a, { processId: arch14, paidAt: nov18, amountCents: 10_000n });
    await seedArchive(tx, a, {
      vehicleKey: "7001", companyKey: "2", yardId: a.yardA.id, paidOn: "2026-11-20", promotedTo: arch14,
      items: [
        { key: "70011", valtotal: "100.00", valunit: "100.00", quant: "1", mapToSettlementId: arch14Settlement },
        { key: "70012", valtotal: "40.00", valunit: "40.00", quant: "1" },
      ],
    });

    // Acervo 10.000 parcial: candidato histórico de identidade ambígua (mesmo valor, sem de-para).
    const arch10 = await process("M-ARCH10");
    await seedCounter(tx, a, { processId: arch10, paidAt: nov18, amountCents: 10_000n });
    await seedArchive(tx, a, {
      vehicleKey: "7002", companyKey: "2", yardId: a.yardA.id, paidOn: "2026-11-20", promotedTo: arch10,
      items: [{ key: "70021", valtotal: "100.00", valunit: "100.00", quant: "1" }],
    });

    // G1 (duas janelas): parcela de 10.000 do acervo com de-para para o LANÇAMENTO vivo —
    // baixa de balcão e recibo on-line lançados em dezembro; o acervo de novembro não a repete.
    const g1c = await process("M-G1C");
    const g1cSettlement = await seedCounter(tx, a, { processId: g1c, paidAt: dec02, amountCents: 10_000n });
    const g1cEntry = await tx.impoundManualSettlement.findUniqueOrThrow({
      where: { id: g1cSettlement }, select: { entry_id: true },
    });
    await seedArchive(tx, a, {
      vehicleKey: "7003", companyKey: "2", yardId: a.yardA.id, paidOn: "2026-11-20", promotedTo: g1c,
      items: [{ key: "70031", valtotal: "100.00", valunit: "100.00", quant: "1", mapToEntryId: g1cEntry.entry_id }],
    });

    const g1o = await process("M-G1O");
    const g1oSeed = await seedOnline(tx, a, g1o, {
      appliedCents: 10_000n,
      events: [{ label: "cap", kind: "capture", occurredAt: dec02, serviceCents: 10_000n, grossCents: 10_000n }],
      acts: [{ actNumber: 1, paidAt: dec02, allocations: [{ label: "cap", serviceCents: 10_000n }] }],
    });
    const g1oActEntry = await tx.impoundManualSettlement.findUniqueOrThrow({
      where: { id: g1oSeed.actIds.get(1)! }, select: { entry_id: true },
    });
    await seedArchive(tx, a, {
      vehicleKey: "7004", companyKey: "2", yardId: a.yardA.id, paidOn: "2026-11-20", promotedTo: g1o,
      items: [{ key: "70041", valtotal: "100.00", valunit: "100.00", quant: "1", mapToEntryId: g1oActEntry.entry_id }],
    });

    const g2 = await process("M-G2");
    await seedOnline(tx, a, g2, {
      appliedCents: 10_000n,
      heldCents: 3_000n,
      events: [
        { label: "cap-1", kind: "capture", occurredAt: nov10, serviceCents: 5_500n, grossCents: 5_500n },
        { label: "cap-2", kind: "capture", occurredAt: nov15, serviceCents: 7_500n, grossCents: 7_500n },
      ],
      acts: [{
        actNumber: 1, paidAt: nov18,
        allocations: [{ label: "cap-1", serviceCents: 4_000n }, { label: "cap-2", serviceCents: 6_000n }],
      }],
    });
    await seedArchive(tx, a, {
      vehicleKey: "7005", companyKey: "2", yardId: a.yardA.id, paidOn: "2026-11-20", promotedTo: g2,
      items: [{ key: "70051", valtotal: "40.00", valunit: "40.00", quant: "1" }],
    });

    const g2Three = await process("M-G2-TRIO");
    const parts = [2_000n, 2_500n, 3_500n, 11_000n];
    await seedOnline(tx, a, g2Three, {
      appliedCents: 19_000n,
      events: parts.map((serviceCents, index) => ({
        label: `trio-${index}`, kind: "capture", occurredAt: new Date(nov10.getTime() + index * 1000),
        serviceCents, grossCents: serviceCents,
      })),
      acts: [{
        actNumber: 1, paidAt: nov18,
        allocations: parts.map((serviceCents, index) => ({ label: `trio-${index}`, serviceCents })),
      }],
    });
    await seedArchive(tx, a, {
      vehicleKey: "7006", companyKey: "2", yardId: a.yardA.id, paidOn: "2026-11-20", promotedTo: g2Three,
      items: [{ key: "70061", valtotal: "80.00", valunit: "80.00", quant: "1" }],
    });

    // T-MO-09 na organização A.
    const t09 = await process("M-T09");
    await seedCounter(tx, a, { processId: t09, paidAt: nov20, amountCents: 6_000n });
    return value;
  });

  // T-MO-09 nas organizações B (lançamento no pátio errado) e C.
  const comparison = new Map<string, string>();
  for (const org of [b, c]) {
    const values = await withTenantRls(db, org.tenantId, async (tx) => {
      const processId = await seedProcess(tx, org, "M-T09");
      // Org B: o lançamento carimba o pátio B; o alcance restrito é só do pátio A.
      const entryYard = org === b ? org.yardB.id : org.yardA.id;
      await seedCounter(tx, org, { processId, paidAt: nov20, amountCents: 6_000n, yardId: entryYard });
      return processId;
    });
    comparison.set(org.tenantId, values);
  }

  // Rodapé 12.000: linha visível 10.000 + baixa elegível 2.000 de ficha sem evento de custódia,
  // ficha só com data/valor avulsos e intenção pendente sem contribuição nem linha.
  const footer = await withTenantRls(db, d.tenantId, async (tx) => {
    const live = await seedProcess(tx, d, "M-FOOT-LIVE");
    await seedCounter(tx, d, { processId: live, paidAt: nov10, amountCents: 10_000n });
    const counted = await seedArchive(tx, d, {
      vehicleKey: "9001", companyKey: "3", yardId: d.yardA.id, paidOn: "2026-11-15",
      items: [{ key: "90011", valtotal: "20.00", valunit: "20.00", quant: "1" }],
    });
    const loose = await seedArchive(tx, d, {
      vehicleKey: "9002", companyKey: "3", yardId: d.yardA.id, paidOn: "2026-11-10",
      extraPayload: { ve_valor_pago: "50.00" },
      items: [{ key: "90021", valtotal: "50.00", valunit: "50.00", quant: "1", descricao: null }],
    });
    const pending = await seedProcess(tx, d, "M-FOOT-PEND");
    await tx.impoundPaymentIntent.create({ data: {
      tenant_id: d.tenantId, process_id: pending, amount: "50.00", methods: ["pix"],
      payer_name: "Pagador sintético", payer_document: "00000000000", provider: "stripe",
      status: "pending", expires_at: nov20, payment_connection_id: d.connection.id, settled_charge_ids: [],
    } });
    return { live, countedRecordId: counted.recordId, looseRecordId: loose.recordId, pending };
  });

  // f/g compõem assim: o mesmo snapshot alimenta custódia, histórico e dinheiro;
  // allowedYardIds é o conjunto resolvido pelo repositório canônico (alcance ∩ filtro).
  async function readMoney(actor: ReportActor, filters: MonthlyAuthorityFilters) {
    const access: MonthlyAuthorityAccess = { kind: "console", actor };
    const prepared = await repository.prepareRead(access, filters);
    const window = prepared.window;
    assert.ok(window !== null, "janela da competência obrigatória");
    return withTenantRls(db, prepared.tenantId, async (tx) => {
      const reach = await resolveActorAccessScope({
        listByUserForTenant: (userId, organizationId) => resolveCanonicalUserAccessScopes(tx, userId, organizationId),
      }, actor);
      const restrictedYards = reach?.organizationWide === false ? [...reach.yardIds] : undefined;
      const yards = await tx.yard.findMany({
        where: { tenant_id: prepared.tenantId, id: restrictedYards === undefined ? undefined : { in: restrictedYards } },
        select: { id: true },
      });
      const allowedYardIds = yards.map(({ id }) => id).filter((id) => filters.yardId === undefined || id === filters.yardId);
      const snapshot = await repository.readInSnapshot(tx, prepared);
      const request: MonthlyMoneyReadRequest = {
        tenantId: prepared.tenantId, window, timeZone: zone, allowedYardIds,
        unitIds: prepared.unitIds, filters: prepared.filters,
      };
      const money = await readMonthlyAuthorityMoney(tx, request, snapshot.history);
      return { snapshot, money };
    });
  }
  const read = readMoney;
  const month = (value: string, origin?: string, extra: Partial<MonthlyAuthorityFilters> = {}) =>
    ({ month: value, dateMode: "both", ...(origin ? { origin } : {}), ...extra }) as MonthlyAuthorityFilters;
  const lineOf = (money: MonthlyAuthorityMoney, key: string | undefined) =>
    key === undefined ? undefined : money.lines.find((row) => row.key === key)?.amountCents;

  await t.test("R1: ingresso maior que o aplicado; retido não contribui; linha comprovada vira zero nos meses seguintes", async () => {
    const origin = "M-R1";
    const november = await read(a.actor, month("2026-11", origin));
    assert.equal(november.money.totalCents, 10_000n);
    assert.equal(lineOf(november.money, ids.get(origin)), 10_000n);
    assert.equal(november.money.coverage.partial, false);
    const december = await read(a.actor, month("2026-12", origin));
    assert.equal(december.money.totalCents, 0n);
    assert.equal(lineOf(december.money, ids.get(origin)), 0n, "conjunto comprovado sem contribuições tem zero");
    const january = await read(a.actor, month("2027-01", origin));
    assert.equal(january.money.totalCents, 0n);
  });

  await t.test("R2 e R2b: devolução consome primeiro o retido do MESMO recibo", async () => {
    const same = await read(a.actor, month("2026-12", "M-R2"));
    assert.equal(same.money.totalCents, 0n);
    assert.equal((await read(a.actor, month("2026-11", "M-R2"))).money.totalCents, 10_000n);
    const distinct = await read(a.actor, month("2026-12", "M-R2B"));
    assert.equal(distinct.money.totalCents, -5_000n, "retido de outro recibo não absorve a devolução");
    assert.equal((await read(a.actor, month("2026-11", "M-R2B"))).money.totalCents, 10_000n);
  });

  await t.test("R3: ato held: aplica em dezembro pela criação, sem retroagir a novembro", async () => {
    assert.equal((await read(a.actor, month("2026-11", "M-R3"))).money.totalCents, 0n);
    const december = await read(a.actor, month("2026-12", "M-R3"));
    assert.equal(december.money.totalCents, 10_000n);
    assert.equal(lineOf(december.money, ids.get("M-R3")), 10_000n);
  });

  await t.test("R4: devolução que dispara desvinculação devolve todo o aplicado, uma vez", async () => {
    assert.equal((await read(a.actor, month("2026-11", "M-R4"))).money.totalCents, 10_000n);
    const december = await read(a.actor, month("2026-12", "M-R4"));
    assert.equal(december.money.totalCents, -10_000n);
    assert.deepEqual(december.money.contributions.map((row) => row.amountCents), [-10_000n]);
  });

  await t.test("R5: sem desvinculação só o que excede o retido sai do aplicado (M-MO-04 bruto ≠ serviço)", async () => {
    assert.equal((await read(a.actor, month("2026-11", "M-R5"))).money.totalCents, 10_000n);
    assert.equal((await read(a.actor, month("2026-12", "M-R5"))).money.totalCents, -2_000n);
  });

  await t.test("R6: disputa desfaz em dezembro e o novo ato reaplica em janeiro", async () => {
    const totals = [];
    for (const [value, expected] of [["2026-11", 10_000n], ["2026-12", -10_000n], ["2027-01", 10_000n]] as const) {
      const result = await read(a.actor, month(value, "M-R6"));
      totals.push(result.money.totalCents);
      assert.equal(result.money.totalCents, expected, value);
    }
    assert.deepEqual(totals, [10_000n, -10_000n, 10_000n]);
  });

  await t.test("R7 e T-MO-07: estorno de balcão integral e nova baixa por ato próprio", async () => {
    assert.equal((await read(a.actor, month("2026-11", "M-R7"))).money.totalCents, 10_000n);
    const december = await read(a.actor, month("2026-12", "M-R7"));
    assert.equal(december.money.totalCents, -2_000n);
    assert.deepEqual(december.money.contributions.map((row) => row.amountCents), [-10_000n, 8_000n]);
  });

  await t.test("R8 e M-MO-04: paid_at corta a competência com lançamento no mês oposto", async () => {
    assert.equal((await read(a.actor, month("2026-11", "M-R8"))).money.totalCents, 1_000n);
    assert.equal((await read(a.actor, month("2026-12", "M-R8"))).money.totalCents, 2_000n);
  });

  await t.test("R9, T-MO-09 e M-MO-08: o dinheiro fica no pátio carimbado no lançamento", async () => {
    for (const origin of ["M-R9C", "M-R9O"]) {
      const inA = await read(a.actor, month("2026-11", origin, { yardId: a.yardA.id }));
      assert.equal(inA.money.totalCents, 4_000n, `${origin} no pátio A`);
      const inB = await read(a.actor, month("2026-11", origin, { yardId: a.yardB.id }));
      assert.equal(inB.money.totalCents, 0n, `${origin} no pátio B`);
      assert.equal(inB.money.lines.length, 0, "pátio B não recebe linha nem célula do fato de A");
      const restricted = await read(a.restricted, month("2026-11", origin));
      assert.equal(restricted.money.totalCents, 4_000n, `${origin} ator restrito a A`);
    }
  });

  await t.test("R10: saldo gravado divergente exclui o recibo e marca cobertura parcial", async () => {
    const november = await read(a.actor, month("2026-11", "M-R10"));
    assert.equal(november.money.totalCents, 0n);
    assert.equal(november.money.coverage.partial, true);
    assert.equal(november.money.coverage.receipts, 1);
    assert.equal(november.money.lines.length, 0);
  });

  await t.test("ORQ-1: ajuste pendente sinaliza só o mês do ajuste; janeiro conserva 1.000", async () => {
    const january = await read(a.actor, month("2027-01", "M-ORQ1"));
    assert.equal(january.money.totalCents, 1_000n);
    assert.equal(january.money.coverage.partial, false);
    assert.equal(january.money.coverage.receipts, 0);
    const february = await read(a.actor, month("2027-02", "M-ORQ1"));
    assert.equal(february.money.totalCents, 0n);
    assert.equal(lineOf(february.money, ids.get("M-ORQ1")), 0n);
    assert.equal(february.money.coverage.partial, true);
    assert.equal(february.money.coverage.receipts, 1);
  });

  await t.test("ORQ-2: crédito vinculado restaura o débito do mesmo instante; desvinculação empata com o novo ato", async () => {
    assert.equal((await read(a.actor, month("2026-11", "M-ORQ2A"))).money.totalCents, 1_000n);
    assert.equal((await read(a.actor, month("2026-12", "M-ORQ2A"))).money.totalCents, -800n);
    const tied = await read(a.actor, month("2026-12", "M-ORQ2B"));
    assert.equal(tied.money.totalCents, 0n);
    assert.deepEqual(tied.money.contributions.map((row) => row.amountCents), [-10_000n, 10_000n]);
    assert.equal((await read(a.actor, month("2026-11", "M-ORQ2B"))).money.totalCents, 10_000n);
  });

  await t.test("Acervo 14.000: de-para deduz a mesma baixa e a parcela distinta soma na linha canônica", async () => {
    const november = await read(a.actor, month("2026-11", "M-ARCH14"));
    assert.equal(november.money.totalCents, 14_000n);
    assert.equal(lineOf(november.money, ids.get("M-ARCH14")), 14_000n);
    assert.deepEqual(november.money.partialLineKeys, []);
    assert.deepEqual(november.money.coverage.archive, { ambiguous: 0, counted: 1, unproven: 0 });
    assert.equal(november.money.coverage.partial, false);
  });

  await t.test("Acervo 10.000 parcial: identidade ambígua omite a histórica e marca a cobertura", async () => {
    const november = await read(a.actor, month("2026-11", "M-ARCH10"));
    assert.equal(november.money.totalCents, 10_000n);
    assert.equal(lineOf(november.money, ids.get("M-ARCH10")), 10_000n);
    assert.deepEqual(november.money.partialLineKeys, [ids.get("M-ARCH10")]);
    assert.deepEqual(november.money.coverage.archive, { ambiguous: 1, counted: 0, unproven: 0 });
    assert.equal(november.money.coverage.partial, true);
  });

  await t.test("T-MO-07 G2 · console e portal sinalizam a ficha na lista e no XLSX", async () => {
    const actor: ReportActor = {
      ...a.actor, roles: ["manager"], permissions: ["reports:read", "reports:money:read", "reports:export"],
    };
    const reports = new MonthlyAuthorityService(new PrismaMonthlyAuthoritySource(db), async () => actor);
    const accesses: MonthlyAuthorityAccess[] = [
      { kind: "console", actor },
      { kind: "portal", tenantId: a.tenantId, context: {
        credentialId: randomUUID(), ip: "test-ip", credKey: "test-credential", unitIds: [a.unit.id],
      } },
    ];
    for (const access of accesses) {
      const filters = month("2026-11", "M-ARCH10");
      const listed = await reports.list(access, filters, { limit: 20, offset: 0 });
      assert.equal(listed.total, 1, access.kind);
      assert.equal(listed.items[0]?.receivedAmount, "100,00", access.kind);
      assert.equal(listed.items[0]?.receiptsPartial, true, access.kind);
      assert.equal(listed.totals.receivedAmount, "100,00", access.kind);
      assert.equal(listed.coverage.receiptsPartial, true, access.kind);
      const exported = await reports.requestExport(access, filters, async () => access);
      assert.equal(exported.status, 200);
      assert.ok(exported.file);
      const workbook = exported.file.body.toString("utf8");
      assert.ok(workbook.includes('<c r="AD5" s="1" t="inlineStr"><is><t>100,00</t>'), access.kind);
      assert.ok(workbook.includes("Cobertura parcial de valores recebidos."), access.kind);
    }
  });

  await t.test("G1 e T-MO-07: de-para com o lançamento vivo deduz a parcela do acervo nas duas janelas", async () => {
    for (const origin of ["M-G1C", "M-G1O"]) {
      const november = await read(a.actor, month("2026-11", origin));
      assert.equal(november.money.totalCents, 0n, `${origin}: o acervo não repete a parcela já lançada no livro`);
      assert.equal(lineOf(november.money, ids.get(origin)), 0n, `${origin}: linha comprovada sem contribuição no mês`);
      assert.deepEqual(november.money.coverage.archive, { ambiguous: 0, counted: 0, unproven: 0 }, origin);
      const december = await read(a.actor, month("2026-12", origin));
      assert.equal(december.money.totalCents, 10_000n, origin);
      assert.equal(lineOf(december.money, ids.get(origin)), 10_000n, origin);
      assert.deepEqual(december.money.coverage.archive, { ambiguous: 0, counted: 0, unproven: 0 }, origin);
      assert.equal(december.money.coverage.partial, false, `${origin}: de-para explícito não é identidade ambígua`);
      assert.equal(
        november.money.totalCents + december.money.totalCents,
        10_000n,
        `${origin}: a parcela de 10.000 conta uma vez nas duas janelas (sem o conserto: 20.000)`,
      );
    }
  });

  await t.test("G2 e T-MO-07: alocação ambígua não duplica a baixa na linha nem no rodapé", async () => {
    for (const [origin, expected] of [["M-G2", 10_000n], ["M-G2-TRIO", 19_000n]] as const) {
      const november = await read(a.actor, month("2026-11", origin));
      assert.equal(lineOf(november.money, ids.get(origin)), expected, origin);
      assert.equal(november.money.totalCents, expected, origin);
      assert.deepEqual(november.money.coverage.archive, { ambiguous: 1, counted: 0, unproven: 0 }, origin);
      assert.equal(november.money.coverage.partial, true, origin);
    }
  });

  await t.test("T-MO-04 rodapé: baixa de ficha sem linha visível entra no total; data/valor avulsos e intenção pendente não", async () => {
    const november = await read(d.actor, month("2026-11"));
    assert.equal(november.money.totalCents, 12_000n);
    assert.equal(lineOf(november.money, footer.live), 10_000n);
    const archiveLine = november.money.lines.find((row) => row.key === footer.countedRecordId);
    assert.equal(archiveLine?.amountCents, 2_000n);
    assert.equal(archiveLine?.historicalRecordId, footer.countedRecordId);
    assert.equal(lineOf(november.money, footer.looseRecordId), undefined, "ficha sem baixa comprovada tem célula vazia");
    assert.equal(lineOf(november.money, footer.pending), undefined, "intenção pendente não gera linha");
    assert.deepEqual(november.money.coverage.archive, { ambiguous: 0, counted: 1, unproven: 1 });
    assert.equal(november.money.coverage.partial, false);
  });

  await t.test("T-MO-09: três organizações; cada leitor vê só os seus fatos e o pátio errado fica fora do alcance", async () => {
    for (const org of [a, b, c]) {
      const result = await read(org.actor, month("2026-11", "M-T09"));
      assert.equal(result.money.totalCents, 6_000n, org.tenantId);
      assert.deepEqual(result.money.lines.map((row) => row.key), [comparison.get(org.tenantId) ?? ids.get("M-T09")]);
    }
    const wrongYardA = await read(b.actor, month("2026-11", "M-T09", { yardId: b.yardA.id }));
    assert.equal(wrongYardA.money.totalCents, 0n);
    assert.equal(wrongYardA.money.lines.length, 0);
    const wrongYardB = await read(b.actor, month("2026-11", "M-T09", { yardId: b.yardB.id }));
    assert.equal(wrongYardB.money.totalCents, 6_000n);
    const restricted = await read(b.restricted, month("2026-11", "M-T09"));
    assert.equal(restricted.money.totalCents, 0n, "alcance restrito ao pátio A não recebe o lançamento do pátio B");
    assert.equal(restricted.money.lines.length, 0);
  });
});
