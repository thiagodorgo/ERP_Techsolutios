import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";

import type { VehicleConnectMethod } from "./vehicle-connect.service.js";
import { acceptsVehicleRefundRoute, decideVehicleMarginAdjustment, planVehicleMarginReturn, type FeeReturnEvidence, type VehicleDisputeLoss, type VehicleMarginReversal, type VehicleMarginReturnStore, type VehicleMarginReturnClaim } from "./vehicle-margin-adjustment.service.js";

type ReversalEvidence = {
  tenantId: string;
  receiptId: string;
  request: VehicleMarginReversal;
  occurredAt: Date;
  postingMonth: string;
};

type Origin = { id: string; service: bigint; margin: bigint };
type LossFact = Pick<VehicleDisputeLoss, "movementId" | "returnedServiceCents" | "unrecoverableFeeCents"> & { postingMonth: string };
type DisputeEvent = { id: string; originId: string; observedAt: Date } & (
  | { phase: "open" | "won"; details: null }
  | { phase: "loss_pending"; details: LossFact }
  | { phase: "loss_evidence"; details: FeeReturnEvidence }
  | { phase: "lost"; details: LossFact | null }
);

function sameLoss(saved: LossFact, request: VehicleDisputeLoss) {
  return saved.movementId === request.movementId && saved.returnedServiceCents === request.returnedServiceCents &&
    saved.unrecoverableFeeCents === request.unrecoverableFeeCents;
}

function validFeeEvidence(fee: FeeReturnEvidence, maxCents: number) {
  return !!fee.evidence.trim() && fee.evidence.length <= 200 &&
    Number.isSafeInteger(fee.feeAlreadyReturnedCents) && fee.feeAlreadyReturnedCents >= 0 &&
    fee.feeAlreadyReturnedCents <= maxCents;
}

async function completeDisputeReturn(tx: Prisma.TransactionClient, input: ReversalEvidence, request: VehicleDisputeLoss) {
  const fee = request.feeReturn;
  if (!fee) return "replay";
  if (!validFeeEvidence(fee, Number.MAX_SAFE_INTEGER)) return "review";
  const { tenantId, receiptId } = input;
  const [order] = await tx.$queryRaw<{ amount: bigint; state: string; providerReturned: bigint | null }[]>`
    SELECT amount_cents AS amount, dispatch_state AS state, provider_returned_cents AS "providerReturned"
    FROM vehicle_margin_return_requests
    WHERE tenant_id = ${tenantId}::uuid AND receipt_id = ${receiptId}::uuid AND economic_id = ${request.movementId}
    FOR UPDATE
  `;
  if (!order) return "replay";
  if (order.state !== "awaiting_evidence") {
    return order.providerReturned === null || order.providerReturned === BigInt(fee.feeAlreadyReturnedCents) ? "replay" : "review";
  }
  if (!validFeeEvidence(fee, Number(order.amount))) return "review";
  const state = BigInt(fee.feeAlreadyReturnedCents) === order.amount ? "satisfied" : "ready";
  await tx.$executeRaw`
    UPDATE vehicle_margin_return_requests
    SET provider_returned_cents = ${fee.feeAlreadyReturnedCents}::bigint, return_evidence = ${fee.evidence}, dispatch_state = ${state}
    WHERE tenant_id = ${tenantId}::uuid AND receipt_id = ${receiptId}::uuid AND economic_id = ${request.movementId}
      AND dispatch_state = 'awaiting_evidence'
  `;
  return "completed";
}

