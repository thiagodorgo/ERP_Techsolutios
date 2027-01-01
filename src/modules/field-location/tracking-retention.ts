import type { PrismaClient } from "@prisma/client";
import { withTenantRlsBudget } from "../../database/rls.js";

export type TrackingRetentionInput = {
  tenantId: string;
  enabled?: boolean;
  batchSize?: number;
};

export type TrackingRetentionResult = { status: "disabled" } | {
  status: "completed";
  runId: string;
  cutoffAt: Date;
  deletedReceipts: number;
  deletedPositions: number;
  retainedReceipts: number;
  retainedPositions: number;
};

// Trusted backend maintenance entry point, never exposed as an HTTP handler.
// Exactly one organization and one bounded batch per call; no implicit enablement.
export async function runTrackingRetentionBatch(
  client: PrismaClient,
  input: TrackingRetentionInput,
): Promise<TrackingRetentionResult> {
  if (input.enabled !== true) return { status: "disabled" };
  const batchSize = input.batchSize ?? 100;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.tenantId)) {
    throw new Error("A organização deve ser um UUID válido.");
  }
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 500) {
    throw new Error("O lote deve ser um inteiro entre 1 e 500.");
  }
  const tenantId = input.tenantId;
  return withTenantRlsBudget(client, tenantId, {
    maxWait: 5_000, timeout: 25_000, lockTimeoutMs: 1_000, statementTimeoutMs: 5_000,
  }, async (tx): Promise<TrackingRetentionResult> => {
    // Database clock throughout, with microsecond precision; 90 * 24 hours avoids DST drift.
    // These counts are the eligible old rows held by telemetry, not cumulative totals.
    const retained = await tx.$queryRaw<Array<{ receipts: bigint; positions: bigint }>>`
      SELECT
        (SELECT count(*) FROM traccar_ingress_receipts r
          WHERE r.tenant_id = ${tenantId}::uuid
            AND r.fix_time < CURRENT_TIMESTAMP - INTERVAL '2160 hours'
            AND r.received_at < CURRENT_TIMESTAMP - INTERVAL '2160 hours'
            AND EXISTS (SELECT 1 FROM vehicle_telemetry_events e
              WHERE e.tenant_id = r.tenant_id AND e.receipt_id = r.id)) AS receipts,
        (SELECT count(*) FROM field_operator_locations p
          WHERE p.tenant_id = ${tenantId}::uuid
            AND p.recorded_at < CURRENT_TIMESTAMP - INTERVAL '2160 hours'
            AND p.received_at < CURRENT_TIMESTAMP - INTERVAL '2160 hours'
            AND EXISTS (SELECT 1 FROM traccar_ingress_receipts r
              JOIN vehicle_telemetry_events e ON e.tenant_id = r.tenant_id AND e.receipt_id = r.id
              WHERE r.tenant_id = p.tenant_id AND r.location_id = p.id)) AS positions`;

    // Exclude held receipts BEFORE LIMIT so they cannot starve eligible receipts.
    // Existing RESTRICT FKs remain the final protection against concurrent new references.
    const receipts = await tx.$queryRaw<Array<{ id: string }>>`
      WITH candidates AS (
        SELECT r.id FROM traccar_ingress_receipts r
        WHERE r.tenant_id = ${tenantId}::uuid
          AND r.fix_time < CURRENT_TIMESTAMP - INTERVAL '2160 hours'
          AND r.received_at < CURRENT_TIMESTAMP - INTERVAL '2160 hours'
          AND NOT EXISTS (SELECT 1 FROM vehicle_telemetry_events e
            WHERE e.tenant_id = r.tenant_id AND e.receipt_id = r.id)
        ORDER BY r.fix_time, r.id LIMIT ${batchSize} FOR UPDATE OF r SKIP LOCKED
      )
      DELETE FROM traccar_ingress_receipts r USING candidates c
      WHERE r.tenant_id = ${tenantId}::uuid AND r.id = c.id
        AND r.fix_time < CURRENT_TIMESTAMP - INTERVAL '2160 hours'
        AND r.received_at < CURRENT_TIMESTAMP - INTERVAL '2160 hours'
        AND NOT EXISTS (SELECT 1 FROM vehicle_telemetry_events e
          WHERE e.tenant_id = r.tenant_id AND e.receipt_id = r.id)
      RETURNING r.id`;

    // A separate statement sees the receipt deletions above. Never detach a kept receipt.
    const positions = await tx.$queryRaw<Array<{ id: string }>>`
      WITH candidates AS (
        SELECT p.id FROM field_operator_locations p
        WHERE p.tenant_id = ${tenantId}::uuid
          AND p.recorded_at < CURRENT_TIMESTAMP - INTERVAL '2160 hours'
          AND p.received_at < CURRENT_TIMESTAMP - INTERVAL '2160 hours'
          AND NOT EXISTS (SELECT 1 FROM traccar_ingress_receipts r
            WHERE r.tenant_id = p.tenant_id AND r.location_id = p.id)
        ORDER BY p.recorded_at, p.id LIMIT ${batchSize} FOR UPDATE OF p SKIP LOCKED
      )
      DELETE FROM field_operator_locations p USING candidates c
      WHERE p.tenant_id = ${tenantId}::uuid AND p.id = c.id
        AND p.recorded_at < CURRENT_TIMESTAMP - INTERVAL '2160 hours'
        AND p.received_at < CURRENT_TIMESTAMP - INTERVAL '2160 hours'
        AND NOT EXISTS (SELECT 1 FROM traccar_ingress_receipts r
          WHERE r.tenant_id = p.tenant_id AND r.location_id = p.id)
      RETURNING p.id`;

    const receiptIds = receipts.map(row => row.id).sort();
    const positionIds = positions.map(row => row.id).sort();
    const retainedReceipts = Number(retained[0]!.receipts);
    const retainedPositions = Number(retained[0]!.positions);
    if (![retainedReceipts, retainedPositions].every(value => Number.isSafeInteger(value) && value >= 0)) {
      throw new Error("Contagem de retenção fora do intervalo suportado.");
    }
    const runs = await tx.$queryRaw<Array<{ id: string; cutoff_at: Date }>>`
      INSERT INTO tracking_retention_runs
        (tenant_id, cutoff_at, batch_size, deleted_receipt_ids, deleted_position_ids,
         retained_receipts, retained_positions)
      VALUES (${tenantId}::uuid, CURRENT_TIMESTAMP - INTERVAL '2160 hours', ${batchSize},
        ${receiptIds}::uuid[], ${positionIds}::uuid[], ${retainedReceipts}::bigint, ${retainedPositions}::bigint)
      RETURNING id, cutoff_at`;
    return {
      status: "completed", runId: runs[0]!.id, cutoffAt: runs[0]!.cutoff_at,
      deletedReceipts: receipts.length, deletedPositions: positions.length,
      retainedReceipts, retainedPositions,
    };
  });
}
