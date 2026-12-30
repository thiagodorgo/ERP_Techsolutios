import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";

import type { VehicleConnectMethod } from "./vehicle-connect.service.js";
import { acceptsVehicleRefundRoute, decideVehicleMarginAdjustment, planVehicleMarginReturn, type VehicleMarginReversal, type VehicleMarginReturnStore, type VehicleMarginReturnClaim } from "./vehicle-margin-adjustment.service.js";

type ReversalEvidence = {
  tenantId: string;
  receiptId: string;
  request: VehicleMarginReversal;
  occurredAt: Date;
  postingMonth: string;
};

type Origin = { id: string; service: bigint; margin: bigint };

export async function recordVehicleMarginReversalInTx(tx: Prisma.TransactionClient, input: ReversalEvidence) {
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
  const disputes = await tx.$queryRaw<{ id: string; phase: "open" | "won" | "lost" }[]>`
    SELECT provider_dispute_id AS id, phase FROM vehicle_margin_dispute_events
    WHERE tenant_id = ${tenantId}::uuid AND origin_entry_id = ${origin.id}::uuid
  `;
  const terminal = new Set(disputes.filter(row => row.phase !== "open").map(row => row.id));
  const opened = disputes.find(row => row.phase === "open" && !terminal.has(row.id));
  if ("disputeId" in request) {
    if (!request.disputeId.trim() || request.disputeId.length > 190) return "review";
    const existing = disputes.find(row => row.id === request.disputeId && row.phase !== "open");
    if (existing) {
      return request.kind === "dispute_open" ||
        (request.kind === "dispute_won" ? existing.phase === "won" : existing.phase === "lost") ? "replay" : "review";
    }
  }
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
  if (decision.kind === "adjust") {
    if (decision.economicId.length > 190) return "review";
    const feeReturn = "feeReturn" in request ? request.feeReturn : undefined;
    if (feeReturn && (feeReturn.evidence.length > 200 || !feeReturn.evidence.trim() ||
        !Number.isSafeInteger(feeReturn.feeAlreadyReturnedCents) || feeReturn.feeAlreadyReturnedCents < 0 ||
        feeReturn.feeAlreadyReturnedCents > decision.returnedMarginCents)) return "review";
    const instruction = feeReturn ? planVehicleMarginReturn({
      economicId: decision.economicId, marginCents: decision.returnedMarginCents, ...feeReturn,
      mode: request.kind === "refund" && request.route === "external" ? "external_confirmed" : "provider_refund_confirmed",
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
    if (instruction) {
      await tx.$executeRaw`
        INSERT INTO vehicle_margin_return_requests (tenant_id, receipt_id, economic_id, channel, amount_cents, evidence, requested_at)
        VALUES (${tenantId}::uuid, ${receiptId}::uuid, ${instruction.economicId}, ${instruction.channel},
          ${instruction.amountCents}::bigint, ${instruction.evidence}, ${occurredAt})
        ON CONFLICT (tenant_id, receipt_id, economic_id) DO NOTHING
      `;
    }
  }
  const disputeId = decision.kind === "adjust" ? decision.resolvedDisputeId : decision.disputeId;
  if (disputeId) {
    const phase = decision.kind === "reserve" ? "open" : decision.kind === "release" ? "won" : "lost";
    await tx.$executeRaw`
      INSERT INTO vehicle_margin_dispute_events (tenant_id, origin_entry_id, provider_dispute_id, phase,
        reserved_margin_cents, company_fee_cents, observed_at)
      VALUES (${tenantId}::uuid, ${origin.id}::uuid, ${disputeId}, ${phase},
        ${decision.kind === "reserve" ? decision.marginCents : 0}::bigint,
        ${decision.kind === "adjust" ? decision.separateCompanyFeeCents : 0}::bigint, ${occurredAt})
      ON CONFLICT (tenant_id, origin_entry_id, provider_dispute_id, phase) DO NOTHING
    `;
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
               q.amount_cents AS "amountCents", q.channel, q.evidence, q.dispatch_state AS state,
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
