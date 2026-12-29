import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import {
  RECOVERY_LEASE_MS, RECOVERY_PER_TENANT, RECOVERY_WINDOW_MS, recoveryCandidate, recoverySchedule,
  RECOVERY_SCAN_COMPLETE, RECOVERY_SCAN_READ, RECOVERY_SCAN_START, RECOVERY_WATCHABLE_STATUSES, type RecoveryClaim, type RecoveryOutcome, type RecoveryRepository, type RecoveryScan, type RecoveryScanEvent,
} from "./impound-payment.recovery.js";

type RecoveryRow = {
  intent_id: string;
  yard_id: string;
  status: string;
  expires_at: Date;
  created_at: Date;
  next_check_at: Date | null;
  watch_until: Date | null;
  recovery_attempts: number;
  recovery_cursor: string | null;
  scan_complete: boolean;
  recovery_scan_target: string | null;
  recovery_scan_from: Date | null;
  recovery_scan_through: Date | null;
  intent_charge_id: string | null;
  ledger_charge_id: string | null;
  ref_charge_id: string | null;
  settlement_id: string | null;
  provider_intent_id: string | null;
  provider_charge_id: string | null;
  proved_at: Date | null;
  payment_connection_id: string | null;
  payment_group_id: string | null;
  payment_group_connection_id: string | null;
};