async function insertDisputeReturn(
  tx: Prisma.TransactionClient, input: ReversalEvidence, request: VehicleDisputeLoss, marginCents: number,
) {
  const { tenantId, receiptId, occurredAt } = input;
  const fee = request.feeReturn;
  const dispatchState = !fee ? "awaiting_evidence" : fee.feeAlreadyReturnedCents === marginCents ? "satisfied" : "ready";
  return tx.$executeRaw`
    INSERT INTO vehicle_margin_return_requests (tenant_id, receipt_id, economic_id, channel, amount_cents,
      evidence, requested_at, dispatch_state, provider_returned_cents, return_evidence)
    VALUES (${tenantId}::uuid, ${receiptId}::uuid, ${request.movementId}, 'separate_fee',
      ${marginCents}::bigint, ${request.disputeId}, ${occurredAt}, ${dispatchState},
      ${fee?.feeAlreadyReturnedCents ?? null}::bigint, ${fee?.evidence ?? null})
    ON CONFLICT (tenant_id, receipt_id, economic_id) DO NOTHING
  `;
}

async function reconcileLegacyDisputeReturn(
  tx: Prisma.TransactionClient, input: ReversalEvidence, request: VehicleDisputeLoss, lossAt: Date,
) {
  if (!request.feeReturn) return "replay";
  if (!request.movementId.trim() || request.movementId.length > 190 ||
      !Number.isSafeInteger(request.returnedServiceCents) || request.returnedServiceCents < 0 ||
      !Number.isSafeInteger(request.unrecoverableFeeCents) || request.unrecoverableFeeCents < 0) return "review";
  const { tenantId, receiptId } = input;
  // Old terminal rows lack a movement reference. Require the original posted debit for the same
  // receipt and loss instant before attributing any old ledger adjustment to the dispute.
  const [verified] = await tx.$queryRaw<{ margin: bigint }[]>`
    SELECT sum(-adjustment.margin_cents)::bigint AS margin
    FROM impound_payment_receipts receipt
    JOIN impound_payment_money_events debit
      ON debit.tenant_id = receipt.tenant_id AND debit.receipt_id = receipt.id
    JOIN vehicle_margin_ledger_entries adjustment
      ON adjustment.tenant_id = debit.tenant_id AND adjustment.payment_receipt_id = debit.receipt_id
      AND adjustment.adjustment_event_ref = debit.provider_movement_id AND adjustment.paid_at = debit.occurred_at
    WHERE receipt.tenant_id = ${tenantId}::uuid AND receipt.id = ${receiptId}::uuid
      AND receipt.dispute_id = ${request.disputeId} AND receipt.dispute_result = 'lost'
      AND debit.kind IN ('dispute_debit', 'refund') AND debit.entry_id IS NOT NULL
      AND debit.provider_movement_id = ${request.movementId} AND debit.occurred_at = ${lossAt}
      AND debit.service_cents = ${request.returnedServiceCents}::bigint
      AND adjustment.adjustment_of_entry_id IS NOT NULL AND adjustment.modality = 'direct_charge_reversal'
      AND adjustment.evidence->>'route' = 'provider'
    HAVING count(*) > 0
  `;
  if (!verified || !validFeeEvidence(request.feeReturn, Number(verified.margin))) return "review";
  if (verified.margin === 0n) return "replay";
  const inserted = await insertDisputeReturn(tx, { ...input, occurredAt: lossAt }, request, Number(verified.margin));
  return inserted ? "completed" : "replay";
}

type ReversalResult = "not_applied" | "review" | "replay" | "adjust" | "reserve" | "release" | "await_open" | "completed";

export async function recordVehicleMarginReversalInTx(tx: Prisma.TransactionClient, input: ReversalEvidence): Promise<ReversalResult> {
  const { tenantId, receiptId, occurredAt, postingMonth, request } = input;
  const canonical = "vehicle-receipt:" + receiptId;
  // The receipt is already locked by the settlement unit. Its lock serializes all of its economic movements.
  const origins = await tx.$queryRaw<Origin[]>`
    SELECT id, base_cents AS service, margin_cents AS margin
    FROM vehicle_margin_ledger_entries
    WHERE tenant_id = ${tenantId}::uuid AND canonical_payment_ref = ${canonical} AND adjustment_of_entry_id IS NULL
    ORDER BY installment
  `;
  const origin = origins[0];
  if (!origin) return "not_applied";
  const [guide] = await tx.$queryRaw<{ service: bigint; margin: bigint; method: VehicleConnectMethod }[]>`
    SELECT a.service_cents AS service, a.margin_cents AS margin, a.method
    FROM impound_payment_receipts r
    JOIN vehicle_direct_charge_outbox o
      ON o.tenant_id = r.tenant_id AND o.provider_intent_id = r.provider_payment_intent_id AND o.state = 'sent'
    JOIN vehicle_direct_charge_attempts a ON a.tenant_id = o.tenant_id AND a.id = o.attempt_id AND a.intent_id = r.intent_id
    WHERE r.tenant_id = ${tenantId}::uuid AND r.id = ${receiptId}::uuid AND r.provider = 'stripe'
  `;
  if (!guide || !acceptsVehicleRefundRoute(guide.method, request)) return "review";
  const [prior] = await tx.$queryRaw<{ moves: string[]; base: bigint; margin: bigint; observed: bigint }[]>`
    WITH adjustments AS (
      SELECT adjustment_event_ref, base_cents, margin_cents, evidence FROM vehicle_margin_ledger_entries
      WHERE tenant_id = ${tenantId}::uuid AND canonical_payment_ref = ${canonical} AND adjustment_of_entry_id IS NOT NULL
    ), events AS (
      SELECT adjustment_event_ref, max((evidence->>'observedServiceCents')::bigint) AS observed
      FROM adjustments GROUP BY adjustment_event_ref
    )
    SELECT COALESCE(array_agg(adjustment_event_ref), ARRAY[]::text[]) AS moves,
      COALESCE(sum(-base_cents), 0)::bigint AS base, COALESCE(sum(-margin_cents), 0)::bigint AS margin,
      (SELECT COALESCE(sum(observed), 0)::bigint FROM events) AS observed
    FROM adjustments
  `;
  const disputes = await tx.$queryRaw<DisputeEvent[]>`
    SELECT provider_dispute_id AS id, origin_entry_id AS "originId", phase, details, observed_at AS "observedAt"
    FROM vehicle_margin_dispute_events
    WHERE tenant_id = ${tenantId}::uuid AND origin_entry_id IN (
      SELECT id FROM vehicle_margin_ledger_entries
      WHERE tenant_id = ${tenantId}::uuid AND canonical_payment_ref = ${canonical} AND adjustment_of_entry_id IS NULL
    )
  `;
  const terminal = new Set(disputes.filter(row => row.phase === "lost" || row.phase === "won").map(row => row.id));
  const opened = disputes.find(row => row.phase === "open" && !terminal.has(row.id));
  const disputeId = "disputeId" in request ? request.disputeId : undefined;
  const pending = disputes.find((row): row is Extract<DisputeEvent, { phase: "loss_pending" }> =>
    row.id === disputeId && row.phase === "loss_pending");
  const earlyProof = disputes.find((row): row is Extract<DisputeEvent, { phase: "loss_evidence" }> =>
    row.id === disputeId && row.phase === "loss_evidence");
  if (disputeId !== undefined) {
    if (!disputeId.trim() || disputeId.length > 190) return "review";
    const existing = disputes.find(row => row.id === disputeId && (row.phase === "lost" || row.phase === "won"));
    if (existing) {
      if (request.kind === "dispute_open") return "replay";
      if (request.kind === "dispute_won") return existing.phase === "won" ? "replay" : "review";
      if (request.kind !== "dispute_lost" || existing.phase !== "lost") return "review";
      if (!existing.details) return reconcileLegacyDisputeReturn(tx, input, request, existing.observedAt);
      return sameLoss(existing.details, request) ? completeDisputeReturn(tx, input, request) : "review";
    }
    if (pending && (request.kind === "dispute_won" || (request.kind === "dispute_lost" && !sameLoss(pending.details, request)))) {
      return "review";
    }
  }
  const disputeOriginId = pending?.originId ?? (opened?.id === disputeId ? opened?.originId : undefined) ?? origin.id;
  const total = origins.reduce((sums, row) => ({
    serviceCents: sums.serviceCents + Number(row.service), marginCents: sums.marginCents + Number(row.margin),
  }), { serviceCents: 0, marginCents: 0 });
  const frozenGuide = { serviceCents: Number(guide.service), marginCents: Number(guide.margin) };
  const observedServiceCents = "returnedServiceCents" in request ? request.returnedServiceCents : 0;
  const alreadySeen = "movementId" in request && prior!.moves.includes(request.movementId);
  if (!Number.isSafeInteger(observedServiceCents) || observedServiceCents < 0 ||
      (!alreadySeen && Number(prior!.observed) + observedServiceCents > frozenGuide.serviceCents)) return "review";
  const held = Math.max(0, frozenGuide.serviceCents - total.serviceCents - Number(prior!.observed - prior!.base));
  const financialRequest = "returnedServiceCents" in request
    ? { ...request, returnedServiceCents: Math.max(0, observedServiceCents - held) } : request;
  const decision = decideVehicleMarginAdjustment(total, {
    appliedMovementIds: new Set(prior!.moves),
    returnedServiceCents: Number(prior!.base), returnedMarginCents: Number(prior!.margin),
    openDisputeId: opened?.id ?? null,
  }, financialRequest, frozenGuide);

  if (decision.kind === "review" || decision.kind === "replay") return decision.kind;
  const feeReturn = "feeReturn" in request ? request.feeReturn : undefined;
  if ("movementId" in request && request.movementId.length > 190) return "review";
  const lossFact: LossFact | null = request.kind === "dispute_lost" ? {
    movementId: request.movementId, returnedServiceCents: request.returnedServiceCents,
    unrecoverableFeeCents: request.unrecoverableFeeCents, postingMonth,
  } : null;

  if (decision.kind === "await_open" && request.kind === "dispute_lost") {
    if (feeReturn && (!validFeeEvidence(feeReturn, decision.marginCents) ||
        (earlyProof && earlyProof.details.feeAlreadyReturnedCents !== feeReturn.feeAlreadyReturnedCents))) return "review";
    if (!pending) await tx.$executeRaw`
      INSERT INTO vehicle_margin_dispute_events (tenant_id, origin_entry_id, provider_dispute_id, phase,
        reserved_margin_cents, company_fee_cents, observed_at, details)
      VALUES (${tenantId}::uuid, ${disputeOriginId}::uuid, ${request.disputeId}, 'loss_pending',
        0, 0, ${occurredAt}, ${JSON.stringify(lossFact)}::jsonb)
      ON CONFLICT (tenant_id, origin_entry_id, provider_dispute_id, phase) DO NOTHING
    `;
    if (feeReturn && !earlyProof) await tx.$executeRaw`
      INSERT INTO vehicle_margin_dispute_events (tenant_id, origin_entry_id, provider_dispute_id, phase,
        reserved_margin_cents, company_fee_cents, observed_at, details)
      VALUES (${tenantId}::uuid, ${disputeOriginId}::uuid, ${request.disputeId}, 'loss_evidence',
        0, 0, ${occurredAt}, ${JSON.stringify(feeReturn)}::jsonb)
      ON CONFLICT (tenant_id, origin_entry_id, provider_dispute_id, phase) DO NOTHING
    `;
    return "await_open";
  }

  if (decision.kind === "adjust") {
    if (feeReturn && !validFeeEvidence(feeReturn, decision.returnedMarginCents)) return "review";
    const instruction = feeReturn && request.kind === "refund" ? planVehicleMarginReturn({
      economicId: decision.economicId, marginCents: decision.returnedMarginCents, ...feeReturn,
      mode: request.route === "external" ? "external_confirmed" : "provider_refund_confirmed",
    }) : null;
    let baseLeft = BigInt(decision.returnedServiceCents);
    let marginLeft = BigInt(decision.returnedMarginCents);
    const used = await tx.$queryRaw<{ id: string; service: bigint; margin: bigint }[]>`
      SELECT adjustment_of_entry_id AS id, sum(-base_cents)::bigint AS service, sum(-margin_cents)::bigint AS margin
      FROM vehicle_margin_ledger_entries
      WHERE tenant_id = ${tenantId}::uuid AND canonical_payment_ref = ${canonical} AND adjustment_of_entry_id IS NOT NULL
      GROUP BY adjustment_of_entry_id
    `;
    const byOrigin = new Map(used.map(row => [row.id, row]));
    for (const row of origins) {
      const alreadyReturned = byOrigin.get(row.id);
      const service = row.service - (alreadyReturned?.service ?? 0n);
      const margin = row.margin - (alreadyReturned?.margin ?? 0n);
      const baseDelta = service < baseLeft ? service : baseLeft;
      const marginDelta = margin < marginLeft ? margin : marginLeft;
      const unappliedOnly = row.id === origin.id && !decision.returnedServiceCents && !decision.returnedMarginCents && !alreadySeen;
      if (!baseDelta && !marginDelta && !unappliedOnly) continue;
      await tx.$executeRaw`
        INSERT INTO vehicle_margin_ledger_entries (
          tenant_id, yard_id, canonical_payment_ref, installment, channel, paid_at, competence_month,
          base_cents, rate_id, rate_version, rate_percent, margin_cents, fee_cents, gross_cents, modality, evidence,
          adjustment_of_entry_id, adjustment_event_ref, payment_receipt_id
        )
        SELECT tenant_id, yard_id, canonical_payment_ref, installment, channel, ${occurredAt}, ${postingMonth + "-01"}::date,
          ${-baseDelta}, rate_id, rate_version, rate_percent, ${-marginDelta}, 0, ${-(baseDelta + marginDelta)},
          'direct_charge_reversal', ${JSON.stringify({ observedServiceCents, route: request.kind === "refund" ? request.route : "provider", externalProof: request.kind === "refund" ? request.externalProof : undefined })}::jsonb,
          id, ${decision.economicId}, payment_receipt_id
        FROM vehicle_margin_ledger_entries WHERE tenant_id = ${tenantId}::uuid AND id = ${row.id}::uuid
      `;
      baseLeft -= baseDelta;
      marginLeft -= marginDelta;
    }
    if (baseLeft || marginLeft) throw new Error("Direct charge reversal exceeds the original entries.");
    if (decision.returnedMarginCents > 0 && request.kind === "dispute_lost") {
      await insertDisputeReturn(tx, input, request, decision.returnedMarginCents);
    }
    if (instruction) {
      await tx.$executeRaw`
        INSERT INTO vehicle_margin_return_requests (tenant_id, receipt_id, economic_id, channel, amount_cents, evidence, requested_at)
        VALUES (${tenantId}::uuid, ${receiptId}::uuid, ${instruction.economicId}, ${instruction.channel},
          ${instruction.amountCents}::bigint, ${instruction.evidence}, ${occurredAt})
        ON CONFLICT (tenant_id, receipt_id, economic_id) DO NOTHING
      `;
    }
  }
  if (decision.kind === "reserve" || decision.kind === "release" || (decision.kind === "adjust" && decision.resolvedDisputeId)) {
    const phase = decision.kind === "reserve" ? "open" : decision.kind === "release" ? "won" : "lost";
    await tx.$executeRaw`
      INSERT INTO vehicle_margin_dispute_events (tenant_id, origin_entry_id, provider_dispute_id, phase,
        reserved_margin_cents, company_fee_cents, observed_at, details)
      VALUES (${tenantId}::uuid, ${disputeOriginId}::uuid, ${disputeId}, ${phase},
        ${decision.kind === "reserve" ? decision.marginCents : 0}::bigint,
        ${decision.kind === "adjust" ? decision.separateCompanyFeeCents : 0}::bigint, ${occurredAt},
        ${lossFact ? JSON.stringify(lossFact) : null}::jsonb)
      ON CONFLICT (tenant_id, origin_entry_id, provider_dispute_id, phase) DO NOTHING
    `;
    if (decision.kind === "reserve" && pending) {
      const { postingMonth, ...loss } = pending.details;
      return recordVehicleMarginReversalInTx(tx, { ...input, occurredAt: pending.observedAt, postingMonth,
        request: { ...loss, kind: "dispute_lost", disputeId: decision.disputeId,
          ...(earlyProof ? { feeReturn: earlyProof.details } : {}) } });
    }
  }
  return decision.kind;
}