function selectEligible(tenantId: string, now: Date, rearm: boolean, limit: number, lock = true) {
  const resource = Prisma.sql`COALESCE(NULLIF(i.external_charge_id, ''), l.resource_id, r.external_charge_id)`;
  const scanComplete = Prisma.sql`(
    (r.recovery_cursor = ${RECOVERY_SCAN_COMPLETE} AND r.recovery_scan_target = ${resource})
    OR (split_part(r.recovery_scan_target, ':', 1) = ${resource} AND strpos(r.recovery_scan_target, ':') > 0)
  ) IS TRUE`;
  const due = rearm
    ? Prisma.sql`r.next_check_at IS NULL AND r.recovery_rearmed_at IS NULL`
    : Prisma.sql`r.next_check_at <= ${now}`;
  return Prisma.sql`
    SELECT r.intent_id, p.yard_id, i.status, i.expires_at, r.created_at, r.next_check_at, r.watch_until,
           r.recovery_attempts, r.recovery_cursor, r.recovery_scan_target, r.recovery_scan_from, r.recovery_scan_through,
           (${scanComplete}) AS scan_complete,
           i.external_charge_id AS intent_charge_id, l.resource_id AS ledger_charge_id,
           r.external_charge_id AS ref_charge_id, repair.*,
           r.payment_connection_id, r.payment_group_id, r.payment_group_connection_id
      FROM impound_payment_refs r
      JOIN impound_payment_intents i ON i.tenant_id = r.tenant_id AND i.id = r.intent_id AND i.provider = r.provider
      JOIN impound_processes p ON p.tenant_id = i.tenant_id AND p.id = i.process_id
      LEFT JOIN LATERAL (
        SELECT min(provider_charge_id) AS resource_id FROM impound_payment_ledgers
         WHERE tenant_id = r.tenant_id AND intent_id = r.intent_id AND yard_id = p.yard_id
           AND provider = r.provider AND operation LIKE 'charge:%' AND provider_charge_id ~ '^(pi|cs)_[A-Za-z0-9_]+$'
        HAVING count(DISTINCT provider_charge_id) = 1
      ) l ON true
      LEFT JOIN LATERAL (
        SELECT a.id AS settlement_id, receipt.provider_payment_intent_id AS provider_intent_id,
               receipt.external_charge_id AS provider_charge_id,
               LEAST(a.paid_at, receipt.provider_paid_at) AS proved_at
          FROM impound_manual_settlements a
          JOIN impound_payment_receipts receipt
            ON receipt.tenant_id = a.tenant_id AND receipt.id = a.receipt_id
           AND receipt.intent_id = a.payment_intent_id AND receipt.origin_account_id = a.account_id
          JOIN impound_payment_ledgers ledger
            ON ledger.tenant_id = a.tenant_id AND ledger.intent_id = a.payment_intent_id AND ledger.yard_id = p.yard_id
           AND ledger.provider = r.provider AND ledger.tariff_payment_method = a.payment_method
           AND ledger.operation = 'charge:' || a.payment_method
         WHERE a.tenant_id = r.tenant_id AND a.payment_intent_id = r.intent_id AND a.process_id = p.id
           AND i.status = 'settled' AND a.origin = 'online' AND a.act_n IS NOT NULL
           AND receipt.provider = r.provider AND NOT receipt.is_duplicate
           AND receipt.external_charge_id ~ '^ch_[A-Za-z0-9_]+$'
           AND receipt.provider_payment_intent_id ~ '^pi_[A-Za-z0-9_]+$'
           AND receipt.next_act_n = a.act_n + 1 AND receipt.gross_cents >= ledger.amount_cents
           AND receipt.applied_service_cents = ledger.service_due_cents
           AND a.amount * 100 = ledger.service_due_cents AND i.applied_amount * 100 = ledger.service_due_cents
           AND (SELECT sum(allocation.service_cents)
                  FROM impound_online_settlement_allocations allocation
                  JOIN impound_payment_money_events e ON e.tenant_id = allocation.tenant_id AND e.id = allocation.money_event_id
                   AND e.receipt_id = allocation.receipt_id AND e.account_id = receipt.origin_account_id
                 WHERE allocation.tenant_id = a.tenant_id AND allocation.settlement_id = a.id
                   AND allocation.receipt_id = receipt.id AND e.kind = 'capture' AND e.effective_at IS NOT NULL AND e.entry_id IS NOT NULL) = ledger.service_due_cents
           AND NOT EXISTS (SELECT 1 FROM impound_online_settlement_unlinks u
                            WHERE u.tenant_id = a.tenant_id AND u.settlement_id = a.id)
           AND NOT EXISTS (SELECT 1 FROM impound_settlement_reversals v
                            WHERE v.tenant_id = a.tenant_id AND v.settlement_id = a.id)
           AND ((r.recovery_scan_target = ${resource} || ':' || receipt.external_charge_id) IS TRUE
             OR NOT EXISTS (SELECT 1 FROM billing_provider_reconciliations f
                            WHERE f.tenant_id = a.tenant_id AND f.ledger_id = ledger.id AND f.provider = r.provider
                              AND f.intent_id = r.intent_id AND f.yard_id = p.yard_id
                              AND f.fee_basis->>'settlementId' = a.id::text
                              AND f.fee_basis->>'providerChargeId' = receipt.external_charge_id
                              AND f.fee_basis->>'providerIntentId' = receipt.provider_payment_intent_id
                              AND f.actual_provider_fee_cents IS NOT NULL))
         ORDER BY a.id LIMIT 1
      ) repair ON true
     WHERE r.tenant_id = ${tenantId}::uuid AND r.provider = 'stripe' AND p.yard_id IS NOT NULL
       AND r.payment_connection_id IS NOT DISTINCT FROM i.payment_connection_id
       AND r.payment_group_id IS NOT DISTINCT FROM i.payment_group_id
       AND r.payment_group_connection_id IS NOT DISTINCT FROM i.payment_group_connection_id
       AND r.recovery_closed_at IS NULL AND r.recovery_review_reason IS NULL
       AND (r.recovery_claim_until IS NULL OR r.recovery_claim_until <= ${now})
       AND ${due}
       AND (${resource} ~ '^(pi|cs)_[A-Za-z0-9_]+$')
       AND ((NOT (${scanComplete}) AND (i.status IN (${Prisma.join([...RECOVERY_WATCHABLE_STATUSES, "settled"])})
              OR (i.status = 'reversed' AND r.recovery_cursor IS NOT NULL AND r.recovery_scan_target = ${resource})))
            OR ((${scanComplete}) AND repair.settlement_id IS NOT NULL))
     ORDER BY r.next_check_at, r.intent_id
     LIMIT ${limit}
     ${lock ? Prisma.sql`FOR UPDATE OF r SKIP LOCKED` : Prisma.empty}
  `;
}

function scanTarget(candidate: Pick<RecoveryClaim, "resourceId"> & { providerChargeId?: string }) {
  return candidate.providerChargeId ? `${candidate.resourceId}:${candidate.providerChargeId}` : candidate.resourceId;
}

// O campo text contém o cursor e, quando há candidatos, os seus IDs, instantes e posição de aplicação.
function storedCursor(scan: RecoveryScan): string {
  return scan.events?.length ? scan.cursor + "|" + JSON.stringify(scan.events) : scan.cursor;
}

function readScan(stored: string, from: Date, through: Date): RecoveryScan {
  const boundary = stored.indexOf("|");
  if (boundary < 0) return { cursor: stored, from, through };
  const events = JSON.parse(stored.slice(boundary + 1)) as RecoveryScanEvent[];
  return { cursor: stored.slice(0, boundary), from, through, events };
}

function pageAdvances(claim: RecoveryClaim, scan: RecoveryScan, after: string | null) {
  const validStart = after === null || after === RECOVERY_SCAN_START ||
    (claim.kind === "B" && after === RECOVERY_SCAN_COMPLETE);
  const validCursor = /^evt_[A-Za-z0-9_-]+$/.test(scan.cursor) || scan.cursor === RECOVERY_SCAN_READ ||
    (scan.cursor === RECOVERY_SCAN_START && validStart);
  return validCursor && Number.isFinite(+scan.from) && Number.isFinite(+scan.through) && scan.from <= scan.through;
}

// Sem página lida, o marcador inicial ainda não prende a janela.
function scanAt(claim: RecoveryClaim, scan: RecoveryScan, after: string | null) {
  // B assume o marcador completo de A antes de projetar. Assim volta para fechar mesmo após um commit da tarifa.
  const beginRepair = claim.kind === "B" && after === RECOVERY_SCAN_COMPLETE && scan.cursor === RECOVERY_SCAN_START;
  const target = scanTarget(claim);
  return Prisma.sql`
    AND split_part(recovery_cursor, '|', 1) IS NOT DISTINCT FROM ${after}::text
    AND (recovery_cursor IS NULL OR (
      (recovery_scan_target = ${target} OR (${beginRepair} AND recovery_scan_target = ${claim.resourceId}))
      AND (${after === RECOVERY_SCAN_START || beginRepair} OR (recovery_scan_from = ${scan.from} AND recovery_scan_through = ${scan.through}))
    ))
  `;
}

export class PrismaImpoundPaymentRecoveryRepository implements RecoveryRepository {
  constructor(private readonly db: PrismaClient, private readonly clock: () => Date = () => new Date()) {}

  async notifyReviews(tenantId: string) {
    const { notifyReviews } = await import("./impound-payment.recovery.notice.js");
    await notifyReviews(this.db, tenantId);
  }

  oldestDue(tenantId: string): Promise<Date | null> {
    const now = this.clock();
    return withTenantRls(this.db, tenantId, async tx => {
      const [row] = await tx.$queryRaw<RecoveryRow[]>(selectEligible(tenantId, now, false, 1, false));
      return row?.next_check_at ?? null;
    });
  }

  rearm(tenantId: string): Promise<number> {
    const now = this.clock();
    return withTenantRls(this.db, tenantId, async tx => {
      const rows = await tx.$queryRaw<RecoveryRow[]>(selectEligible(tenantId, now, true, RECOVERY_PER_TENANT));
      if (!rows.length) return 0;
      return tx.$executeRaw`
        UPDATE impound_payment_refs SET watch = 'open', next_check_at = ${now}, recovery_rearmed_at = ${now}, updated_at = ${now}
        WHERE tenant_id = ${tenantId}::uuid AND intent_id IN (${Prisma.join(rows.map(row => Prisma.sql`${row.intent_id}::uuid`))})
      `;
    });
  }

  claimNext(tenantId: string): Promise<RecoveryClaim | null> {
    const now = this.clock();
    return withTenantRls(this.db, tenantId, async tx => {
      const [row] = await tx.$queryRaw<RecoveryRow[]>(selectEligible(tenantId, now, false, 1));
      if (!row) return null;
      const repair = row.settlement_id && row.provider_charge_id && row.provider_intent_id && row.proved_at
        ? { settlementId: row.settlement_id, providerChargeId: row.provider_charge_id, providerIntentId: row.provider_intent_id, provedAt: row.proved_at }
        : undefined;
      const candidate = recoveryCandidate({
        status: row.status, nextCheckAt: row.next_check_at,
        intentChargeId: row.intent_charge_id, ledgerChargeId: row.ledger_charge_id, refChargeId: row.ref_charge_id, repair,
        scanComplete: row.scan_complete, scanOpen: row.recovery_cursor !== null,
      }, now);
      if (!candidate) return null;

      const token = randomUUID();
      const target = scanTarget(candidate);
      const keepScan = row.recovery_scan_target === target;
      const keepCheckpoint = keepScan || (candidate.kind === "B" && row.recovery_cursor === RECOVERY_SCAN_COMPLETE);
      const leaseUntil = new Date(+now + RECOVERY_LEASE_MS);
      const bound = +(candidate.kind === "B" ? candidate.provedAt : row.expires_at) + RECOVERY_WINDOW_MS;
      const watchUntil = new Date(Math.min(bound, row.watch_until?.getTime() ?? bound));
      await tx.$executeRaw`
        UPDATE impound_payment_refs
        SET recovery_claim_token = ${token}::uuid, recovery_claim_until = ${leaseUntil},
            watch_until = ${watchUntil}, updated_at = ${now},
            recovery_cursor = CASE WHEN ${keepCheckpoint} THEN recovery_cursor END,
            recovery_scan_target = CASE WHEN ${keepCheckpoint} THEN recovery_scan_target END,
            recovery_scan_from = CASE WHEN ${keepCheckpoint} THEN recovery_scan_from END,
            recovery_scan_through = CASE WHEN ${keepCheckpoint} THEN recovery_scan_through END
        WHERE tenant_id = ${tenantId}::uuid AND intent_id = ${row.intent_id}::uuid
      `;
      return {
        ...candidate, tenantId, yardId: row.yard_id, intentId: row.intent_id, externalReference: `patio:${row.intent_id}`,
        token, leaseUntil, watchUntil, createdAt: row.created_at, expiresAt: row.expires_at, attempts: row.recovery_attempts,
        paymentConnectionId: row.payment_connection_id,
        paymentGroupId: row.payment_group_id,
        paymentGroupConnectionId: row.payment_group_connection_id,
        scan: keepScan && row.recovery_cursor && row.recovery_scan_from && row.recovery_scan_through
          ? readScan(row.recovery_cursor, row.recovery_scan_from, row.recovery_scan_through)
          : null,
      };
    });
  }