export function createVehicleMarginReturnStore(db: PrismaClient): VehicleMarginReturnStore {
  return {
    claim: (tenantId, receiptId, economicId) => withTenantRls<VehicleMarginReturnClaim | null>(db, tenantId, async tx => {
      const [row] = await tx.$queryRaw<(Omit<VehicleMarginReturnClaim, "action" | "amountCents"> & {
        amountCents: bigint; state: "ready" | "dispatching" | "uncertain";
      })[]>`
        SELECT q.tenant_id AS "tenantId", q.receipt_id AS "receiptId", q.economic_id AS "economicId",
               q.amount_cents - COALESCE(q.provider_returned_cents, 0) AS "amountCents", q.channel,
               COALESCE(q.return_evidence, q.evidence) AS evidence, q.dispatch_state AS state,
               binding.account_id AS "accountId", a.environment, fee.provider_fee_id AS "providerFeeId"
        FROM vehicle_margin_return_requests q
        JOIN impound_payment_receipts r ON r.tenant_id = q.tenant_id AND r.id = q.receipt_id AND r.provider = 'stripe'
        JOIN vehicle_direct_charge_outbox o
          ON o.tenant_id = r.tenant_id AND o.provider_intent_id = r.provider_payment_intent_id AND o.state = 'sent'
        JOIN vehicle_direct_charge_attempts a ON a.tenant_id = o.tenant_id AND a.id = o.attempt_id AND a.intent_id = r.intent_id
        JOIN vehicle_connect_binding_versions binding
          ON binding.tenant_id = a.tenant_id AND binding.environment = a.environment AND binding.version = a.binding_version
        JOIN LATERAL (
          SELECT e.provider_fee_id FROM vehicle_margin_fee_evidence e
          WHERE e.tenant_id = a.tenant_id AND e.attempt_id = a.id AND e.provider_charge_id = r.external_charge_id
          ORDER BY e.observed_at DESC LIMIT 1
        ) fee ON true
        WHERE q.tenant_id = ${tenantId}::uuid AND q.receipt_id = ${receiptId}::uuid AND q.economic_id = ${economicId}
          AND q.dispatch_state IN ('ready', 'dispatching', 'uncertain')
        FOR UPDATE OF q
      `;
      if (!row) return null;
      const { state, amountCents, ...request } = row;
      if (state === "ready") await tx.$executeRaw`
        UPDATE vehicle_margin_return_requests SET dispatch_state = 'dispatching'
        WHERE tenant_id = ${tenantId}::uuid AND receipt_id = ${receiptId}::uuid AND economic_id = ${economicId}
      `;
      return { ...request, amountCents: Number(amountCents), action: state === "ready" ? "create" : "find" };
    }),
    finish: (claim, outcome) => withTenantRls(db, claim.tenantId, async tx => {
      await tx.$executeRaw`
        UPDATE vehicle_margin_return_requests SET dispatch_state = ${outcome.state},
          provider_return_id = ${outcome.state === "sent" ? outcome.providerReturnId : null}
        WHERE tenant_id = ${claim.tenantId}::uuid AND receipt_id = ${claim.receiptId}::uuid AND economic_id = ${claim.economicId}
          AND dispatch_state IN ('dispatching', 'uncertain')
      `;
    }),
  };
}