  async checkpointPage(claim: RecoveryClaim, scan: RecoveryScan, after: string | null): Promise<boolean> {
    if (!pageAdvances(claim, scan, after)) return false;
    const now = this.clock();
    const target = scanTarget(claim);
    return withTenantRls(this.db, claim.tenantId, async tx => {
      const count = await tx.$executeRaw`
        UPDATE impound_payment_refs
        SET recovery_cursor = ${storedCursor(scan)}, recovery_scan_target = ${target},
            recovery_scan_from = ${scan.from}, recovery_scan_through = ${scan.through}, updated_at = ${now},
            recovery_attempts = ${claim.attempts}
        WHERE tenant_id = ${claim.tenantId}::uuid AND intent_id = ${claim.intentId}::uuid
          AND recovery_claim_token = ${claim.token}::uuid AND recovery_claim_until > ${now}
          ${scanAt(claim, scan, after)}
      `;
      return count === 1;
    });
  }

  finish(claim: RecoveryClaim, outcome: RecoveryOutcome): Promise<boolean> {
    const now = this.clock();
    const next = recoverySchedule(outcome, claim.attempts, now, claim.watchUntil);
    const scan = "scan" in outcome ? outcome.scan : undefined;
    const after = "after" in outcome ? outcome.after : undefined;
    if (outcome.kind === "page" && after !== undefined && scan && !pageAdvances(claim, scan, after)) return Promise.resolve(false);
    // O token garante um só escritor. Marcador e janela conferem a leitura; a posição dos eventos é gravada junto.
    const checkpointed = scan ? scanAt(claim, scan, after === undefined ? scan.cursor : after) : Prisma.empty;
    const preserveCompletion = claim.kind === "B" && outcome.kind === "retry" && !scan && !next.closedAt;
    const setScan = preserveCompletion ? Prisma.empty : Prisma.sql`
          recovery_cursor = ${next.scan ? storedCursor(next.scan) : null}, recovery_scan_target = ${next.scan ? scanTarget(claim) : null},
          recovery_scan_from = ${next.scan?.from ?? null}, recovery_scan_through = ${next.scan?.through ?? null},
    `;
    const change = outcome.kind === "release"
      ? Prisma.empty
      : Prisma.sql`
          watch = CASE WHEN ${next.closedAt}::timestamptz IS NULL THEN watch ELSE 'none' END,
          next_check_at = ${next.nextCheckAt}, recovery_attempts = ${next.attempts},
          ${setScan} recovery_closed_at = ${next.closedAt},
          recovery_review_reason = ${next.reviewReason},
        `;
    return withTenantRls(this.db, claim.tenantId, async tx => {
      const count = await tx.$executeRaw(Prisma.sql`
        UPDATE impound_payment_refs
        SET ${change} recovery_claim_token = NULL, recovery_claim_until = NULL, updated_at = ${now}
        WHERE tenant_id = ${claim.tenantId}::uuid AND intent_id = ${claim.intentId}::uuid
          AND recovery_claim_token = ${claim.token}::uuid AND recovery_claim_until > ${now}
          ${checkpointed}
      `);
      return count === 1;
    });
  }
}
